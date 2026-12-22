import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { GeocodingService } from '../src/entregas/geocoding.service';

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

describe('Entregas: motoboys, lotes e código de 4 dígitos (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let adminToken: string;
  let ownerToken: string;
  let staffToken: string;
  let tenantId: string;
  let slug: string;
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

  /** Cria um pedido de entrega pago na entrega e já em preparo; devolve id e código de acompanhamento. */
  /** Atribui ao motoboy, marca pronto e confirma a retirada (pelo app do motoboy ou, sem link, pelo painel). */
  async function sendOut(courierId: string, orderIds: string[], token?: string) {
    const batch = await staff().post('/entregas/batches').send({ courierId, orderIds }).expect(201);
    for (const id of orderIds) await staff().patch(`/cardapio/orders/${id}/status`).send({ status: 'READY' });
    if (token) await http().post(`/public/courier/${token}/pickup`).send({ orderIds }).expect(200);
    else for (const id of orderIds) await staff().patch(`/cardapio/orders/${id}/status`).send({ status: 'OUT_FOR_DELIVERY' }).expect(200);
    return batch.body;
  }

  async function readyOrder(phone = '(11) 98765-4321') {
    const res = await http()
      .post(`/public/stores/${slug}/orders`)
      .send({
        type: 'DELIVERY',
        customer: { name: 'Cliente Entrega', phone },
        address: { zoneId: ids.zone, street: 'Rua B', number: '20' },
        items: [{ productId: ids.product, quantity: 1 }],
        paymentMethod: 'CASH_ON_DELIVERY',
      });
    const order = await prisma.order.findUniqueOrThrow({ where: { trackingCode: res.body.trackingCode } });
    await staff().patch(`/cardapio/orders/${order.id}/status`).send({ status: 'IN_PREPARATION' });
    return { id: order.id as string, code: res.body.trackingCode as string };
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const plans = (await http().get('/admin/plans').set('Authorization', `Bearer ${adminToken}`)).body;
    const full = plans.find((p: { name: string }) => p.name === 'Gestão 360');
    tenantId = (await http().post('/admin/tenants').set('Authorization', `Bearer ${adminToken}`).send({ name: 'Burger Express', planId: full.id })).body.id;
    for (const [email, role] of [
      ['dono@burger.test', 'OWNER'],
      ['func@burger.test', 'STAFF'],
    ]) {
      await http().post(`/admin/tenants/${tenantId}/users`).set('Authorization', `Bearer ${adminToken}`).send({ name: role, email, password: 'senha-forte-1', role });
    }
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@burger.test', password: 'senha-forte-1' })).body.accessToken;
    staffToken = (await http().post('/auth/login').send({ email: 'func@burger.test', password: 'senha-forte-1' })).body.accessToken;

    slug = (await owner().get('/cardapio/store')).body.slug;
    await owner().put('/cardapio/store').send({ isOpen: true });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
    ids.product = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'X-Burger', priceCents: 3000 })).body.id;
    ids.zone = (await owner().post('/cardapio/zones').send({ name: 'Centro', feeCents: 500 })).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('dono cadastra motoboy; funcionário não cadastra, mas vê a lista', async () => {
    const res = await owner().post('/entregas/couriers').send({ name: 'Carlos Moto', phone: '(11) 91111-2222', feeCents: 700, plate: 'abc-1d23' });
    expect(res.status).toBe(201);
    expect(res.body.accessToken).toHaveLength(24);
    ids.courier = res.body.id;
    ids.token = res.body.accessToken;
    expect((await staff().post('/entregas/couriers').send({ name: 'X', phone: '11911112222' })).status).toBe(403);
    expect((await staff().get('/entregas/couriers')).body).toHaveLength(1);
  });

  it('atribuir não tira o pedido do restaurante; só a retirada confirmada pelo motoboy põe a caminho', async () => {
    const a = await readyOrder();
    const b = await readyOrder('(11) 97777-0099');
    ids.a = a.id;
    ids.aCode = a.code;
    ids.b = b.id;
    await staff().patch(`/cardapio/orders/${a.id}/status`).send({ status: 'READY' }).expect(200);
    const overview = await staff().get('/entregas/overview');
    expect(overview.body.queue.map((o: { id: string }) => o.id)).toEqual([a.id, b.id]);
    expect(overview.body.queue[0].readyAt).toEqual(expect.any(String));

    const batch = await staff().post('/entregas/batches').send({ courierId: ids.courier, orderIds: [b.id, a.id] });
    expect(batch.status).toBe(201);
    expect(batch.body.number).toBe(1);
    ids.batch = batch.body.id;
    expect(batch.body.routeOrderIds).toEqual([a.id, b.id]);
    const dispatch = await staff().get('/entregas/overview');
    expect(dispatch.body.batches[0]).toMatchObject({ status: 'ASSIGNED', courier: { name: 'Carlos Moto' } });
    expect(dispatch.body.batches[0].orders.map((o: { id: string }) => o.id)).toEqual([a.id, b.id]);
    expect(dispatch.body.batches[0].orders[0]).toMatchObject({ status: 'READY', stageSince: expect.any(String), items: [expect.objectContaining({ name: 'X-Burger', quantity: 1 })] });

    // Atribuído: o cliente continua vendo "pronto / em preparo", sem motoboy a caminho.
    let track = await http().get(`/public/orders/${a.code}`);
    expect(track.body).toMatchObject({ status: 'READY', courierName: null });
    expect((await http().get(`/public/courier/${ids.token}`)).body.batches[0].orders).toHaveLength(2);

    // Retirar antes de pronto: nada é registrado (tudo ou nada).
    const early = await http().post(`/public/courier/${ids.token}/pickup`).send({ orderIds: [a.id, b.id] });
    expect(early.status).toBe(409);
    expect(early.body.message).toContain('ainda não está pronto');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('READY');

    await staff().patch(`/cardapio/orders/${b.id}/status`).send({ status: 'READY' }).expect(200);
    // Motoboy de outra loja não retira.
    const otherTenant2 = (await http().post('/admin/tenants').set('Authorization', `Bearer ${adminToken}`).send({ name: 'Vizinho' })).body.id;
    const intruder = await prisma.courier.create({ data: { tenantId: otherTenant2, name: 'Intruso', phone: '11900000001', accessToken: 'token-intruso-1234567890' } });
    expect((await http().post(`/public/courier/${intruder.accessToken}/pickup`).send({ orderIds: [a.id] })).status).toBe(404);

    const pick = await http().post(`/public/courier/${ids.token}/pickup`).send({ orderIds: [a.id, b.id] });
    expect(pick.status).toBe(200);
    expect(pick.body).toMatchObject({ already: false, pickedUp: [expect.objectContaining({ status: 'OUT_FOR_DELIVERY' }), expect.objectContaining({ status: 'OUT_FOR_DELIVERY' })] });
    // Toque repetido: devolve o já registrado, sem novo evento nem histórico.
    const again = await http().post(`/public/courier/${ids.token}/pickup`).send({ orderIds: [a.id, b.id] });
    expect(again.body.already).toBe(true);
    const evs = await prisma.domainEvent.findMany({ where: { tenantId, type: 'pedido.status' } });
    expect(evs.filter((ev: { payload: { orderId: string; to: string } }) => ev.payload.orderId === a.id && ev.payload.to === 'OUT_FOR_DELIVERY')).toHaveLength(1);
    expect(await prisma.orderStatusHistory.count({ where: { orderId: a.id, status: 'OUT_FOR_DELIVERY' } })).toBe(1);
    const picked = await prisma.order.findUniqueOrThrow({ where: { id: a.id } });
    expect(picked).toMatchObject({ pickedUpCourierId: ids.courier, pickedUpAt: expect.any(Date) });
    expect((await prisma.deliveryBatch.findUniqueOrThrow({ where: { id: ids.batch } })).status).toBe('OUT');

    track = await http().get(`/public/orders/${a.code}`);
    expect(track.body.status).toBe('OUT_FOR_DELIVERY');
    expect(track.body.courierName).toBe('Carlos');
    // o mesmo pedido não sai em dois lotes
    expect((await staff().post('/entregas/batches').send({ courierId: ids.courier, orderIds: [a.id] })).status).toBe(409);
  });

  it('tela do entregador: vê os pedidos sem o final do telefone do cliente', async () => {
    const view = await http().get(`/public/courier/${ids.token}`);
    expect(view.status).toBe(200);
    const orders = view.body.batches[0].orders;
    expect(orders.map((o: { id: string }) => o.id)).toEqual([ids.a, ids.b]);
    expect(JSON.stringify(view.body)).not.toContain('4321');
    expect(orders[0].phoneHint).toBe('(11) 98765-••••');
    expect((await http().get('/public/courier/link-invalido')).status).toBe(404);
  });

  it('localização ao vivo: cliente vê o motoboy só enquanto o pedido está com ele', async () => {
    expect((await http().get(`/public/orders/${ids.aCode}`)).body.courierLocation).toBeNull();
    const sent = await http().post(`/public/courier/${ids.token}/location`).send({ lat: -23.5505, lng: -46.6333, accuracy: 12 });
    expect(sent.body).toEqual({ tracking: true });
    const live = (await http().get(`/public/orders/${ids.aCode}`)).body.courierLocation;
    expect(live).toMatchObject({ lat: -23.5505, lng: -46.6333 });
    expect((await http().post(`/public/courier/${ids.token}/location`).send({ lat: 200, lng: 0 })).status).toBe(400);
  });

  it('mostra GPS e destino no mapa e permite ao gerente marcar o endereço', async () => {
    const destination = { lat: -23.5512, lng: -46.6305 };
    const path = `/entregas/orders/${ids.a}/destination`;
    await staff().patch(path).send(destination).expect(403);
    await owner().patch(path).send({ ...destination, lat: 100 }).expect(400);
    const mapPoint = async () =>
      (await http().get(`/public/courier/${ids.token}`)).body.batches.flatMap((b: { orders: { id: string; mapPoint: unknown }[] }) => b.orders).find((o: { id: string }) => o.id === ids.a).mapPoint;
    // Ponto achado sozinho pelo endereço não manda no mapa do motoboy; o que a loja marcou, sim.
    await prisma.order.update({ where: { id: ids.a }, data: { destinationLat: -23.5, destinationLng: -46.6, destinationLookupResult: 'FOUND' } });
    expect(await mapPoint()).toBeNull();
    await owner().patch(path).send(destination).expect(200);
    expect(await mapPoint()).toEqual(destination);
    const view = await staff().get('/entregas/map').expect(200);
    expect(view.body.couriers).toContainEqual(expect.objectContaining({
      id: ids.courier, point: { lat: -23.5505, lng: -46.6333 }, simulated: false,
    }));
    expect(view.body.stops).toContainEqual(expect.objectContaining({
      id: ids.a, courierId: ids.courier, sequence: 1, point: destination,
    }));
    const route = await staff().get(`/entregas/map/route/${ids.a}`).expect(200);
    expect(route.body).toEqual({
      kind: 'DIRECT', points: [{ lat: -23.5505, lng: -46.6333 }, destination],
    });
  });

  it('código errado conta tentativa; certo finaliza o pedido e gera custo do motoboy', async () => {
    const wrong = await http().post(`/public/courier/${ids.token}/orders/${ids.a}/deliver`).send({ code: '0000', receiverName: 'Maria Recebedora' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.message).toContain('restam 4');
    const ok = await http().post(`/public/courier/${ids.token}/orders/${ids.a}/deliver`).send({ code: '4321', receiverName: 'Maria Recebedora' });
    expect(ok.status).toBe(200);
    const done = (await http().get(`/public/orders/${ids.aCode}`)).body;
    expect(done.status).toBe('COMPLETED');
    expect(done.courierLocation).toBeNull();
    const ev = await prisma.domainEvent.findFirst({ where: { tenantId, type: 'entrega.concluida' } });
    expect(ev.payload).toMatchObject({ orderId: ids.a, courierId: ids.courier, courierFeeCents: 700 });
    expect((await prisma.deliveryBatch.findUniqueOrThrow({ where: { id: ids.batch } })).status).toBe('OUT');
  });

  it('5 erros bloqueiam o código até o restaurante liberar', async () => {
    for (let i = 0; i < 5; i++) await http().post(`/public/courier/${ids.token}/orders/${ids.b}/deliver`).send({ code: '1111', receiverName: 'Maria Recebedora' });
    expect((await http().post(`/public/courier/${ids.token}/orders/${ids.b}/deliver`).send({ code: '0099', receiverName: 'Maria Recebedora' })).status).toBe(423);
    expect((await staff().post(`/entregas/orders/${ids.b}/unlock-code`)).status).toBe(403);
    expect((await owner().post(`/entregas/orders/${ids.b}/unlock-code`)).status).toBe(200);
    expect((await http().post(`/public/courier/${ids.token}/orders/${ids.b}/deliver`).send({ code: '0099', receiverName: 'Maria Recebedora' })).status).toBe(200);
    const batch = await prisma.deliveryBatch.findUniqueOrThrow({ where: { id: ids.batch } });
    expect(batch.status).toBe('DONE');
    expect(batch.finishedAt).not.toBeNull();
    // sem entrega em andamento, a posição não é mais guardada
    expect((await http().post(`/public/courier/${ids.token}/location`).send({ lat: -23.1, lng: -46.1 })).body).toEqual({ tracking: false });
  });

  it('entrega exige nome de quem recebeu; painel mostra motoboy, placa, código e quem recebeu', async () => {
    const detail = (await staff().get(`/cardapio/orders/${ids.a}/detail`)).body;
    expect(detail.attempts).toHaveLength(1);
    expect(detail.attempts[0]).toMatchObject({
      outcome: 'DELIVERED',
      receiverName: 'Maria Recebedora',
      code: '4321',
      courierName: 'Carlos Moto',
      courierPlate: 'ABC-1D23',
      batchNumber: 1,
    });
    expect(detail.deliveredAt).not.toBeNull();
    const e = await readyOrder();
    await staff().post('/entregas/batches').send({ courierId: ids.courier, orderIds: [e.id] });
    // Entregar sem ter retirado: recusa.
    expect((await http().post(`/public/courier/${ids.token}/orders/${e.id}/deliver`).send({ code: '4321', receiverName: 'Maria' })).status).toBe(409);
    await staff().patch(`/cardapio/orders/${e.id}/status`).send({ status: 'READY' });
    await http().post(`/public/courier/${ids.token}/pickup`).send({ orderIds: [e.id] }).expect(200);
    const noName = await http().post(`/public/courier/${ids.token}/orders/${e.id}/deliver`).send({ code: '4321' });
    expect(noName.status).toBe(400);
    expect(noName.body.message.join(' ')).toContain('nome de quem recebeu');
    ids.e = e.id;
  });

  it('só o restaurante (dono/gerente) corrige o registro depois de entregue', async () => {
    const attemptId = (await owner().get(`/cardapio/orders/${ids.a}/detail`)).body.attempts[0].id;
    expect((await staff().patch(`/entregas/attempts/${attemptId}`).send({ receiverName: 'Outra' })).status).toBe(403);
    expect((await owner().patch(`/entregas/attempts/${attemptId}`).send({ receiverName: 'Maria da Silva' })).body.receiverName).toBe('Maria da Silva');
    expect(await prisma.auditLog.count({ where: { tenantId, action: 'delivery_attempt.fix' } })).toBe(1);
    // entregar de novo não muda nada
    expect((await http().post(`/public/courier/${ids.token}/orders/${ids.a}/deliver`).send({ code: '4321', receiverName: 'Xu' })).body).toMatchObject({ already: true });
  });

  it('ocorrência: cliente não atende volta o pedido ao restaurante, que reenvia ou cancela', async () => {
    const bad = await http().post(`/public/courier/${ids.token}/orders/${ids.e}/fail`).send({ reason: 'DORMINDO' });
    expect(bad.status).toBe(400);
    const fail = await http().post(`/public/courier/${ids.token}/orders/${ids.e}/fail`).send({ reason: 'CUSTOMER_ABSENT', note: 'Toquei 3 vezes' });
    expect(fail.status).toBe(200);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: ids.e } });
    expect(order).toMatchObject({ status: 'READY', batchId: null, deliveryIssue: 'CUSTOMER_ABSENT' });
    expect((await http().get(`/public/orders/${order.trackingCode}`)).body.deliveryIssue).toBe(true);
    // o motoboy não mexe mais neste pedido
    expect((await http().post(`/public/courier/${ids.token}/orders/${ids.e}/deliver`).send({ code: '4321', receiverName: 'Xu' })).status).toBe(404);
    const queue = (await staff().get('/entregas/overview')).body.queue;
    expect(queue.find((o: { id: string }) => o.id === ids.e)).toMatchObject({ deliveryIssue: 'CUSTOMER_ABSENT' });
    expect(await prisma.domainEvent.count({ where: { tenantId, type: 'entrega.ocorrencia' } })).toBe(1);
    // lote rodou (houve tentativa): conta como concluído, não cancelado
    const attempts = await prisma.deliveryAttempt.findMany({ where: { orderId: ids.e } });
    expect((await prisma.deliveryBatch.findUniqueOrThrow({ where: { id: attempts[0].batchId } })).status).toBe('DONE');

    // reenviar: a ocorrência sai do pedido e fica só no histórico
    await staff().post('/entregas/batches').send({ courierId: ids.courier, orderIds: [ids.e] });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: ids.e } })).deliveryIssue).toBeNull();
    await http().post(`/public/courier/${ids.token}/pickup`).send({ orderIds: [ids.e] }).expect(200);
    await http().post(`/public/courier/${ids.token}/orders/${ids.e}/fail`).send({ reason: 'CUSTOMER_REFUSED' });
    expect((await owner().patch(`/cardapio/orders/${ids.e}/status`).send({ status: 'CANCELLED', note: 'Cliente desistiu' })).status).toBe(200);
    const detail = (await owner().get(`/cardapio/orders/${ids.e}/detail`)).body;
    expect(detail.attempts.map((a: { failReason: string }) => a.failReason)).toEqual(['CUSTOMER_ABSENT', 'CUSTOMER_REFUSED']);
  });

  it('histórico do motoboy: entregas e ocorrências, só leitura', async () => {
    const hist = (await http().get(`/public/courier/${ids.token}/history`)).body;
    expect(hist.items.filter((i: { outcome: string }) => i.outcome === 'DELIVERED')).toHaveLength(2);
    expect(hist.items.filter((i: { outcome: string }) => i.outcome === 'FAILED')).toHaveLength(2);
    expect(hist.today).toMatchObject({ delivered: 2, failed: 2, feeCents: 1400 });
    expect(JSON.stringify(hist)).not.toContain('4321');
  });

  it('cliente avalia com estrelas e dá gorjeta; restaurante repassa ao motoboy', async () => {
    const track = (await http().get(`/public/orders/${ids.aCode}`)).body;
    expect(track).toMatchObject({ canRate: true, canTip: true, tipCourierName: 'Carlos', rating: null, tip: null });
    expect((await http().post(`/public/orders/${ids.aCode}/rating`).send({ store: 6, delivery: 5 })).status).toBe(400);
    expect((await http().post(`/public/orders/${ids.aCode}/rating`).send({ store: 5 })).status).toBe(400);
    const rated = await http().post(`/public/orders/${ids.aCode}/rating`).send({ store: 5, delivery: 4, comment: 'Chegou quentinho' });
    expect(rated.body.rating).toMatchObject({ store: 5, delivery: 4, comment: 'Chegou quentinho' });
    expect(rated.body.canRate).toBe(false);
    expect((await http().post(`/public/orders/${ids.aCode}/rating`).send({ store: 1, delivery: 1 })).status).toBe(409);
    // pedido ainda não entregue não pode ser avaliado
    const f = await readyOrder();
    expect((await http().post(`/public/orders/${f.code}/rating`).send({ store: 5, delivery: 5 })).status).toBe(409);
    expect((await http().post(`/public/orders/${f.code}/tip`).send({ amountCents: 500 })).status).toBe(409);

    expect((await http().post(`/public/orders/${ids.aCode}/tip`).send({ amountCents: 50 })).status).toBe(400);
    const tip = (await http().post(`/public/orders/${ids.aCode}/tip`).send({ amountCents: 500 })).body.tip;
    expect(tip).toMatchObject({ status: 'PENDING', amountCents: 500, canSimulate: true });
    expect(tip.pixCopyPaste).toContain('5.00');
    const paid = (await http().post(`/public/orders/${ids.aCode}/tip/simulate-payment`)).body;
    expect(paid.tip.status).toBe('PAID');
    expect(paid.canTip).toBe(false);
    expect((await prisma.domainEvent.findFirst({ where: { tenantId, type: 'gorjeta.recebida' } })).payload).toMatchObject({ courierId: ids.courier, amountCents: 500 });

    const tips = (await staff().get('/entregas/tips')).body;
    expect(tips).toEqual([expect.objectContaining({ amountCents: 500, paidOutAt: null, ratingDelivery: 4 })]);
    expect((await staff().post(`/entregas/couriers/${ids.courier}/tips/pay-out`)).status).toBe(403);
    expect((await owner().post(`/entregas/couriers/${ids.courier}/tips/pay-out`)).body).toEqual({ count: 1, totalCents: 500 });
    expect((await owner().post(`/entregas/couriers/${ids.courier}/tips/pay-out`)).status).toBe(409);
    const hist = (await http().get(`/public/courier/${ids.token}/history`)).body;
    expect(hist.tips).toEqual({ pendingCents: 0, paidOutCents: 500 });
    const detail = (await owner().get(`/cardapio/orders/${ids.a}/detail`)).body;
    expect(detail).toMatchObject({ ratingStore: 5, ratingDelivery: 4, tip: expect.objectContaining({ amountCents: 500 }) });
  });

  it('tirar pedido do lote volta para "pronto"; lote vazio é cancelado', async () => {
    const c = await readyOrder();
    const batch = await sendOut(ids.courier, [c.id], ids.token);
    expect((await staff().post(`/entregas/orders/${c.id}/remove-from-batch`)).status).toBe(200);
    expect((await http().get(`/public/orders/${c.code}`)).body.status).toBe('READY');
    expect((await prisma.deliveryBatch.findUniqueOrThrow({ where: { id: batch.id } })).status).toBe('CANCELLED');
  });

  it('Painel Motoboy: reatribuir antes da saída, outro motoboy não retira, cancelado não sai, lote retira só o selecionado', async () => {
    const pedro = (await owner().post('/entregas/couriers').send({ name: 'Pedro Moto', phone: '(11) 95555-6666', feeCents: 800 })).body;
    const [x, y, z] = [await readyOrder(), await readyOrder(), await readyOrder()];
    for (const o of [x, y, z]) await staff().patch(`/cardapio/orders/${o.id}/status`).send({ status: 'READY' }).expect(200);
    const batch = (await staff().post('/entregas/batches').send({ courierId: ids.courier, orderIds: [x.id, y.id, z.id] }).expect(201)).body;

    // Pedro não está com esses pedidos.
    const wrong = await http().post(`/public/courier/${pedro.accessToken}/pickup`).send({ orderIds: [x.id] });
    expect(wrong.status).toBe(409);
    expect(wrong.body.message).toContain('não está mais com você');

    // Reatribui o Z para o Pedro antes da retirada: a etapa não muda.
    await staff().post(`/entregas/orders/${z.id}/reassign`).send({ courierId: pedro.id }).expect(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: z.id } })).status).toBe('READY');
    expect((await http().post(`/public/courier/${ids.token}/pickup`).send({ orderIds: [z.id] })).status).toBe(409);

    // Y cancelado na fila: sai da tela do motoboy e não pode ser retirado.
    await owner().patch(`/cardapio/orders/${y.id}/status`).send({ status: 'CANCELLED', note: 'Cliente desistiu' }).expect(200);
    const view = (await http().get(`/public/courier/${ids.token}`)).body;
    const mine = view.batches.find((b: { id: string }) => b.id === batch.id);
    expect(mine.orders.map((o: { id: string }) => o.id)).toEqual([x.id]);
    const cancelled = await http().post(`/public/courier/${ids.token}/pickup`).send({ orderIds: [x.id, y.id] });
    expect(cancelled.status).toBe(409);
    expect(cancelled.body.message).toContain('cancelado');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: x.id } })).status).toBe('READY');

    // Retira só o X; o lote do Pedro continua atribuído.
    await http().post(`/public/courier/${ids.token}/pickup`).send({ orderIds: [x.id] }).expect(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: z.id } })).status).toBe('READY');
    const panel = (await staff().get('/entregas/overview')).body;
    expect(panel.batches.find((b: { courier: { id: string } }) => b.courier.id === pedro.id)).toMatchObject({ status: 'ASSIGNED' });
    // Depois de retirado, não reatribui.
    expect((await staff().post(`/entregas/orders/${x.id}/reassign`).send({ courierId: pedro.id })).status).toBe(409);
    // Tirar o Z do Pedro antes de sair: volta à fila sem mudar de etapa e o lote vazio é cancelado.
    await staff().post(`/entregas/orders/${z.id}/remove-from-batch`).expect(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: z.id } })).status).toBe('READY');
    expect((await staff().get('/entregas/overview')).body.queue.map((o: { id: string }) => o.id)).toContain(z.id);
    await owner().patch(`/cardapio/orders/${z.id}/status`).send({ status: 'CANCELLED' }).expect(200);
  });

  it('redistribuído e finalizado pelo painel: um único custo, para o último motoboy', async () => {
    const e = await readyOrder();
    await sendOut(ids.courier, [e.id], ids.token);
    await staff().post(`/entregas/orders/${e.id}/remove-from-batch`).expect(200);
    const julia = (await owner().post('/entregas/couriers').send({ name: 'Júlia Moto', phone: '(11) 93333-4444', feeCents: 900 })).body;
    await staff().post('/entregas/batches').send({ courierId: julia.id, orderIds: [e.id] }).expect(201);
    // Saída marcada pelo painel vale como retirada.
    await staff().patch(`/cardapio/orders/${e.id}/status`).send({ status: 'OUT_FOR_DELIVERY' }).expect(200);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: e.id } })).pickedUpCourierId).toBe(julia.id);
    await staff().patch(`/cardapio/orders/${e.id}/status`).send({ status: 'COMPLETED' }).expect(200);
    const evs = await prisma.domainEvent.findMany({ where: { tenantId, type: 'entrega.concluida' } });
    const mine = evs.filter((ev: { payload: { orderId: string } }) => ev.payload.orderId === e.id);
    expect(mine).toHaveLength(1);
    expect(mine[0].payload).toMatchObject({ courierId: julia.id, courierFeeCents: 900 });
    await owner().get('/gestao/summary').expect(200);
    const costs = await prisma.financialEntry.findMany({ where: { tenantId, source: 'entregas', externalKey: { startsWith: `delivery:${e.id}` } } });
    expect(costs).toHaveLength(1);
    expect(costs[0]).toMatchObject({ amountCents: 900, counterparty: 'Júlia Moto' });
  });

  it('devolução no despacho: perda cancela o pedido e baixa a ficha técnica uma vez só', async () => {
    const buy = await owner().post('/estoque/compras').send({ supplier: 'Mercado', date: '2026-12-17', accountCode: '3.1', paid: true, items: [{ name: 'Pão da devolução', unit: 'UN', qty: 10, totalCents: 2000 }] });
    expect(buy.status).toBe(201);
    const pao = (await owner().get('/estoque/itens')).body.find((i: { name: string }) => i.name === 'Pão da devolução');
    expect((await owner().patch(`/cardapio/products/${ids.product}`).send({ costItems: [{ name: 'Pão', kind: 'INGREDIENT', costCents: 0, stockItemId: pao.id, stockQty: 1 }], manageStock: true })).status).toBe(200);
    const o = await readyOrder('(11) 97777-1111');
    await sendOut(ids.courier, [o.id], ids.token);
    await http().post(`/public/courier/${ids.token}/orders/${o.id}/fail`).send({ reason: 'CUSTOMER_REFUSED' }).expect(200);
    const sync = () => app.get(GestaoSyncService).processPending(tenantId);
    await sync();
    const before = (await prisma.stockItem.findUniqueOrThrow({ where: { id: pao.id } })).qtyMilli;

    expect((await staff().post(`/cardapio/orders/${o.id}/return-treatment`).send({ kind: 'PERDA' })).status).toBe(403);
    const r = await owner().post(`/cardapio/orders/${o.id}/return-treatment`).send({ kind: 'PERDA', note: 'Lanche frio' });
    expect(r.status).toBe(200);
    expect(r.body.writeOff).toMatchObject({ kind: 'PERDA', reason: 'DEVOLUCAO', orderId: o.id, totalCents: 200 });
    const again = await owner().post(`/cardapio/orders/${o.id}/return-treatment`).send({ kind: 'USO_CONSUMO' });
    expect(again.body).toMatchObject({ already: true, writeOff: { id: r.body.writeOff.id } });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('CANCELLED');
    await sync();
    await sync();
    // Cancelamento devolve o que a venda tirou (se tirou) e a perda tira de novo: no fim, um pão a menos.
    const sold = before < 10000 ? 1000 : 0;
    expect((await prisma.stockItem.findUniqueOrThrow({ where: { id: pao.id } })).qtyMilli).toBe(before + sold - 1000);
    expect(await prisma.stockMove.count({ where: { itemId: pao.id, kind: 'PERDA' } })).toBe(1);

    const plain = await readyOrder('(11) 97777-2222');
    expect((await owner().post(`/cardapio/orders/${plain.id}/return-treatment`).send({ kind: 'PERDA' })).status).toBe(400);
    await owner().patch(`/cardapio/orders/${plain.id}/status`).send({ status: 'CANCELLED', note: 'Teste' }).expect(200);
  });

  it('motoboy marca como foi com o cliente ao entregar e na ocorrência; fica no pedido', async () => {
    const a = await readyOrder('(11) 96666-5555');
    const b = await readyOrder('(11) 96666-4444');
    await sendOut(ids.courier, [a.id, b.id], ids.token);
    expect((await http().post(`/public/courier/${ids.token}/orders/${a.id}/deliver`).send({ code: '5555', receiverName: 'Ana', customerTags: ['INVENTADA'] })).status).toBe(400);
    await http().post(`/public/courier/${ids.token}/orders/${a.id}/deliver`)
      .send({ code: '5555', receiverName: 'Ana', customerTags: ['GOOD', 'SLOW_TO_RECEIVE', 'SLOW_TO_RECEIVE'], customerNote: ' Demorou 10 min para descer ' }).expect(200);
    await http().post(`/public/courier/${ids.token}/orders/${b.id}/fail`).send({ reason: 'ADDRESS_NOT_FOUND', customerTags: ['HARD_TO_FIND'] }).expect(200);
    const da = (await owner().get(`/cardapio/orders/${a.id}/detail`)).body.attempts.at(-1);
    expect(da).toMatchObject({ customerTags: ['SLOW_TO_RECEIVE'], customerNote: 'Demorou 10 min para descer' });
    const db = (await owner().get(`/cardapio/orders/${b.id}/detail`)).body.attempts.at(-1);
    expect(db).toMatchObject({ outcome: 'FAILED', customerTags: ['HARD_TO_FIND'], customerNote: null });
    await owner().patch(`/cardapio/orders/${b.id}/status`).send({ status: 'CANCELLED', note: 'Teste' }).expect(200);
  });

  it('motoboy de outro restaurante não confirma pedido daqui; link novo derruba o antigo', async () => {
    const d = await readyOrder();
    await staff().post('/entregas/batches').send({ courierId: ids.courier, orderIds: [d.id] });
    const otherTenant = (await http().post('/admin/tenants').set('Authorization', `Bearer ${adminToken}`).send({ name: 'Outro Lugar' })).body.id;
    const stranger = await prisma.courier.create({ data: { tenantId: otherTenant, name: 'Estranho', phone: '11900000000', accessToken: 'token-estranho-123456789' } });
    expect((await http().post(`/public/courier/${stranger.accessToken}/orders/${d.id}/deliver`).send({ code: '4321', receiverName: 'Maria Recebedora' })).status).toBe(404);

    const rotated = await owner().post(`/entregas/couriers/${ids.courier}/new-link`);
    expect((await http().get(`/public/courier/${ids.token}`)).status).toBe(404);
    expect((await http().get(`/public/courier/${rotated.body.accessToken}`)).status).toBe(200);
  });

  it('desligar o módulo Entregas bloqueia painel e link do motoboy', async () => {
    const token = (await prisma.courier.findUniqueOrThrow({ where: { id: ids.courier } })).accessToken;
    await http().put(`/admin/tenants/${tenantId}/modules/entregas`).set('Authorization', `Bearer ${adminToken}`).send({ active: false });
    expect((await owner().get('/entregas/overview')).status).toBe(403);
    expect((await http().get(`/public/courier/${token}`)).status).toBe(404);
    await http().put(`/admin/tenants/${tenantId}/modules/entregas`).set('Authorization', `Bearer ${adminToken}`).send({ active: true });
  });
  it('preenche pontos pendentes pela cidade da loja e mantém as correções manuais', async () => {
    await owner().put('/cardapio/store').send({ city: 'Sinop - MT' }).expect(200);
    const existing = await readyOrder();
    const manual = { lat: -11.88, lng: -55.52 };
    await owner().patch(`/entregas/orders/${existing.id}/destination`).send(manual).expect(200);

    const incoming = await http().post(`/public/stores/${slug}/orders`).send({
      type: 'DELIVERY',
      customer: { name: 'Cliente CEP', phone: '11977774444' },
      address: { zoneId: ids.zone, street: 'Rua B', number: '20', postalCode: '78550-001' },
      items: [{ productId: ids.product, quantity: 1 }],
      paymentMethod: 'CASH_ON_DELIVERY',
    }).expect(201);
    const order = await prisma.order.findUniqueOrThrow({ where: { trackingCode: incoming.body.trackingCode } });
    expect(order.addressPostalCode).toBe('78550001');
    await staff().patch(`/cardapio/orders/${order.id}/status`).send({ status: 'IN_PREPARATION' }).expect(200);

    const original = process.env.DELIVERY_GEOCODING_URL;
    process.env.DELIVERY_GEOCODING_URL = 'https://geocoder.example.test/search';
    const mocked = jest.spyOn(global, 'fetch').mockImplementation(async () => Response.json([{
      lat: '-11.87', lon: '-55.51',
      address: {
        country_code: 'br', city: 'Sinop', 'ISO3166-2-lvl4': 'BR-MT',
        road: 'Rua B', house_number: '20', suburb: 'Centro', postcode: '78550-001',
      },
    }]));
    try {
      await app.get(GeocodingService).processPending();
      expect(mocked).toHaveBeenCalled();
      const map = (await owner().get('/entregas/map').expect(200)).body;
      expect(map.stops).toContainEqual(expect.objectContaining({
        id: order.id, destinationState: 'LOCATED', point: { lat: -11.87, lng: -55.51 },
      }));
      expect(map.stops).toContainEqual(expect.objectContaining({ id: existing.id, point: manual }));
      const count = mocked.mock.calls.length;
      await app.get(GeocodingService).processPending();
      expect(mocked).toHaveBeenCalledTimes(count);
    } finally {
      mocked.mockRestore();
      if (original === undefined) delete process.env.DELIVERY_GEOCODING_URL;
      else process.env.DELIVERY_GEOCODING_URL = original;
    }
  });

  it('motoboy com entrega em aberto não pode ser desativado; depois de concluir, pode', async () => {
    const id = (await owner().post('/entregas/couriers').send({ name: 'Saída Moto', phone: '(11) 91111-7777', feeCents: 700 })).body.id;
    const o = await readyOrder();
    await sendOut(id, [o.id]);
    const off = () => owner().patch(`/entregas/couriers/${id}`).send({ active: false });
    const no = await off();
    expect([no.status, no.body.message]).toEqual([409, expect.stringContaining('Saída Moto ainda está com o pedido #')]);
    await staff().post(`/entregas/orders/${o.id}/remove-from-batch`);
    await staff().patch(`/cardapio/orders/${o.id}/status`).send({ status: 'CANCELLED', note: 'Cliente desistiu' });
    expect((await off()).body).toMatchObject({ active: false });
  });
});
