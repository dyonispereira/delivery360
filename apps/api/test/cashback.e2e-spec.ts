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
const { customerToken, customerSecret } = require('../src/cardapio/customer-session');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { normalizePhone } = require('../src/cardapio/order-pricing');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaService } = require('../src/prisma/prisma.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GestaoSyncService } = require('../src/gestao/gestao-sync.service');

describe('Fidelidade: cashback (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let ownerToken: string;
  let tenantId: string;
  /** Chave do cliente que confirmou o WhatsApp (pontos e cashback só com ela). */
  const tok = (phone: string): string => customerToken(tenantId, normalizePhone(phone), customerSecret());
  let slug: string;
  const ids: Record<string, string> = {};
  const CAIO = '11955554444';

  const http = () => request(app.getHttpServer());
  const owner = () => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    patch: (url: string) => http().patch(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
  });
  const order = (extra: Record<string, unknown> = {}, quantity = 1) =>
    http()
      .post(`/public/stores/${slug}/orders`)
      .send({ type: 'PICKUP', customer: { name: 'Caio Lima', phone: CAIO, token: tok(CAIO) }, items: [{ productId: ids.pizza, quantity }], paymentMethod: 'CASH_ON_DELIVERY', ...extra });
  const orderId = async (trackingCode: string) => (await prisma.order.findUniqueOrThrow({ where: { trackingCode } })).id;
  const finish = async (id: string) => {
    for (const s of ['IN_PREPARATION', 'READY', 'COMPLETED']) expect((await owner().patch(`/cardapio/orders/${id}/status`).send({ status: s })).status).toBe(200);
  };
  const balance = async () => (await http().get(`/public/stores/${slug}/fidelidade?telefone=${CAIO}`).set('x-customer-token', tok(CAIO))).body.customer.cashbackCents;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Pizzaria Volta' })).body.id;
    for (const m of ['cardapio', 'gestao', 'pdv']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Dono Volta', email: 'dono@volta.test', password: 'senha-forte-1', role: 'OWNER' });
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@volta.test', password: 'senha-forte-1' })).body.accessToken;

    slug = (await owner().get('/cardapio/store')).body.slug;
    await owner().put('/cardapio/store').send({ isOpen: true, minOrderCents: 0, paymentMethods: ['PIX', 'CASH_ON_DELIVERY'] });
    ids.cat = (await owner().post('/cardapio/categories').send({ name: 'Pizzas' })).body.id;
    ids.pizza = (await owner().post('/cardapio/products').send({ categoryId: ids.cat, name: 'Calabresa', priceCents: 5000 })).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('dono liga o cashback de 10% (pontos desligados); a loja mostra a regra', async () => {
    expect((await owner().put('/cardapio/fidelidade').send({ cashbackEnabled: true, cashbackBps: 10 })).status).toBe(400);
    const save = await owner().put('/cardapio/fidelidade').send({ cashbackEnabled: true, cashbackBps: 1000, cashbackExpireDays: 60, cashbackMinOrderCents: 3000 });
    expect(save.status).toBe(200);
    const info = await http().get(`/public/stores/${slug}/fidelidade`);
    expect(info.body.program).toMatchObject({ pointsEnabled: false, cashback: { bps: 1000, expireDays: 60, minOrderCents: 3000 } });
  });

  it('pedido entregue devolve 10% dos produtos em cashback', async () => {
    const res = await order({}, 2);
    expect(res.status).toBe(201);
    expect(res.body.loyalty.cashback).toMatchObject({ orderCents: 1000, earned: false, balanceCents: 0 });
    ids.first = await orderId(res.body.trackingCode);
    await finish(ids.first);
    const track = await http().get(`/public/orders/${res.body.trackingCode}`);
    expect(track.body.loyalty.cashback).toMatchObject({ orderCents: 1000, earned: true, balanceCents: 1000 });
    expect(await balance()).toBe(1000);
  });

  it('no carrinho: mostra o saldo e só usa quando o cliente marca', async () => {
    const q = await http().post(`/public/stores/${slug}/quote`).set('x-customer-token', tok(CAIO)).send({ type: 'PICKUP', items: [{ productId: ids.pizza, quantity: 1 }], phone: CAIO });
    expect(q.body.loyalty.cashback).toMatchObject({ enabled: true, balanceCents: 1000, usedCents: 0 });
    expect(q.body.totalCents).toBe(5000);
    const qu = await http().post(`/public/stores/${slug}/quote`).set('x-customer-token', tok(CAIO)).send({ type: 'PICKUP', items: [{ productId: ids.pizza, quantity: 1 }], phone: CAIO, useCashback: true });
    expect(qu.body.loyalty.cashback).toMatchObject({ usedCents: 1000 });
    expect(qu.body.totalCents).toBe(4000);
  });

  it('sem confirmar o WhatsApp, o telefone sozinho não mostra nem usa o cashback', async () => {
    const st = await http().get(`/public/stores/${slug}/fidelidade?telefone=${CAIO}`);
    expect(st.body).toMatchObject({ customer: null, confirmNeeded: true });
    const q = await http().post(`/public/stores/${slug}/quote`).send({ type: 'PICKUP', items: [{ productId: ids.pizza, quantity: 1 }], phone: CAIO, useCashback: true });
    expect(q.body.loyalty).toMatchObject({ confirmNeeded: true, cashback: { balanceCents: 0, usedCents: 0, note: expect.stringContaining('Confirme seu WhatsApp') } });
    expect(q.body.totalCents).toBe(5000);
    // Pedido sem a chave: sai pelo preço cheio e o saldo do Caio fica intacto.
    const res = await http()
      .post(`/public/stores/${slug}/orders`)
      .send({ type: 'PICKUP', customer: { name: 'Outra pessoa', phone: CAIO }, items: [{ productId: ids.pizza, quantity: 1 }], paymentMethod: 'CASH_ON_DELIVERY', useCashback: true });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ totalCents: 5000, cashbackUsedCents: 0 });
    expect(await balance()).toBe(1000);
    await owner().patch(`/cardapio/orders/${await orderId(res.body.trackingCode)}/status`).send({ status: 'CANCELLED' });
  });

  it('usa o saldo no pedido; o caixa recebe o que o cliente pagou e o cashback vai para a DRE', async () => {
    const res = await order({ useCashback: true });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ totalCents: 4000, cashbackUsedCents: 1000, loyaltyDiscountCents: 1000 });
    ids.used = await orderId(res.body.trackingCode);
    expect(await balance()).toBe(0);

    await app.get(GestaoSyncService).processPending(tenantId);
    const entries = await prisma.financialEntry.findMany({ where: { tenantId, externalKey: { startsWith: `order:${ids.used}` } } });
    const by = (k: string) => entries.find((e: { externalKey: string }) => e.externalKey.endsWith(`:${k}`));
    expect(by('sale')).toMatchObject({ amountCents: 4000, memo: false });
    expect(by('loyalty')).toMatchObject({ amountCents: 1000, memo: true, description: expect.stringContaining('cashback') });

    const receipt = await owner().get(`/cardapio/pdv/pedidos/${ids.used}/cupom`);
    expect(receipt.body.discountCents).toBe(1000);
  });

  it('pedido cancelado devolve o cashback usado', async () => {
    expect((await owner().patch(`/cardapio/orders/${ids.used}/status`).send({ status: 'CANCELLED' })).status).toBe(200);
    expect(await balance()).toBe(1000);
  });

  it('pedido abaixo do mínimo não usa; Pix deixa pelo menos R$ 5 para pagar', async () => {
    const small = await owner().post('/cardapio/products').send({ categoryId: ids.cat, name: 'Broto', priceCents: 2000 });
    const q = await http().post(`/public/stores/${slug}/quote`).set('x-customer-token', tok(CAIO)).send({ type: 'PICKUP', items: [{ productId: small.body.id, quantity: 1 }], phone: CAIO, useCashback: true });
    expect(q.body.loyalty.cashback).toMatchObject({ usedCents: 0, note: expect.stringContaining('R$ 30,00') });

    await prisma.cashbackTransaction.create({ data: { tenantId, customerId: (await prisma.customer.findFirstOrThrow({ where: { tenantId, phone: CAIO } })).id, cents: 5000, kind: 'ADJUST', note: 'teste' } });
    const pix = await http().post(`/public/stores/${slug}/quote`).set('x-customer-token', tok(CAIO)).send({ type: 'PICKUP', items: [{ productId: ids.pizza, quantity: 1 }], phone: CAIO, useCashback: true, paymentMethod: 'PIX' });
    expect(pix.body.loyalty.cashback).toMatchObject({ balanceCents: 6000, usedCents: 4500 });
    expect(pix.body.totalCents).toBe(500);
    const cash = await http().post(`/public/stores/${slug}/quote`).set('x-customer-token', tok(CAIO)).send({ type: 'PICKUP', items: [{ productId: ids.pizza, quantity: 1 }], phone: CAIO, useCashback: true, paymentMethod: 'CASH_ON_DELIVERY' });
    expect(cash.body.totalCents).toBe(0);
  });

  it('saldo vence depois do prazo sem pedir; painel mostra o saldo e o resumo do mês', async () => {
    const list = await owner().get('/cardapio/fidelidade/clientes');
    expect(list.body.find((c: { phone: string }) => c.phone === CAIO)).toMatchObject({ cashbackCents: 6000 });
    const ov = await owner().get('/cardapio/fidelidade');
    expect(ov.body.month).toMatchObject({ cashbackIssuedCents: 1000, cashbackUsedCents: 0 });

    const old = new Date(Date.now() - 61 * 24 * 60 * 60 * 1000);
    await prisma.cashbackTransaction.updateMany({ where: { tenantId }, data: { createdAt: old } });
    expect(await balance()).toBe(0);
    expect(await prisma.cashbackTransaction.count({ where: { tenantId, kind: 'EXPIRE' } })).toBe(1);
  });
});
