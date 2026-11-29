import { INestApplication } from '@nestjs/common';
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
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GestaoSyncService } = require('../src/gestao/gestao-sync.service');

describe('Comissão da Delivery360 por venda online (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let adminToken: string;
  let ownerToken: string;
  let tenantId: string;
  let slug: string;
  const ids: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const admin = () => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${adminToken}`),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${adminToken}`),
  });
  const owner = () => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
  });
  const order = (paymentMethod: string) =>
    http()
      .post(`/public/stores/${slug}/orders`)
      .send({ type: 'PICKUP', customer: { name: 'Ana', phone: '(11) 98765-4321' }, items: [{ productId: ids.pizza, quantity: 1 }], paymentMethod });
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const plans = (await admin().get('/admin/plans')).body;
    tenantId = (await http().post('/admin/tenants').set('Authorization', `Bearer ${adminToken}`).send({ name: 'Cantina Comissão', planId: plans[0].id })).body.id;
    await http().put(`/admin/tenants/${tenantId}/modules/cardapio`).set('Authorization', `Bearer ${adminToken}`).send({ active: true });
    await http().post(`/admin/tenants/${tenantId}/users`).set('Authorization', `Bearer ${adminToken}`).send({ name: 'Dono', email: 'dono@comissao.test', password: 'senha-forte-1', role: 'OWNER' });
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@comissao.test', password: 'senha-forte-1' })).body.accessToken;
    slug = (await owner().get('/cardapio/store')).body.slug;
    await owner().put('/cardapio/store').send({ isOpen: true, minOrderCents: 0, paymentMethods: ['PIX', 'CASH_ON_DELIVERY'] });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Massas' })).body.id;
    ids.pizza = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'Lasanha', priceCents: 5000 })).body.id;
  });

  afterAll(async () => {
    await prisma.platformSettings.deleteMany();
    await app.close();
  });

  it('padrão começa sem comissão; só o super admin muda', async () => {
    const s = (await admin().get('/admin/commission')).body;
    expect(s.default).toMatchObject({ bps: 0, fixedCents: 0, label: 'sem comissão' });
    expect((await http().get('/admin/commission').set('Authorization', `Bearer ${ownerToken}`)).status).toBe(403);
    expect((await admin().put('/admin/commission').send({ bps: 5000, fixedCents: 0 })).status).toBe(400);
    const set = await admin().put('/admin/commission').send({ bps: 200, fixedCents: 50 });
    expect(set.body.default.label).toBe('2% + R$ 0,50');
  });

  it('Pix pelo site grava a comissão; dinheiro na entrega não', async () => {
    const pix = await order('PIX');
    expect(pix.status).toBe(201);
    const o = await prisma.order.findUniqueOrThrow({ where: { trackingCode: pix.body.trackingCode } });
    expect(o.platformFeeCents).toBe(150); // 2% de R$ 50 + R$ 0,50
    await http().post(`/public/orders/${pix.body.trackingCode}/simulate-payment`).expect(200);

    const cash = await order('CASH_ON_DELIVERY');
    expect((await prisma.order.findUniqueOrThrow({ where: { trackingCode: cash.body.trackingCode } })).platformFeeCents).toBe(0);
    ids.pix = o.id;
  });

  it('financeiro: venda pelo valor pago; comissão como despesa 2.6 já paga', async () => {
    await app.get(GestaoSyncService).processPending(tenantId);
    const sale = await prisma.financialEntry.findFirstOrThrow({ where: { tenantId, externalKey: `order:${ids.pix}:sale` } });
    expect(sale.amountCents).toBe(5000);
    const fee = await prisma.financialEntry.findFirstOrThrow({ where: { tenantId, externalKey: `order:${ids.pix}:platform` }, include: { account: true } });
    expect(fee).toMatchObject({ type: 'PAYABLE', amountCents: 150, status: 'PAID', counterparty: 'Delivery360' });
    expect(fee.account.code).toBe('2.6');
  });

  it('restaurante com taxa própria e volta ao padrão', async () => {
    const custom = await admin().put(`/admin/commission/tenants/${tenantId}`).send({ bps: 0, fixedCents: 99 });
    expect(custom.body).toMatchObject({ custom: true, label: 'R$ 0,99' });
    const pix = await order('PIX');
    expect((await prisma.order.findUniqueOrThrow({ where: { trackingCode: pix.body.trackingCode } })).platformFeeCents).toBe(99);
    await http().post(`/public/orders/${pix.body.trackingCode}/simulate-payment`).expect(200);
    expect((await admin().put(`/admin/commission/tenants/${tenantId}`).send({ useDefault: true })).body).toMatchObject({ custom: false, bps: 200 });
  });

  it('relatório: comissão a receber por restaurante (só vendas pagas)', async () => {
    await order('PIX'); // não pago: fica fora
    const r = (await admin().get(`/admin/commission/report?from=${today}&to=${today}`)).body;
    const row = r.rows.find((x: { tenantId: string }) => x.tenantId === tenantId);
    expect(row).toMatchObject({ orders: 2, salesCents: 10000, commissionCents: 249, label: '2% + R$ 0,50' });
    expect(r.totals.commissionCents).toBeGreaterThanOrEqual(249);
    expect((await admin().get('/admin/commission/report?from=2026-02-01&to=2026-01-01')).status).toBe(400);
  });

  it('o dono vê a comissão na tela de pagamento online', async () => {
    const st = (await owner().get('/cardapio/payments/account')).body;
    expect(st.commission).toMatchObject({ label: '2% + R$ 0,50' });
  });
});
