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

describe('Reativar pedido cancelado por engano e mandar de novo ao motoboy (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let ownerToken: string;
  let staffToken: string;
  let tenantId: string;
  const ids: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    patch: (url: string) => http().patch(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
  });
  const owner = () => as(ownerToken);
  const staff = () => as(staffToken);
  const sync = () => app.get(GestaoSyncService).processPending(tenantId);
  const sale = (orderId: string) => prisma.financialEntry.findUnique({ where: { tenantId_externalKey: { tenantId, externalKey: `order:${orderId}:sale` } } });

  const items = () => [{ productId: ids.burger, quantity: 2 }];
  const delivery = (extra: Record<string, unknown> = {}) => ({
    type: 'DELIVERY',
    customer: { name: 'Maria das Dores Silva', phone: '(65) 99876-5432', document: '529.982.247-25' },
    address: { zoneId: ids.zone, street: 'Rua das Flores', number: '120', postalCode: '78110-000', city: 'Várzea Grande/MT', complement: 'Casa 2', reference: 'Portão azul' },
    items: items(),
    paymentMethod: 'CASH_ON_DELIVERY',
    changeForCents: 10000,
    ...extra,
  });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Lanchonete Reativa' })).body.id;
    for (const m of ['cardapio', 'pdv', 'entregas', 'gestao']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    for (const [name, email, role] of [
      ['Dona Lúcia', 'dono@reativa.test', 'OWNER'],
      ['Atendente Paulo Souza', 'atende@reativa.test', 'STAFF'],
    ]) {
      await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name, email, password: 'senha-forte-1', role });
    }
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@reativa.test', password: 'senha-forte-1' })).body.accessToken;
    staffToken = (await http().post('/auth/login').send({ email: 'atende@reativa.test', password: 'senha-forte-1' })).body.accessToken;

    await owner().get('/cardapio/store');
    // Loja fechada no botão: o pedido por telefone entra assim mesmo (a ligação está sendo atendida).
    await owner().put('/cardapio/store').send({ isOpen: false });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
    ids.burger = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'X-Tudo', priceCents: 2500 })).body.id;
    ids.zone = (await owner().post('/cardapio/zones').send({ name: 'Centro', feeCents: 700 })).body.id;
    const courier = await owner().post('/entregas/couriers').send({ name: 'Jorge Moto', phone: '(65) 91111-2222', feeCents: 600 });
    ids.courier = courier.body.id;
    ids.courierToken = courier.body.accessToken;
    await staff().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 5000 }).expect(201);
  });

  afterAll(async () => {
    await app.close();
  });

  const courierOrders = async () =>
    ((await http().get(`/public/courier/${ids.courierToken}`)).body.batches as { status: string; orders: { id: string }[] }[])
      .filter((b) => b.status === 'ASSIGNED' || b.status === 'OUT')
      .flatMap((b) => b.orders.map((o) => o.id));

  it('pedido pronto, atribuído ao motoboy e cancelado por engano: reativa, volta Pronto e vai de novo ao motoboy', async () => {
    const res = await staff().post('/cardapio/pdv/telefone/pedidos').send(delivery({ requestKey: 'reativa-0001' }));
    expect(res.status).toBe(201);
    ids.order = res.body.orderId;
    await staff().patch(`/cardapio/orders/${ids.order}/status`).send({ status: 'IN_PREPARATION' }).expect(200);
    await staff().patch(`/cardapio/orders/${ids.order}/status`).send({ status: 'READY' }).expect(200);
    await owner().post('/entregas/batches').send({ courierId: ids.courier, orderIds: [ids.order] }).expect(201);
    expect(await courierOrders()).toEqual([ids.order]);
    await sync();
    expect((await sale(ids.order))?.status).toBe('OPEN');

    // Cancelado: some do motoboy e o a receber é cancelado.
    await owner().patch(`/cardapio/orders/${ids.order}/status`).send({ status: 'CANCELLED' }).expect(200);
    await sync();
    expect(await courierOrders()).toEqual([]);
    expect((await sale(ids.order))?.status).toBe('CANCELLED');

    // Atendente não reativa; dono e gerente sim.
    expect((await owner().get(`/cardapio/orders/${ids.order}/detail`)).body.canReactivate).toBe(true);
    expect((await staff().post(`/cardapio/orders/${ids.order}/reactivate`)).status).toBe(403);
    const back = await owner().post(`/cardapio/orders/${ids.order}/reactivate`);
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({ status: 'READY', batchId: null, pickedUpAt: null });
    await sync();
    expect((await sale(ids.order))).toMatchObject({ status: 'OPEN', amountCents: 5700 });

    // Volta para a lista "para despachar" e o motoboy vê de novo depois de atribuir.
    const queue = (await staff().get('/entregas/overview')).body.queue as { id: string }[];
    expect(queue.map((o) => o.id)).toContain(ids.order);
    await owner().post('/entregas/batches').send({ courierId: ids.courier, orderIds: [ids.order] }).expect(201);
    expect(await courierOrders()).toEqual([ids.order]);

    const detail = await owner().get(`/cardapio/orders/${ids.order}/detail`);
    const last = detail.body.statusHistory.at(-1);
    expect(last).toMatchObject({ status: 'READY' });
    expect(last.note).toMatch(/^Pedido reativado por Dona Lúcia/);
    expect(last.byName).toBe('Dona Lúcia');
  });

  it('só uma vez; o segundo cancelamento cancela o a receber de novo', async () => {
    await owner().patch(`/cardapio/orders/${ids.order}/status`).send({ status: 'CANCELLED' }).expect(200);
    await sync();
    expect((await sale(ids.order))?.status).toBe('CANCELLED');
    const again = await owner().post(`/cardapio/orders/${ids.order}/reactivate`);
    expect(again.status).toBe(409);
    expect(again.body.message).toMatch(/já foi reativado/);
    // A ficha mostra quem cancelou e não oferece mais o botão.
    const detail = await owner().get(`/cardapio/orders/${ids.order}/detail`);
    expect(detail.body.canReactivate).toBe(false);
    expect(detail.body.statusHistory.at(-1)).toMatchObject({ status: 'CANCELLED', byName: 'Dona Lúcia' });
  });

  it('pedido que não está cancelado não reativa', async () => {
    const res = await staff().post('/cardapio/pdv/telefone/pedidos').send(delivery({ requestKey: 'reativa-0002' }));
    const r = await owner().post(`/cardapio/orders/${res.body.orderId}/reactivate`);
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/não está cancelado/);
  });
  it('pedido por telefone pago em dinheiro no caixa também reativa (não é pago online)', async () => {
    const res = await staff().post('/cardapio/pdv/telefone/pedidos').send(delivery({ type: 'PICKUP', address: undefined, changeForCents: undefined, requestKey: 'reativa-dinheiro' }));
    expect(res.status).toBe(201);
    const id = res.body.orderId;
    await staff().post(`/cardapio/pdv/telefone/pedidos/${id}/receber`).send({ payments: [{ key: 'CASH', amountCents: 5000 }] }).expect(201);
    await owner().patch(`/cardapio/orders/${id}/status`).send({ status: 'CANCELLED' }).expect(200);
    const r = await owner().post(`/cardapio/orders/${id}/reactivate`);
    expect(r.status).toBe(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).status).not.toBe('CANCELLED');
  });

  it('pedido pago online (Pix/cartão) continua sem reativar', async () => {
    const res = await staff().post('/cardapio/pdv/telefone/pedidos').send(delivery({ requestKey: 'reativa-online' }));
    const id = res.body.orderId;
    await owner().patch(`/cardapio/orders/${id}/status`).send({ status: 'CANCELLED' }).expect(200);
    await prisma.payment.create({ data: { tenantId, orderId: id, provider: 'asaas', method: 'PIX', amountCents: 5700, status: 'PAID' } });
    const r = await owner().post(`/cardapio/orders/${id}/reactivate`);
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/online/);
  });

  it('pontos e cashback devolvidos no cancelamento: valem de novo, e se já foram gastos o pedido não volta', async () => {
    const sums = async (customerId: string) => [
      (await prisma.cashbackTransaction.aggregate({ where: { customerId }, _sum: { cents: true } }))._sum.cents,
      (await prisma.loyaltyTransaction.aggregate({ where: { customerId }, _sum: { points: true } }))._sum.points,
    ];
    /** Pedido que usou todo o saldo do cliente (R$ 10 e 50 pontos) e foi cancelado: o saldo voltou. */
    const cancelled = async (n: number) => {
      const res = await staff().post('/cardapio/pdv/telefone/pedidos').send(delivery({ requestKey: `reativa-saldo-${n}`, customer: { name: `Saldo ${n}`, phone: `(65) 99444-000${n}` } }));
      expect(res.status).toBe(201);
      const id = res.body.orderId as string;
      const { customerId } = await prisma.order.update({ where: { id }, data: { cashbackUsedCents: 1000, pointsSpent: 50 } });
      await prisma.cashbackTransaction.createMany({ data: [{ tenantId, customerId, cents: 1000, kind: 'ADJUST' }, { tenantId, customerId, cents: -1000, kind: 'USE', orderId: id }] });
      await prisma.loyaltyTransaction.createMany({ data: [{ tenantId, customerId, points: 50, kind: 'ADJUST' }, { tenantId, customerId, points: -50, kind: 'REDEEM', orderId: id }] });
      await owner().patch(`/cardapio/orders/${id}/status`).send({ status: 'CANCELLED' }).expect(200);
      expect(await sums(customerId)).toEqual([1000, 50]);
      return { id, customerId };
    };

    const a = await cancelled(1);
    await owner().post(`/cardapio/orders/${a.id}/reactivate`).expect(200);
    expect(await sums(a.customerId)).toEqual([0, 0]);

    // Gastou o cashback, ou os pontos, em outro pedido.
    const b = await cancelled(2);
    await prisma.cashbackTransaction.create({ data: { tenantId, customerId: b.customerId, cents: -400, kind: 'USE' } });
    const c = await cancelled(3);
    await prisma.loyaltyTransaction.create({ data: { tenantId, customerId: c.customerId, points: -10, kind: 'REDEEM' } });
    for (const [o, what, saldo] of [[b, 'cashback', [600, 50]], [c, 'pontos', [1000, 40]]] as const) {
      const r = await owner().post(`/cardapio/orders/${o.id}/reactivate`);
      expect(r.status).toBe(409);
      expect(r.body.message).toContain(what);
      expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('CANCELLED');
      expect(await sums(o.customerId)).toEqual(saldo);
    }
  });
});
