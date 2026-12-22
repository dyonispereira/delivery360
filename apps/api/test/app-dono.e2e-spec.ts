import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';
process.env.PAYMENTS_FAKE_ENABLED = 'true';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaService } = require('../src/prisma/prisma.service');

/** App do dono: o dia da loja (vendas, lucro, pedidos e alertas) e a sessão longa do celular. */
describe('App do dono (e2e)', () => {
  let app: INestApplication;
  const http = () => request(app.getHttpServer());
  const tokens: Record<string, string> = {};
  let adminToken: string;
  let tenantId: string;
  let ownerId: string;
  let slug: string;
  let product: string;
  const call = (method: 'get' | 'put' | 'post' | 'patch', url: string, token: string, tenant = tenantId) =>
    http()[method](url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenant);
  const summary = async (token = tokens.owner) => (await call('get', '/dono/resumo', token).expect(200)).body;
  const order = async (quantity: number) =>
    (await http()
      .post(`/public/stores/${slug}/orders`)
      .send({ type: 'PICKUP', customer: { name: 'Clara Dias', phone: '65966665555' }, items: [{ productId: product, quantity }], paymentMethod: 'CASH_ON_DELIVERY' })
      .expect(201)).body;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Cantina do Bolso' })).body.id;
    await admin(http().put(`/admin/tenants/${tenantId}/modules/cardapio`)).send({ active: true });
    for (const [k, email, role] of [['owner', 'dono@bolso.test', 'OWNER'], ['staff', 'atende@bolso.test', 'STAFF']]) {
      await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Pessoa', email, password: 'senha-forte-1', role }).expect(201);
      const login = (await http().post('/auth/login').send({ email, password: 'senha-forte-1', app: true }).expect(200)).body;
      tokens[k] = login.accessToken;
      if (k === 'owner') ownerId = login.user.id;
    }
    slug = (await call('get', '/cardapio/store', tokens.owner)).body.slug;
    await call('put', '/cardapio/store', tokens.owner).send({ isOpen: true, minOrderCents: 0, paymentMethods: ['CASH_ON_DELIVERY'], estimatedMinutes: 40 });
    const cat = (await call('post', '/cardapio/categories', tokens.owner).send({ name: 'Lanches' })).body.id;
    product = (await call('post', '/cardapio/products', tokens.owner).send({ categoryId: cat, name: 'X-Bolso', priceCents: 2000 })).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('só dono e gerente da própria loja', async () => {
    await call('get', '/dono/resumo', tokens.staff).expect(403);
    await http().get('/dono/resumo').expect(401);
  });

  it('sem o módulo Gestão mostra as vendas e o lucro fica vazio', async () => {
    await order(2);
    const r = await summary();
    expect(r.sales).toMatchObject({ orders: 1, cents: 4000, ticketCents: 4000, changeBps: null });
    expect(r.profit).toBeNull();
    expect(r.week).toHaveLength(7);
    expect(r.week[6]).toMatchObject({ day: r.today, orders: 1, cents: 4000 });
    expect(r.channels).toEqual([{ label: 'Cardápio Digital', orders: 1, cents: 4000 }]);
    expect(r.topProducts).toEqual([{ name: 'X-Bolso', quantity: 2, cents: 4000 }]);
    expect(r.openOrders).toHaveLength(1);
    expect(r.alerts).toEqual([]);
  });

  it('com Gestão, o lucro conta só o pedido concluído; cancelado sai da venda e vira aviso', async () => {
    await http().put(`/admin/tenants/${tenantId}/modules/gestao`).set('Authorization', `Bearer ${adminToken}`).send({ active: true });
    const prisma = app.get(PrismaService);
    await order(1);
    await order(3);
    const [first, second, third] = await prisma.order.findMany({ where: { tenantId }, orderBy: { number: 'asc' } });
    await prisma.orderItem.updateMany({ where: { orderId: first.id }, data: { unitCostCents: 500 } });
    await prisma.order.update({ where: { id: first.id }, data: { status: 'COMPLETED' } });
    await prisma.order.update({ where: { id: second.id }, data: { status: 'CANCELLED' } });
    // Um pedido novo esperando há 25 minutos e uma venda igual na semana passada.
    await prisma.orderStatusHistory.updateMany({ where: { orderId: third.id }, data: { createdAt: new Date(Date.now() - 25 * 60_000) } });

    const r = await summary();
    expect(r.sales).toMatchObject({ orders: 2, cents: 10000 });
    expect(r.profit).toMatchObject({ orders: 1, revenueCents: 4000, yesterdayCents: 0 });
    expect(r.profit.cents).toBeGreaterThan(2500); // 4000 − 1000 de custo − taxas
    expect(r.profit.cents).toBeLessThanOrEqual(3000);
    expect(r.openOrders).toEqual([expect.objectContaining({ number: third.number, stuck: true })]);
    expect(r.alerts.map((a: { key: string }) => a.key)).toEqual(['parado-novo', 'cancelados']);
  });

  it('conta vencida, insumo no fim e WhatsApp que caiu viram alertas; insumo nunca comprado não', async () => {
    const prisma = app.get(PrismaService);
    await call('get', '/gestao/accounts', tokens.owner).expect(200);
    const account = await prisma.account.findFirst({ where: { tenantId, code: '5.1' } });
    const day = new Date('2026-01-10T00:00:00Z');
    await prisma.financialEntry.create({ data: { tenantId, type: 'PAYABLE', accountId: account.id, description: 'Aluguel', amountCents: 150000, competenceDate: day, dueDate: day } });
    await prisma.stockItem.createMany({ data: [{ tenantId, name: 'Bacon', unit: 'KG', qtyMilli: 500, minQtyMilli: 1000 }, { tenantId, name: 'Nunca comprado', unit: 'KG' }] });
    await prisma.whatsappAccount.create({ data: { tenantId, instanceName: 'bolso', status: 'DISCONNECTED', connectedAt: new Date() } });
    const alerts = (await summary()).alerts as { key: string; text: string }[];
    expect(alerts.map((a) => a.key)).toEqual(expect.arrayContaining(['whatsapp', 'contas-vencidas', 'estoque']));
    expect(alerts.find((a) => a.key === 'estoque')!.text).toBe('Bacon.');
  });

  it('sessão do app dura 30 dias, a da equipe e a do painel não, e trocar a senha derruba o celular', async () => {
    const jwt = app.get(JwtService);
    const days = (token: string) => {
      const p = jwt.decode(token) as { iat: number; exp: number };
      return (p.exp - p.iat) / 86_400;
    };
    expect(days(tokens.owner)).toBe(30);
    const panel = (await http().post('/auth/login').send({ email: 'dono@bolso.test', password: 'senha-forte-1' })).body.accessToken;
    expect(days(panel)).toBeLessThan(1);
    const team = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123', app: true })).body.accessToken;
    expect(days(team)).toBeLessThan(1);

    await http()
      .patch(`/admin/tenants/${tenantId}/users/${ownerId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'Pessoa', email: 'dono@bolso.test', role: 'OWNER', password: 'senha-nova-22' })
      .expect(200);
    await call('get', '/dono/resumo', tokens.owner).expect(401);
    const again = (await http().post('/auth/login').send({ email: 'dono@bolso.test', password: 'senha-nova-22', app: true })).body.accessToken;
    await call('get', '/dono/resumo', again).expect(200);
  });
});
