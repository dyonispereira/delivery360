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

  it('responde estoque, dias, contas, clientes e o resto com os dados da loja, sem IA', async () => {
    const prisma = app.get(PrismaService);
    const text = async (q: string) => {
      const r = (await ask(q).expect(200)).body;
      expect([q, r.usedAi]).toEqual([q, false]);
      return (r.answer as string).replace(/\u00a0/g, ' ');
    };
    // Loja vazia: diz que não há registro, sem erro.
    expect(await text('estoque')).toContain('Nenhum item cadastrado');
    expect(await text('análise geral')).toContain('Insumos e compras no Estoque');

    const customer = await prisma.customer.create({ data: { tenantId, name: 'Bia Teste', phone: '65999990001' } });
    const at = new Date(Date.now() - 3 * 86_400_000);
    const order = (number: number, data: object) =>
      prisma.order.create({
        data: {
          tenantId, number, trackingCode: `gerente${number}`, customerId: customer.id, customerName: 'Bia Teste', customerPhone: customer.phone, type: 'DELIVERY', status: 'COMPLETED',
          subtotalCents: 6000, deliveryFeeCents: 500, totalCents: 6500, paymentMethod: 'PIX', createdAt: at, deliveredAt: new Date(at.getTime() + 40 * 60_000),
          ratingStore: 5, ratingDelivery: 4, ratedAt: at,
          items: { create: [{ name: 'Lasanha', quantity: 2, unitPriceCents: 3000, totalCents: 6000, unitCostCents: 0 }] },
          ...data,
        },
      });
    await order(9001, {});
    await order(9002, { status: 'CANCELLED', cancelCause: 'CUSTOMER', ratedAt: null });
    await prisma.stockItem.create({ data: { tenantId, name: 'Queijo', unit: 'KG', qtyMilli: 2000, avgCostCents: 4000, minQtyMilli: 5000 } });
    await prisma.stockItem.create({ data: { tenantId, name: 'Molho', unit: 'L', qtyMilli: 0, avgCostCents: 1000 } });
    await owner().get('/gestao/accounts').expect(200);
    const rent = await prisma.account.findFirstOrThrow({ where: { tenantId, group: 5 } });
    await prisma.financialEntry.create({ data: { tenantId, type: 'PAYABLE', accountId: rent.id, description: 'Aluguel', amountCents: 150000, competenceDate: at, dueDate: at } });

    const estoque = await text('pq nao traz o estoque');
    expect(estoque).toContain('Valor parado: *R$ 80,00* em 2 item(ns)');
    expect(estoque).toMatch(/Sem estoque \(1\): \*Molho/);
    expect(estoque).toMatch(/Acabando \(1\): Queijo/);
    expect(await text('vendas por dia dos últimos 7 dias')).toContain('*R$ 60,00* em 1 pedido(s)');
    expect(await text('qual dia menos movimento')).toContain('Movimento por dia da semana');
    expect(await text('horário de pico')).toContain('com 1 pedido(s)');
    expect(await text('formas de pagamento dos últimos 7 dias')).toContain('PIX: *R$ 65,00*');
    expect(await text('origem dos pedidos dos últimos 7 dias')).toContain('Cardápio Digital');
    expect(await text('clientes dos últimos 7 dias')).toContain('Compraram: *1* (1 novo(s), 0 que voltaram)');
    expect(await text('entregas dos últimos 7 dias')).toContain('*40 min*');
    expect(await text('contas a pagar')).toContain('vencidas R$ 1.500,00');
    expect(await text('despesas dos últimos 7 dias')).toContain('Prejuízo');
    expect(await text('cancelados dos últimos 7 dias')).toContain('Motivo do cliente: 1');
    expect(await text('avaliações dos últimos 7 dias')).toContain('Entrega: *4 de 5*');
    expect(await text('sem ficha dos últimos 7 dias')).toContain('• Lasanha');
    expect(await text('comparar últimos 7 dias')).toContain('contra os 7 dias anteriores');
    expect(await text('descontos dos últimos 7 dias')).toContain('nenhum desconto');
    expect(await text('perdas dos últimos 7 dias')).toContain('nenhuma perda');

    // Pergunta livre: a IA recebe todos os assuntos, sem nome de cliente.
    const service = app.get(ProfitAssistantService);
    await prisma.profitAssistantQuestion.deleteMany({ where: { tenantId, usedAi: true, question: 'x' } });
    let sent = '';
    service.ai = async (_system: string, user: string) => {
      sent = user;
      return { text: 'ok', inputTokens: 1, outputTokens: 1 };
    };
    await ask('o que devo comprar olhando os últimos 7 dias?').expect(200);
    service.ai = null;
    for (const part of ['Estoque agora: 2 itens', 'Média por dia da semana', 'Contas em aberto agora', 'DRE do período', 'Clientes: 1 compraram']) expect(sent).toContain(part);
    expect(sent).not.toContain('Bia');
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
