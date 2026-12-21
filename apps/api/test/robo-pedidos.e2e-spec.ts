import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';
delete process.env.ANTHROPIC_API_KEY;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { OrderBotService } = require('../src/whatsapp/order-bot.service');

/** Robô de pedidos no WhatsApp: liga/desliga, respostas prontas com a sugestão de maior margem, IA e pausa. */
describe('Robô de pedidos (e2e)', () => {
  let app: INestApplication;
  const http = () => request(app.getHttpServer());
  let token: string;
  let tenantId: string;
  let pizza: string;
  const owner = (r: request.Test) => r.set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId);
  const menu = 'https://app.example/loja/x';

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    const admin = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const as = (r: request.Test) => r.set('Authorization', `Bearer ${admin}`);
    tenantId = (await as(http().post('/admin/tenants')).send({ name: 'Pizzaria do Robô' })).body.id;
    await as(http().put(`/admin/tenants/${tenantId}/modules/cardapio`)).send({ active: true });
    await as(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Dono Robô', email: 'dono@robo.test', password: 'senha-forte-1', role: 'OWNER' });
    token = (await http().post('/auth/login').send({ email: 'dono@robo.test', password: 'senha-forte-1' })).body.accessToken;
    await owner(http().get('/cardapio/store')).expect(200);
    await owner(http().put('/cardapio/store')).send({ isOpen: true, minOrderCents: 0, paymentMethods: ['PIX', 'CASH_ON_DELIVERY'], estimatedMinutes: 35 });
    const cat = (await owner(http().post('/cardapio/categories')).send({ name: 'Pizzas' })).body.id;
    pizza = (await owner(http().post('/cardapio/products')).send({ categoryId: cat, name: 'Pizza da Casa', priceCents: 6000, costItems: [{ name: 'Massa e recheio', kind: 'INGREDIENT', costCents: 2000 }] })).body.id;
    await owner(http().post('/cardapio/products')).send({ categoryId: cat, name: 'Pizza Simples', priceCents: 4000, costItems: [{ name: 'Massa', kind: 'INGREDIENT', costCents: 1500 }] });
  });

  afterAll(async () => {
    await app.close();
  });

  it('liga e desliga o robô (desligado por padrão) e mostra a sugestão', async () => {
    const r = (await owner(http().get('/cardapio/whatsapp/robo')).expect(200)).body;
    expect(r).toMatchObject({ enabled: false, suggestion: 'Pizza da Casa', usage: { aiEnabled: false } });
    const on = (await owner(http().put('/cardapio/whatsapp/robo')).send({ enabled: true }).expect(200)).body;
    expect(on.enabled).toBe(true);
    expect(['NO_WHATSAPP', 'NOT_CONFIGURED']).toContain(on.incoming);
    const test = (await owner(http().post('/cardapio/whatsapp/robo/teste')).send({ text: 'me manda o cardápio' }).expect(200)).body;
    expect(test.usedAi).toBe(false);
    expect(test.reply).toContain('utm_campaign=robo');
    expect(test.reply).toContain('Pizza da Casa');
  });

  it('resposta pronta com o cardápio, pagamento e o prato de maior margem', async () => {
    const bot = app.get(OrderBotService);
    const hi = await bot.answer(tenantId, '5565911112222', 'Boa noite', menu);
    expect(hi.usedAi).toBe(false);
    expect(hi.reply).toContain('Pizzaria do Robô');
    expect(hi.reply).toContain(`produto=${pizza}`);
    const pay = await bot.answer(tenantId, '5565911112222', 'aceita pix?', menu);
    expect(pay.reply).toContain('PIX, Dinheiro na entrega');
  });

  it('pergunta livre vai para a IA com os dados da loja; pedir atendente pausa a conversa', async () => {
    const bot = app.get(OrderBotService);
    const prompts: string[] = [];
    bot.ai = async (_s: string, user: string) => {
      prompts.push(user);
      return { text: 'Vem sim, com cebola!', inputTokens: 800, outputTokens: 50 };
    };
    const r = await bot.answer(tenantId, '5565933334444', 'a pizza da casa vem com cebola?', menu);
    expect(r).toMatchObject({ reply: 'Vem sim, com cebola!', usedAi: true });
    expect(prompts[0]).toContain('Pizza da Casa');
    expect(prompts[0]).not.toContain('5565933334444');

    const human = await bot.answer(tenantId, '5565933334444', 'quero falar com um atendente', menu);
    expect(human.paused).toBe(true);
    expect(await bot.answer(tenantId, '5565933334444', 'oi?', menu)).toBeNull();

    await bot.humanReplied(tenantId, '5565955556666');
    expect(await bot.answer(tenantId, '5565955556666', 'oi', menu)).toBeNull();
    const usage = (await owner(http().get('/cardapio/whatsapp/robo')).expect(200)).body.usage;
    expect(usage).toMatchObject({ aiReplies: 1, costMicros: 105, aiEnabled: true });
    bot.ai = null;
  });
});
