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

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { OrdersService } = require('../src/cardapio/orders.service');

/** Lanche R$ 30 + taxa R$ 5 = R$ 35 por pedido; motoboy ganha R$ 7 por entrega. */
describe('Carteira do motoboy (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let adminToken: string;
  let tenantId: string;
  let slug: string;
  let phoneSeq = 4000;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const as = (token: string, tenant = tenantId) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenant),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenant),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenant),
    patch: (url: string) => http().patch(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenant),
  });
  const owner = () => as(tokens.OWNER);
  const staff = () => as(tokens.STAFF);
  const sync = () => app.get(GestaoSyncService).processPending(tenantId);
  const entry = (externalKey: string) => prisma.financialEntry.findUnique({ where: { tenantId_externalKey: { tenantId, externalKey } } });
  const drawer = async () => (await owner().get('/cardapio/pdv/caixa')).body.session.summary.expectedCashCents as number;

  const newCourier = async (name: string) => (await owner().post('/entregas/couriers').send({ name, phone: `(65) 9${phoneSeq++}-0000`, feeCents: 700 }).expect(201)).body.id as string;
  const row = async (courierId: string) => {
    const view = (await owner().get('/entregas/acertos').expect(200)).body;
    return { cashOpen: view.cashOpen as boolean, ...view.couriers.find((r: { courier: { id: string } }) => r.courier.id === courierId) };
  };
  type Row = Awaited<ReturnType<typeof row>>;
  const seen = (r: Row, extra: Record<string, unknown> = {}) => ({ cashCents: r.cashCents, netCents: r.netCents, deliveriesCount: r.deliveries.length, cashOpen: r.cashOpen, ...extra });

  /** Cria o pedido (site ou telefone), entrega com o motoboy e conclui pelo painel ou pelo app do motoboy (com o código). */
  async function delivered(courierId: string, paymentMethod: string, viaPhone = false, byApp = false) {
    const body = {
      type: 'DELIVERY',
      customer: { name: 'Cliente Teste', phone: `(65) 9${phoneSeq++}-1234` },
      address: { zoneId: ids.zone, street: 'Rua B', number: '20' },
      items: [{ productId: ids.product, quantity: 1 }],
      paymentMethod,
    };
    const res = viaPhone ? await staff().post('/cardapio/pdv/telefone/pedidos').send(body).expect(201) : await http().post(`/public/stores/${slug}/orders`).send(body).expect(201);
    const order = await prisma.order.findUniqueOrThrow({ where: { trackingCode: res.body.trackingCode } });
    await staff().patch(`/cardapio/orders/${order.id}/status`).send({ status: 'IN_PREPARATION' }).expect(200);
    await staff().post('/entregas/batches').send({ courierId, orderIds: [order.id] }).expect(201);
    if (byApp) {
      const { accessToken } = await prisma.courier.findUniqueOrThrow({ where: { id: courierId } });
      await staff().patch(`/cardapio/orders/${order.id}/status`).send({ status: 'READY' }).expect(200);
      await http().post(`/public/courier/${accessToken}/pickup`).send({ orderIds: [order.id] }).expect(200);
      await http().post(`/public/courier/${accessToken}/orders/${order.id}/deliver`).send({ code: order.deliveryCode ?? '1234', receiverName: 'Cliente' }).expect(200);
      return { id: order.id as string, code: order.trackingCode as string };
    }
    for (const status of ['READY', 'OUT_FOR_DELIVERY', 'COMPLETED']) await staff().patch(`/cardapio/orders/${order.id}/status`).send({ status }).expect(200);
    return { id: order.id as string, code: order.trackingCode as string };
  }

  async function tip(code: string, amountCents: number) {
    await http().post(`/public/orders/${code}/tip`).send({ amountCents }).expect(200);
    await http().post(`/public/orders/${code}/tip/simulate-payment`).expect(200);
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Loja da Carteira' })).body.id;
    for (const m of ['cardapio', 'pdv', 'entregas', 'gestao']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    for (const role of ['OWNER', 'STAFF']) {
      const email = `${role.toLowerCase()}@carteira.test`;
      await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: role === 'OWNER' ? 'Dona Rita Alves' : 'Atendente', email, password: 'senha-forte-1', role });
      tokens[role] = (await http().post('/auth/login').send({ email, password: 'senha-forte-1' })).body.accessToken;
    }
    slug = (await owner().get('/cardapio/store')).body.slug;
    await owner().put('/cardapio/store').send({ isOpen: true });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
    ids.product = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'X-Burger', priceCents: 3000 })).body.id;
    ids.zone = (await owner().post('/cardapio/zones').send({ name: 'Centro', feeCents: 500 })).body.id;
    await staff().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 10000 }).expect(201);
  });

  afterAll(async () => {
    await app.close();
  });

  const link = async (courierId: string) => `/public/courier/${(await prisma.courier.findUniqueOrThrow({ where: { id: courierId } })).accessToken}`;
  const wallet = async (courierId: string) => (await http().get(`${await link(courierId)}/carteira`).expect(200)).body;

  it('saldo é o mesmo do acerto; ganhos somam entregas, gorjeta no Pix e a anotada em dinheiro', async () => {
    const courier = await newCourier('Davi Carteira');
    const url = await link(courier);
    expect(await wallet(courier)).toMatchObject({ balance: { netCents: 0, deliveries: 0 }, settlements: [], tippable: [], periods: { dia: { totalCents: 0 } } });

    const cash = await delivered(courier, 'CASH_ON_DELIVERY');
    const card = await delivered(courier, 'CARD_ON_DELIVERY', false, true);
    await tip(card.code, 500);
    const check = async () => {
      const [w, r] = [await wallet(courier), await row(courier)];
      for (const k of ['cashCents', 'cardCents', 'feesCents', 'tipsCents', 'netCents']) expect(w.balance[k]).toBe(r[k]);
      expect(w.balance).toMatchObject({ deliveries: r.deliveries.length, tipsCount: r.tipsCount });
      return w;
    };
    // Antes e depois do financeiro rodar, o número é o mesmo.
    await check();
    await sync();
    let w = await check();
    expect(w.balance).toMatchObject({ cashCents: 3500, feesCents: 1400, tipsCents: 500, netCents: 1600, cashOrders: 1 });
    for (const p of ['dia', 'semana', 'mes']) expect(w.periods[p]).toMatchObject({ deliveries: 2, feesCents: 1400, tipsPixCents: 500, tipsPixCount: 1, tipsCashCents: 0, totalCents: 1900, openCents: 1900 });
    expect(w.tippable).toHaveLength(2);

    // Gorjeta em dinheiro: repetir corrige (não soma), não mexe no saldo nem no que a loja vê.
    const note = (body: Record<string, unknown>) => http().post(`${url}/carteira/gorjetas`).send(body);
    await note({ orderId: cash.id, amountCents: 300 }).expect(200);
    await Promise.all([1, 2, 3].map(() => note({ orderId: cash.id, amountCents: 520 }).expect(200)));
    w = await check();
    expect(w.balance.netCents).toBe(1600);
    expect(w.periods.dia).toMatchObject({ tipsCashCents: 520, tipsCashCount: 1, totalCents: 2420, openCents: 1900 });
    expect(await prisma.financialEntry.count({ where: { tenantId, amountCents: 520 } })).toBe(0);
    for (const amountCents of [0, 49, 20001, 10.5, 'x', null]) expect((await note({ orderId: cash.id, amountCents })).status).toBe(400);

    const day = (await http().get(`${url}/carteira/dias/${w.today}`).expect(200)).body;
    expect(day).toMatchObject({ deliveries: 2, totalCents: 2420 });
    expect(day.items.find((i: { orderId: string }) => i.orderId === cash.id)).toMatchObject({ feeCents: 700, tipCashCents: 520, paidInCash: true, byStore: true, feeState: 'OPEN' });
    expect(day.items.find((i: { orderId: string }) => i.orderId === card.id)).toMatchObject({ tipPixCents: 500, tipPixPaid: false, byStore: false });
    expect(JSON.stringify(day)).not.toContain('Cliente');
    for (const bad of ['2026-13-40', 'hoje', '2020-01-01']) expect((await http().get(`${url}/carteira/dias/${bad}`)).status).toBe(400);

    await http().delete(`${url}/carteira/gorjetas/${cash.id}`).expect(200);
    expect((await wallet(courier)).periods.dia.tipsCashCents).toBe(0);
  });

  it('acerto zera o saldo, mantém o ganho e deixa o comprovante com a gorjeta de cada pedido', async () => {
    const courier = await newCourier('Bruno Carteira');
    const other = await newCourier('Outro Motoboy');
    const a = await delivered(courier, 'CASH_ON_DELIVERY', false, true);
    await owner().post(`/entregas/acertos/${courier}`).send(seen(await row(courier))).expect(200);
    // Gorjeta que chegou depois do acerto da entrega: entra no próximo.
    await tip(a.code, 700);
    const b = await delivered(courier, 'CARD_ON_DELIVERY', false, true);
    await tip(b.code, 500);
    expect((await wallet(courier)).balance).toMatchObject({ netCents: -1900, deliveries: 1, tipsCount: 2 });
    await owner().post(`/entregas/acertos/${courier}`).send(seen(await row(courier), { payout: 'PIX' })).expect(200);

    const w = await wallet(courier);
    expect(w.balance).toMatchObject({ netCents: 0, deliveries: 0, tipsCount: 0 });
    expect(w.periods.dia).toMatchObject({ deliveries: 2, totalCents: 2600, openCents: 0, outsideCents: 0 });
    expect(w.settlements).toHaveLength(2);
    expect(w.settlements[0]).toMatchObject({ netCents: -1900, payout: 'PIX', deliveries: 1, userName: 'Dona Rita' });
    const url = await link(courier);
    const receipt = (await http().get(`${url}/carteira/acertos/${w.settlements[0].id}`).expect(200)).body;
    expect(receipt.items).toEqual([expect.objectContaining({ orderId: b.id, feeCents: 700, tipCents: 500, cashCents: 0 })]);
    expect(receipt.otherTips).toEqual([{ number: expect.any(Number), amountCents: 700 }]);

    // Outro motoboy não vê o comprovante nem anota gorjeta na entrega alheia.
    const wrong = await link(other);
    expect((await http().get(`${wrong}/carteira/acertos/${w.settlements[0].id}`)).status).toBe(404);
    expect((await http().post(`${wrong}/carteira/gorjetas`).send({ orderId: b.id, amountCents: 500 })).status).toBe(404);
    expect((await http().get('/public/courier/nao-existe/carteira')).status).toBe(404);
  });

  it('valor corrigido em Contas a pagar vale na carteira; de antes do acerto existir fica fora do saldo', async () => {
    const courier = await newCourier('Caio Carteira');
    const a = await delivered(courier, 'CARD_ON_DELIVERY');
    const b = await delivered(courier, 'CARD_ON_DELIVERY');
    await sync();
    const key = (id: string) => ({ tenantId_externalKey: { tenantId, externalKey: `delivery:${id}:${courier}` } });
    await prisma.financialEntry.update({ where: key(a.id), data: { amountCents: 900 } });
    await prisma.financialEntry.update({ where: key(b.id), data: { status: 'CANCELLED' } });
    let w = await wallet(courier);
    expect(w.balance.feesCents).toBe(900);
    expect(w.periods.dia).toMatchObject({ feesCents: 900, openCents: 900 });
    await prisma.courier.update({ where: { id: courier }, data: { settleFrom: new Date() } });
    w = await wallet(courier);
    expect(w.balance).toMatchObject({ netCents: 0, deliveries: 0 });
    expect(w.periods.dia).toMatchObject({ feesCents: 900, openCents: 0, outsideCents: 900 });
  });

  it('já pago em Contas a pagar não aparece como a receber; acréscimo nunca passa do valor corrigido', async () => {
    const courier = await newCourier('Beto Carteira');
    const paid = await delivered(courier, 'CARD_ON_DELIVERY');
    const cut = await delivered(courier, 'CARD_ON_DELIVERY');
    await prisma.order.update({ where: { id: cut.id }, data: { courierBonusCents: 800 } });
    await sync();
    const key = (id: string) => ({ tenantId_externalKey: { tenantId, externalKey: `delivery:${id}:${courier}` } });
    await prisma.financialEntry.update({ where: key(paid.id), data: { status: 'PAID' } });
    await prisma.financialEntry.update({ where: key(cut.id), data: { amountCents: 500 } });
    const w = await wallet(courier);
    expect(w.balance).toMatchObject({ deliveries: 1, feesCents: 500, bonusCents: 500, netCents: -500 });
    expect(w.balance.netCents).toBe((await row(courier)).netCents);
    expect(w.periods.dia).toMatchObject({ deliveries: 2, feesCents: 1200, openCents: 500 });
  });

  it('entrega mostra quanto ele ganha e o histórico traz a finalizada pela loja', async () => {
    const courier = await newCourier('Enzo Carteira');
    const done = await delivered(courier, 'CARD_ON_DELIVERY');
    const url = await link(courier);
    const hist = (await http().get(`${url}/history`).expect(200)).body;
    expect(hist.today).toMatchObject({ delivered: 1, feeCents: 700 });
    expect(hist.items).toEqual([expect.objectContaining({ id: done.id, outcome: 'DELIVERED', byStore: true, receiverName: null })]);
    expect(hist.items[0].order.customerName).toBe('Cliente');
    await delivered(courier, 'CARD_ON_DELIVERY', false, true);
    expect((await http().get(`${url}/history`)).body.items.map((i: { byStore: boolean }) => i.byStore)).toEqual([false, true]);
    const view = (await http().get(url).expect(200)).body;
    expect(view.batches[0].orders[0]).toMatchObject({ earnCents: 700 });
    expect(view.batches[0].orders[0].courierBonusCents).toBeUndefined();
  });
});
