import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';
process.env.PAYMENTS_FAKE_ENABLED = 'true';
process.env.PUBLIC_WEB_URL = 'https://app.example';
delete process.env.ANTHROPIC_API_KEY;
delete process.env.GROQ_API_KEY;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { OrderBotService } = require('../src/whatsapp/order-bot.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaService } = require('../src/prisma/prisma.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { OrdersService } = require('../src/cardapio/orders.service');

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
    expect(test.replies[0]).toContain('utm_campaign=robo');
    expect(test.replies[0]).toContain('Pizza da Casa');
  });

  it('resposta pronta com o cardápio, pagamento e o prato de maior margem', async () => {
    const bot = app.get(OrderBotService);
    const hi = await bot.answer(tenantId, '5565911112222', 'Boa noite', menu);
    expect(hi.usedAi).toBe(false);
    expect(hi.replies[0]).toContain('Pizzaria do Robô');
    expect(hi.replies[0]).toContain(`produto=${pizza}`);
    const pay = await bot.answer(tenantId, '5565911112222', 'aceita pix?', menu);
    expect(pay.replies[0]).toContain('PIX, Dinheiro na entrega');
  });

  it('pergunta livre vai para a IA com os dados da loja; pedir atendente pausa a conversa', async () => {
    const bot = app.get(OrderBotService);
    const prompts: string[] = [];
    bot.ai = async (_s: string, user: string) => {
      prompts.push(user);
      return { text: 'Vem sim, com cebola!', inputTokens: 800, outputTokens: 50 };
    };
    const r = await bot.answer(tenantId, '5565933334444', 'a pizza da casa vem com cebola?', menu);
    expect(r).toMatchObject({ replies: ['Vem sim, com cebola!'], usedAi: true });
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

  describe('monta o pedido e fecha com Pix na conversa', () => {
    const phone = '5565981112233';
    let prisma: InstanceType<typeof PrismaService>;
    let ids: Record<string, string>;
    const say = async (text: string, from = phone) => ((await app.get(OrderBotService).answer(tenantId, from, text, menu))?.replies ?? []).map((r: string) => r.replace(/\u00a0/g, ' ')) as string[];
    const draftOf = async (from = phone) => (await prisma.whatsappBotChat.findUnique({ where: { tenantId_phone: { tenantId, phone: from } } }))?.draft;

    beforeAll(async () => {
      prisma = app.get(PrismaService);
      const cat = (await owner(http().post('/cardapio/categories')).send({ name: 'Lanches' })).body.id;
      const make = async (name: string, priceCents: number) => (await owner(http().post('/cardapio/products')).send({ categoryId: cat, name, priceCents }).expect(201)).body.id as string;
      ids = { burger: await make('X-Burger', 2500), coca: await make('Coca-Cola 350ml', 600), coca2: await make('Coca-Cola 2 Litros', 1400), pastel: await make('Pastel', 1000) };
      const zone = (await owner(http().post('/cardapio/zones')).send({ name: 'Centro', feeCents: 700 }).expect(201)).body;
      ids.zone = zone.id;
      await owner(http().post('/cardapio/zones')).send({ name: 'Jardim Glória', feeCents: 900 }).expect(201);
      const g = await prisma.optionGroup.create({ data: { tenantId, productId: ids.pastel, name: 'Sabor', minSelect: 1, maxSelect: 1, options: { create: [{ tenantId, name: 'Carne', priceCents: 0 }, { tenantId, name: 'Queijo', priceCents: 200 }] } } });
      ids.group = g.id;
    });

    it('desligado por padrão: "quero um x-burger" continua indo para o cardápio', async () => {
      expect((await owner(http().get('/cardapio/whatsapp/robo')).expect(200)).body.checkout).toBe(false);
      expect((await say('quero um x-burger'))[0]).toContain(menu);
      expect(await draftOf()).toBeNull();
      const on = (await owner(http().put('/cardapio/whatsapp/robo')).send({ checkout: true }).expect(200)).body;
      expect(on).toMatchObject({ enabled: true, checkout: true, incoming: null });
    });

    it('áudio: monta o pedido pelo que ouviu, respeita limites e mostra o uso', async () => {
      const bot = app.get(OrderBotService);
      const voice = '5565977001122';
      const load = async () => ({ data: Buffer.from('som'), mimeType: 'audio/ogg' });
      const speak = async (seconds = 6) => ((await bot.answerAudio(tenantId, voice, seconds, load, menu))?.replies ?? []) as string[];
      expect((await owner(http().get('/cardapio/whatsapp/robo')).expect(200)).body).toMatchObject({ audio: false, usage: { audioEnabled: false } });
      expect((await speak())[0]).toContain('Pode escrever');
      const prompts: string[] = [];
      let text = ' Oi, boa noite. Eu queria dois x-burger sem cebola.';
      bot.transcriber = async (_f: unknown, prompt: string) => {
        prompts.push(prompt);
        return { seconds: 6, segments: [{ text, noSpeech: 0, confidence: -0.1 }] };
      };
      // Áudio e texto em seguida: a ordem da conversa é mantida.
      const [first, second] = await Promise.all([speak(), say('mais um x-burger sem cebola', voice)]);
      expect(first[0]).toContain('🎤 Ouvi: "Oi, boa noite, Eu queria dois x-burger sem cebola"');
      expect(first[0]).toContain('2x X-Burger (sem cebola)');
      expect(second[0]).toContain('3x X-Burger (sem cebola)');
      expect(prompts[0]).toContain('X-Burger');
      text = '';
      expect((await speak())[0]).toContain('Não consegui entender');
      expect((await draftOf(voice)).items).toHaveLength(1);
      expect((await speak(90))[0]).toContain('1 minuto');
      expect(prompts).toHaveLength(2);
      const failing = bot.transcriber;
      bot.transcriber = async () => { throw new Error('fora do ar'); };
      expect((await speak())[0]).toContain('Pode escrever');
      bot.transcriber = failing;
      await bot.humanReplied(tenantId, voice);
      expect(await speak()).toEqual([]);
      expect(prompts).toHaveLength(2);

      text = 'Quero um x-burger.';
      const send = (body: object) => owner(http().post('/cardapio/whatsapp/robo/teste-audio')).send(body);
      const test = (await send({ audio: Buffer.from('som').toString('base64'), mimeType: 'audio/webm;codecs=opus', restart: true }).expect(200)).body;
      expect(test).toMatchObject({ heard: 'Quero um x-burger' });
      expect(test.replies[0]).toContain('1x X-Burger');
      await send({ audio: 'c29t', mimeType: 'text/html' }).expect(400);
      expect((await owner(http().put('/cardapio/whatsapp/robo')).send({ audio: true }).expect(200)).body).toMatchObject({ audio: true, checkout: true, enabled: true });
      const r = (await owner(http().get('/cardapio/whatsapp/robo')).expect(200)).body;
      expect(r).toMatchObject({ audio: true, usage: { audioEnabled: true, audioLeftToday: 97 } });

      await prisma.profitAssistantQuestion.createMany({ data: Array.from({ length: 97 }, () => ({ tenantId, source: 'ROBO_AUDIO', question: '-', answer: '-', usedAi: true })) });
      expect((await bot.answerAudio(tenantId, '5565977003344', 5, load, menu)).replies[0]).toContain('Pode escrever');
      expect(prompts).toHaveLength(3);
      await prisma.profitAssistantQuestion.deleteMany({ where: { tenantId, source: 'ROBO_AUDIO' } });
      bot.transcriber = null;
    });

    it('do "quero" ao Pix, com entrega, e o pedido só entra na cozinha depois de pago', async () => {
      expect((await say('Boa noite, quero 2 x-burger sem cebola e uma coca'))[0]).toContain('*1* Coca-Cola 350ml: R$ 6,00\n*2* Coca-Cola 2 Litros: R$ 14,00');
      const cart = (await say('2'))[0];
      expect(cart).toContain('• 2x X-Burger (sem cebola): R$ 50,00\n• 1x Coca-Cola 2 Litros: R$ 14,00');
      expect(cart).toContain('Subtotal: *R$ 64,00*');
      expect((await say('me vê um pastel'))[0]).toContain('escolha Sabor');
      expect((await say('queijo'))[0]).toContain('• 1x Pastel (Queijo): R$ 12,00');
      expect((await say('só isso'))[0]).toContain('entregar ou retirar');
      expect((await say('entrega'))[0]).toContain('Qual o endereço');
      // Pergunta no meio não perde o pedido.
      const side = (await say('aceita pix?'))[0];
      expect(side).toContain('Aceitamos');
      expect(side).toContain('Qual o endereço');
      expect((await say('oi'))[0]).toContain('continuar seu pedido');
      expect((await say('pode fechar'))[0]).toContain('Não consegui ler');
      expect((await say('Rua das Flores 123, Marte'))[0]).toContain('Não achei *Marte*');
      expect((await say('centro'))[0]).toContain('Qual o seu nome');
      const resume = (await say('me chamo Ana Souza'))[0];
      expect(resume).toContain('Entrega: R$ 7,00\n📍 Rua das Flores, 123, Centro');
      expect(resume).toContain('*Total: R$ 83,00*');
      expect(await prisma.order.count({ where: { tenantId } })).toBe(0);

      const pix = await say('sim');
      expect(pix).toHaveLength(2);
      const order = await prisma.order.findFirstOrThrow({ where: { tenantId }, include: { payments: true, items: true } });
      expect(order).toMatchObject({ status: 'AWAITING_PAYMENT', totalCents: 8300, deliveryFeeCents: 700, customerPhone: '65981112233', customerVerified: true, utmSource: 'whatsapp', utmCampaign: 'robo' });
      expect(pix[0]).toContain(`#${order.number}`);
      expect(pix[0]).toContain(`https://app.example/pedido/${order.trackingCode}`);
      expect(pix[1]).toBe(order.payments[0].pixCopyPaste);
      expect(await draftOf()).toBeNull();

      expect((await say('paguei'))[0]).toContain('ainda não caiu');
      await app.get(OrdersService).markPaid(order.payments[0].provider, order.payments[0].externalId!);
      expect((await say('paguei'))[0]).toContain('confirmado');
    });

    it('quem já pediu não repete nome nem endereço, e pode mudar para retirada', async () => {
      expect((await say('1 pizza da casa'))[0]).toContain('⭐ Que tal também');
      expect((await say('sim'))[0]).toContain('Subtotal');
      expect((await draftOf()).items).toHaveLength(2);
      await say('cancelar');
      expect((await say('quanto custa o x-burger?'))[0]).toContain('X-Burger: *R$ 25,00*');
      await say('1 x-burger');
      await say('fechar');
      expect((await say('1'))[0]).toContain('Entregar neste endereço?\n📍 Rua das Flores, 123, Centro');
      expect((await say('sim'))[0]).toContain('*Total: R$ 32,00*');
      expect((await say('mudar para retirada'))[0]).toContain('*Total: R$ 25,00*');
      expect((await say('mais uma coca 350ml'))[0]).toContain('*Total: R$ 31,00*');
      expect((await say('tirar a coca'))[0]).toContain('*Total: R$ 25,00*');
      expect((await say('cancelar'))[0]).toContain('cancelei');
      expect(await draftOf()).toBeNull();
      expect(await prisma.order.count({ where: { tenantId } })).toBe(1);
    });

    it('preço que mudou depois do resumo é mostrado de novo antes de cobrar', async () => {
      await say('1 x-burger pra retirar');
      expect((await say('fechar'))[0]).toContain('*Total: R$ 25,00*');
      await prisma.product.update({ where: { id: ids.burger }, data: { priceCents: 2700 } });
      const again = await say('sim');
      expect(again).toHaveLength(1);
      expect(again[0]).toContain('O valor mudou');
      expect(again[0]).toContain('*Total: R$ 27,00*');
      expect(await say('sim')).toHaveLength(2);
      await prisma.product.update({ where: { id: ids.burger }, data: { priceCents: 2500 } });
    });

    it('duas mensagens seguidas e "sim" repetido não perdem item nem cobram em dobro', async () => {
      const before = await prisma.order.count({ where: { tenantId } });
      await Promise.all([say('1 x-burger pra retirar'), say('1 pastel de carne')]);
      expect((await draftOf()).items).toHaveLength(2);
      await say('fechar');
      await Promise.all([say('sim'), say('sim')]);
      expect(await prisma.order.count({ where: { tenantId } })).toBe(before + 1);
    });

    it('a IA só ajuda a achar o item: preço é do cardápio e CPF não vai para ela', async () => {
      const bot = app.get(OrderBotService);
      const other = '5565982223344';
      const prompts: string[] = [];
      bot.ai = async (_s: string, user: string) => {
        prompts.push(user);
        const n = /^(\d+) X-Burger /m.exec(user)![1];
        return { text: `{"itens":[{"n":${n},"q":3,"extras":[],"obs":"","preco":1}],"tipo":"","nao_achei":[],"resposta":""}`, inputTokens: 900, outputTokens: 40 };
      };
      const r = await say('manda tres x burgue, cpf 529.982.247-25', other);
      expect(r[0]).toContain('• 3x X-Burger: R$ 75,00');
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).not.toContain('529');
      // O que a regra entende não gasta IA.
      await say('mais uma coca 350ml', other);
      expect(prompts).toHaveLength(1);
      bot.ai = null;
      // Alguém da loja assumiu a conversa: o pedido montado some e o robô fica quieto.
      await bot.humanReplied(tenantId, other);
      expect(await say('fechar', other)).toEqual([]);
      expect(await draftOf(other)).toBeNull();
    });

    it('limite de Pix em aberto, pedido esquecido e cardápio fechado', async () => {
      const x = '5565983334455';
      for (let i = 0; i < 3; i++) {
        await say('1 pastel de carne pra retirar', x);
        await say('fechar', x);
        if (!i) await say('Beto', x);
        expect(await say('sim', x)).toHaveLength(2);
      }
      await say('1 pastel de carne pra retirar', x);
      await say('fechar', x);
      expect((await say('sim', x))[0]).toContain('esperando pagamento');

      await say('1 x-burger', x);
      await prisma.whatsappBotChat.updateMany({ where: { tenantId, phone: x }, data: { draftAt: new Date(Date.now() - 61 * 60_000) } });
      await say('oi', phone);
      expect(await draftOf(x)).toBeNull();

      await say('1 x-burger', x);
      await owner(http().put('/cardapio/store/digital-menu')).send({ paused: true }).expect(200);
      expect((await say('fechar', x))[0]).toContain('não consigo fechar pedidos');
      await owner(http().put('/cardapio/store/digital-menu')).send({ paused: false }).expect(200);
    });

    it('taxa por distância: usa a localização do WhatsApp e recusa fora da área', async () => {
      const y = '5565984445566';
      await prisma.store.update({ where: { tenantId }, data: { deliveryFeeMode: 'DISTANCE', storeLat: -15.6, storeLng: -56.1, deliveryDistanceTiers: [{ upToKm: 5, feeCents: 800 }] } });
      await say('1 x-burger para entrega', y);
      await say('fechar', y);
      expect((await say('Rua A, 10, Porto', y))[0]).toContain('mande a localização');
      expect((await say('geo:-15.61,-56.1', y))[0]).toContain('Qual o seu nome');
      expect((await say('Caio', y))[0]).toContain('Entrega: R$ 8,00\n📍 Rua A, 10, Porto');
      await say('mudar endereço', y);
      await say('Rua B, 20, Longe', y);
      expect((await say('geo:-16.6,-56.1', y))[0]).toContain('fora da área de entrega');
      // Localização solta, sem pedido: silêncio.
      expect(await say('geo:-15.61,-56.1', '5565985556677')).toEqual([]);
      await prisma.store.update({ where: { tenantId }, data: { deliveryFeeMode: 'ZONE' } });
    });

    it('respostas que começam com número não viram item', async () => {
      const from = '5565981110001';
      await say('quero 1 x-burger', from);
      await say('fechar', from);
      const all: string[] = [];
      const tell = async (text: string) => {
        const r = (await say(text, from)).join('\n');
        all.push(r);
        return r;
      };
      await tell('1 - Entrega');
      await tell('Rua das Flores, Centro');
      await tell('45 B');
      expect(((await draftOf(from)) as { address: { number: string } }).address.number.replace(/\s/g, '')).toBe('45B');
      const review = await tell('Ana Souza');
      expect(review).toContain('Confira seu pedido');
      const pix = await tell('1 sim');
      expect(all.join('\n')).not.toContain('Não achei');
      expect(pix).not.toContain('Não entendi');
      expect(await prisma.order.count({ where: { tenantId, customerPhone: { endsWith: '81110001' } } })).toBe(1);
    });

    it('teste do painel faz a conversa inteira sem criar pedido', async () => {
      const before = await prisma.order.count({ where: { tenantId } });
      const t = async (text: string, restart = false) => (await owner(http().post('/cardapio/whatsapp/robo/teste')).send({ text, restart }).expect(200)).body.replies as string[];
      await t('1 x-burger pra retirar', true);
      await t('fechar');
      expect((await t('Dono Teste'))[0]).toContain('Confira seu pedido');
      expect((await t('sim'))[0]).toContain('Nada foi criado nem cobrado');
      expect(await prisma.order.count({ where: { tenantId } })).toBe(before);
    });
  });
});
