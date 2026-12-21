import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';
process.env.PAYMENTS_FAKE_ENABLED = 'true';
delete process.env.ANTHROPIC_API_KEY;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ProfitAssistantService } = require('../src/gestao/profit-assistant.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaService } = require('../src/prisma/prisma.service');

/** Gerente de lucro: perguntas prontas sem IA, pergunta livre com IA dentro do limite do dia e celulares autorizados. */
describe('Gerente de lucro (e2e)', () => {
  let app: INestApplication;
  const http = () => request(app.getHttpServer());
  const tokens: Record<string, string> = {};
  let tenantId: string;
  const as = (who: string) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${tokens[who]}`).set('x-tenant-id', tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${tokens[who]}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${tokens[who]}`).set('x-tenant-id', tenantId),
  });
  const owner = () => as('owner');
  const ask = (question: string) => owner().post('/gestao/gerente/perguntar').send({ question });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Cantina do Lucro' })).body.id;
    for (const m of ['cardapio', 'gestao']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    for (const [name, email, role] of [
      ['Dona Lia', 'dono@lucro.test', 'OWNER'],
      ['Atendente Leo', 'atende@lucro.test', 'STAFF'],
    ]) {
      await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name, email, password: 'senha-forte-1', role });
    }
    for (const [k, email] of [['owner', 'dono@lucro.test'], ['staff', 'atende@lucro.test']]) {
      tokens[k] = (await http().post('/auth/login').send({ email, password: 'senha-forte-1' })).body.accessToken;
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it('só dono e gerente usam', async () => {
    await as('staff').post('/gestao/gerente/perguntar').send({ question: 'lucro de ontem' }).expect(403);
    await as('staff').get('/gestao/gerente').expect(403);
  });

  it('perguntas prontas saem sem IA', async () => {
    const help = (await ask('oi').expect(200)).body;
    expect(help).toMatchObject({ usedAi: false });
    expect(help.answer).toContain('Gerente de lucro Restora360');
    const ontem = (await ask('lucro de ontem').expect(200)).body;
    expect(ontem.usedAi).toBe(false);
    expect(ontem.answer).toContain('ontem: nenhuma venda');
  });

  it('pergunta livre sem a chave da IA: resposta pronta com o resumo e o menu', async () => {
    const r = (await ask('vale a pena subir o preço?').expect(200)).body;
    expect(r.usedAi).toBe(false);
    expect(r.answer).toContain('Gerente de lucro Restora360');
  });

  it('pergunta livre com IA conta no limite do dia e registra o gasto', async () => {
    const service = app.get(ProfitAssistantService);
    const calls: string[] = [];
    service.ai = async (_system: string, user: string) => {
      calls.push(user);
      return { text: '*Sim*, dá para subir.', inputTokens: 1000, outputTokens: 100 };
    };
    const r = (await ask('vale a pena subir o preço?').expect(200)).body;
    expect(r).toMatchObject({ answer: '*Sim*, dá para subir.', usedAi: true, aiLeft: 19 });
    // A IA recebe só o resumo calculado e a pergunta.
    expect(calls[0]).toContain('Resumo calculado pelo sistema');
    expect(calls[0]).toContain('vale a pena subir o preço?');

    // Esgota o limite do dia: a próxima livre sai pronta, sem chamar a IA.
    const prisma = app.get(PrismaService);
    await prisma.profitAssistantQuestion.createMany({
      data: Array.from({ length: 19 }, () => ({ tenantId, source: 'PAINEL', question: 'x', answer: 'y', usedAi: true })),
    });
    const capped = (await ask('e se eu baixar o preço?').expect(200)).body;
    expect(capped).toMatchObject({ usedAi: false, aiLeft: 0 });
    expect(capped.answer).toContain('Limite de perguntas livres de hoje');
    expect(calls).toHaveLength(1);

    const cfg = (await owner().get('/gestao/gerente').expect(200)).body;
    expect(cfg.usage).toMatchObject({ aiQuestions: 20, aiLeftToday: 0, aiEnabled: true, costMicros: 150 });
    service.ai = null;
  });

  it('salva os celulares autorizados (com DDD) e recusa número inválido', async () => {
    await owner().get('/cardapio/store').expect(200);
    await owner().put('/gestao/gerente').send({ phones: ['123'] }).expect(400);
    const r = (await owner().put('/gestao/gerente').send({ phones: ['(65) 98888-7777', '65988887777', ''] }).expect(200)).body;
    expect(r.phones).toEqual(['5565988887777']);
    // Sem WhatsApp conectado na loja, o recebimento não liga (o salvar não trava).
    expect(['NO_WHATSAPP', 'NOT_CONFIGURED']).toContain(r.incoming);
    expect((await owner().get('/gestao/gerente').expect(200)).body).toMatchObject({ phones: ['5565988887777'], whatsappConnected: false });
  });
});
