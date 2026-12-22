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
describe('Acerto do motoboy (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let adminToken: string;
  let tenantId: string;
  let slug: string;
  let phoneSeq = 1000;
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
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Loja do Acerto' })).body.id;
    for (const m of ['cardapio', 'pdv', 'entregas', 'gestao']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    for (const role of ['OWNER', 'STAFF']) {
      const email = `${role.toLowerCase()}@acerto.test`;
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

  it('motoboy devolve: site + telefone em dinheiro, menos entregas e gorjeta; gaveta e financeiro batem', async () => {
    const courier = await newCourier('Carlos Moto');
    const site = await delivered(courier, 'CASH_ON_DELIVERY', false, true);
    const phone = await delivered(courier, 'CASH_ON_DELIVERY', true);
    const card = await delivered(courier, 'CARD_ON_DELIVERY');
    await tip(site.code, 500);
    await sync();
    expect((await staff().get('/entregas/acertos')).status).toBe(403);

    const r = await row(courier);
    expect(r).toMatchObject({ cashCents: 7000, cardCents: 3500, feesCents: 2100, tipsCents: 500, netCents: 4400, cashOpen: true });
    expect((await staff().post(`/entregas/acertos/${courier}`).send(seen(r))).status).toBe(403);
    // Valores que não são os da tela: recusa e nada muda.
    expect((await owner().post(`/entregas/acertos/${courier}`).send(seen(r, { netCents: 4399 }))).status).toBe(409);
    expect(await prisma.courierSettlement.count({ where: { tenantId } })).toBe(0);

    const before = await drawer();
    // Clique duplo: uma baixa só.
    const both = await Promise.all([1, 2].map(() => owner().post(`/entregas/acertos/${courier}`).send(seen(r))));
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    expect((await drawer()) - before).toBe(4400);
    expect(both.find((x) => x.status === 200)!.body).toMatchObject({ netCents: 4400, deliveriesCount: 3, inCashSession: true, userName: 'Dona Rita', payout: null });

    await sync();
    for (const o of [site, phone, card]) expect(await entry(`delivery:${o.id}:${courier}`)).toMatchObject({ status: 'PAID', settleMethod: 'DINHEIRO' });
    // O telefone virou venda recebida; o site já estava e não foi lançado de novo.
    expect(await entry(`order:${phone.id}:sale`)).toMatchObject({ status: 'PAID', amountCents: 3500 });
    expect(await prisma.counterPayment.findMany({ where: { orderId: phone.id } })).toEqual([expect.objectContaining({ amountCents: 3500, method: 'CASH_ON_DELIVERY', label: 'Motoboy Carlos' })]);
    expect(await prisma.counterPayment.count({ where: { orderId: site.id } })).toBe(0);
    const t = await prisma.tip.findFirstOrThrow({ where: { orderId: site.id } });
    expect(t.paidOutAt).not.toBeNull();
    expect(await entry(`tip:${t.id}:out`)).toMatchObject({ status: 'PAID' });

    expect(await row(courier)).toMatchObject({ cashCents: 0, netCents: 0, deliveries: [] });
    const again = await staff().post(`/cardapio/pdv/telefone/pedidos/${phone.id}/receber`).send({ payments: [{ key: 'CASH', amountCents: 3500 }] });
    expect(again.status).toBe(409);
  });

  it('já recebido no caixa e já pago em Contas a pagar não entram de novo', async () => {
    const courier = await newCourier('Bruno Moto');
    const phone = await delivered(courier, 'CASH_ON_DELIVERY', true);
    const site = await delivered(courier, 'CASH_ON_DELIVERY');
    await staff().post(`/cardapio/pdv/telefone/pedidos/${phone.id}/receber`).send({ payments: [{ key: 'CASH', amountCents: 3500 }] }).expect(201);
    await sync();
    const fee = await entry(`delivery:${phone.id}:${courier}`);
    await prisma.financialEntry.update({ where: { id: fee!.id }, data: { status: 'PAID', paidAt: new Date(), settleMethod: 'PIX' } });

    const r = await row(courier);
    expect(r).toMatchObject({ cashCents: 3500, feesCents: 700, netCents: 2800 });
    const before = await drawer();
    await owner().post(`/entregas/acertos/${courier}`).send(seen(r)).expect(200);
    await sync();
    expect((await drawer()) - before).toBe(2800);
    expect(await entry(`delivery:${phone.id}:${courier}`)).toMatchObject({ status: 'PAID', settleMethod: 'PIX' });
    expect(await entry(`delivery:${site.id}:${courier}`)).toMatchObject({ status: 'PAID', settleMethod: 'DINHEIRO' });
  });

  it('loja deve ao motoboy: pede a forma; por Pix a gaveta não muda, em dinheiro ela paga', async () => {
    const courier = await newCourier('Diego Moto');
    const a = await delivered(courier, 'CARD_ON_DELIVERY');
    const r = await row(courier);
    expect(r).toMatchObject({ cashCents: 0, netCents: -700 });
    expect((await owner().post(`/entregas/acertos/${courier}`).send(seen(r))).status).toBe(400);
    let before = await drawer();
    await owner().post(`/entregas/acertos/${courier}`).send(seen(r, { payout: 'PIX' })).expect(200);
    expect(await drawer()).toBe(before);
    await sync();
    expect(await entry(`delivery:${a.id}:${courier}`)).toMatchObject({ status: 'PAID', settleMethod: 'PIX' });

    await delivered(courier, 'CARD_ON_DELIVERY');
    const r2 = await row(courier);
    before = await drawer();
    await owner().post(`/entregas/acertos/${courier}`).send(seen(r2, { payout: 'DINHEIRO' })).expect(200);
    expect(await drawer()).toBe(before - 700);
  });

  it('iFood em dinheiro cancelado depois de entregue: o dinheiro continua na conta do motoboy', async () => {
    const courier = await newCourier('Ivo Moto');
    const o = await delivered(courier, 'CASH_ON_DELIVERY');
    await prisma.order.update({ where: { id: o.id }, data: { channel: 'IFOOD' } });
    await sync();
    await prisma.$transaction((tx: unknown) => app.get(OrdersService).cancelFromChannel(tx, tenantId, o.id, 'Cancelado pelo iFood'));
    const r = await row(courier);
    expect(r).toMatchObject({ cashCents: 3500, feesCents: 700, netCents: 2800 });
    await owner().post(`/entregas/acertos/${courier}`).send(seen(r)).expect(200);
  });

  it('logo depois do acerto, Contas a pagar já não deixa pagar a mesma entrega', async () => {
    const courier = await newCourier('Jair Moto');
    const o = await delivered(courier, 'CASH_ON_DELIVERY');
    await sync();
    const fee = (await entry(`delivery:${o.id}:${courier}`))!;
    await owner().post(`/entregas/acertos/${courier}`).send(seen(await row(courier))).expect(200);
    // Tela de Contas a pagar que já estava aberta, sem esperar a rotina do financeiro.
    expect((await owner().post('/gestao/entries/pay-many').send({ ids: [fee.id], method: 'PIX' })).status).toBe(409);
  });

  it('gaveta sem dinheiro suficiente: recusa e nada fica pela metade', async () => {
    const courier = await newCourier('Elias Moto');
    await delivered(courier, 'CARD_ON_DELIVERY');
    const cash = await drawer();
    await owner().post('/cardapio/pdv/caixa/movimento').send({ kind: 'SANGRIA', amountCents: cash - 100 }).expect(201);
    const r = await row(courier);
    const res = await owner().post(`/entregas/acertos/${courier}`).send(seen(r, { payout: 'DINHEIRO' }));
    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/gaveta/);
    expect(await row(courier)).toMatchObject({ netCents: -700 });
    expect(await drawer()).toBe(100);
  });

  it('caixa fechado: com telefone em dinheiro pede para abrir; só com site dá baixa fora da gaveta', async () => {
    const courier = await newCourier('Fábio Moto');
    const other = await newCourier('Gil Moto');
    await delivered(courier, 'CASH_ON_DELIVERY', true);
    await delivered(other, 'CASH_ON_DELIVERY');
    const stale = await row(other);
    await staff().post('/cardapio/pdv/caixa/fechar').send({ countedCents: 100 }).expect(201);
    // A tela abriu com o caixa aberto e ele fechou no meio: confere de novo.
    expect((await owner().post(`/entregas/acertos/${other}`).send(seen(stale))).status).toBe(409);

    const phone = await owner().post(`/entregas/acertos/${courier}`).send(seen(await row(courier)));
    expect(phone.status).toBe(409);
    expect(phone.body.message).toMatch(/Abra o caixa/);
    const site = await owner().post(`/entregas/acertos/${other}`).send(seen(await row(other)));
    expect(site.status).toBe(200);
    expect(site.body).toMatchObject({ netCents: 2800, inCashSession: false });
    expect((await owner().get('/entregas/acertos')).body.recent[0]).toMatchObject({ courierName: 'Gil Moto', netCents: 2800 });
  });

  it('entregas de antes do início da contagem ficam de fora; motoboy de outra loja não existe', async () => {
    const courier = await newCourier('Hugo Moto');
    await delivered(courier, 'CASH_ON_DELIVERY');
    await prisma.courier.update({ where: { id: courier }, data: { settleFrom: new Date(Date.now() + 1000) } });
    expect(await row(courier)).toMatchObject({ cashCents: 0, deliveries: [] });

    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    const otherTenant = (await admin(http().post('/admin/tenants')).send({ name: 'Outra Loja' })).body.id;
    await admin(http().put(`/admin/tenants/${otherTenant}/modules/entregas`)).send({ active: true });
    await admin(http().post(`/admin/tenants/${otherTenant}/users`)).send({ name: 'Outro', email: 'outro@acerto.test', password: 'senha-forte-1', role: 'OWNER' });
    const token = (await http().post('/auth/login').send({ email: 'outro@acerto.test', password: 'senha-forte-1' })).body.accessToken;
    const res = await as(token, otherTenant).post(`/entregas/acertos/${courier}`).send({ cashCents: 0, netCents: 0, deliveriesCount: 0, cashOpen: false });
    expect(res.status).toBe(404);
  });
});
