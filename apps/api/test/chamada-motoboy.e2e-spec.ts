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

/** Loja e motoboys em Cuiabá: "perto" a ~1 km, "medio" a ~2 km e "longe" a ~6 km (fora dos 3 km). */
const LOJA = { lat: -15.6, lng: -56.1 };
const POS = { perto: { lat: -15.591, lng: -56.1 }, medio: { lat: -15.582, lng: -56.1 }, longe: { lat: -15.546, lng: -56.1 } };

describe('Chamada de motoboy com aceite e ordem pelo GPS (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let adminToken: string;
  let ownerToken: string;
  let tenantId: string;
  let slug: string;
  const ids: Record<string, string> = {};
  const tok: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    patch: (url: string) => http().patch(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
  });
  const owner = () => as(ownerToken);
  const support = () => as(adminToken);
  const courier = (k: string) => ({
    view: () => http().get(`/public/courier/${tok[k]}`),
    available: (available: boolean) => http().post(`/public/courier/${tok[k]}/disponivel`).send({ available }),
    at: (p: { lat: number; lng: number }) => http().post(`/public/courier/${tok[k]}/location`).send(p),
    accept: (offerId: string) => http().post(`/public/courier/${tok[k]}/chamadas/${offerId}/aceitar`),
    refuse: (offerId: string) => http().post(`/public/courier/${tok[k]}/chamadas/${offerId}/recusar`),
  });

  async function readyOrder(phone: string) {
    const res = await http()
      .post(`/public/stores/${slug}/orders`)
      .send({
        type: 'DELIVERY',
        customer: { name: 'Cliente Chamada', phone },
        address: { zoneId: ids.zone, street: 'Rua B', number: '20' },
        items: [{ productId: ids.product, quantity: 1 }],
        paymentMethod: 'CASH_ON_DELIVERY',
      });
    const order = await prisma.order.findUniqueOrThrow({ where: { trackingCode: res.body.trackingCode } });
    await owner().patch(`/cardapio/orders/${order.id}/status`).send({ status: 'IN_PREPARATION' }).expect(200);
    await owner().patch(`/cardapio/orders/${order.id}/status`).send({ status: 'READY' }).expect(200);
    return order.id as string;
  }

  /** Volta o relógio da chamada (rodada começou há X min) e vence a oferta tocando. */
  async function age(callId: string, minutes: number) {
    await prisma.deliveryCall.update({ where: { id: callId }, data: { roundStartedAt: new Date(Date.now() - minutes * 60_000) } });
    await prisma.deliveryCallOffer.updateMany({ where: { callId, response: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
  }
  const call = async (id: string) => (await owner().get('/entregas/chamadas')).body.find((c: { id: string }) => c.id === id);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Chamadas Burger' })).body.id;
    for (const m of ['cardapio', 'entregas']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Dona', email: 'dono@chamadas.test', password: 'senha-forte-1', role: 'OWNER' });
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@chamadas.test', password: 'senha-forte-1' })).body.accessToken;
    slug = (await owner().get('/cardapio/store')).body.slug;
    await http().put('/cardapio/store').set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId).send({ isOpen: true });
    await prisma.store.update({ where: { tenantId }, data: { storeLat: LOJA.lat, storeLng: LOJA.lng } });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
    ids.product = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'X-Burger', priceCents: 3000 })).body.id;
    ids.zone = (await owner().post('/cardapio/zones').send({ name: 'Centro', feeCents: 500 })).body.id;
    for (const [k, phone] of [['perto', '65991110001'], ['medio', '65991110002'], ['longe', '65991110003'], ['fora', '65991110004']]) {
      const c = (await owner().post('/entregas/couriers').send({ name: `Moto ${k}`, phone, feeCents: 700 })).body;
      ids[k] = c.id;
      tok[k] = c.accessToken;
    }
    for (const k of ['perto', 'medio', 'longe'] as const) {
      await courier(k).available(true).expect(200);
      expect((await courier(k).at(POS[k]).expect(200)).body).toEqual({ tracking: true });
    }
    // "fora" não marcou disponível: a posição não é guardada.
    expect((await courier('fora').at(POS.perto).expect(200)).body).toEqual({ tracking: false });
  });

  afterAll(async () => {
    await app.close();
  });

  it('chama do mais perto ao mais longe; recusa e prazo passam adiante; 10 min = pendência', async () => {
    const a = await readyOrder('(65) 98888-0001');
    ids.a = a;
    const res = await owner().post('/entregas/chamadas').send({ orderIds: [a] });
    expect(res.status).toBe(201);
    ids.call = res.body.id;
    expect(res.body).toMatchObject({ status: 'OPEN', phase: 'NEAR', ringing: { courierName: 'Moto perto' } });
    // Mesmo pedido não ganha duas chamadas.
    expect((await owner().post('/entregas/chamadas').send({ orderIds: [a] })).status).toBe(409);

    const offer = (await courier('perto').view()).body.callOffer;
    expect(offer).toMatchObject({ feeCents: 700, orders: [expect.objectContaining({ number: expect.any(Number) })] });
    expect((await courier('medio').view()).body.callOffer).toBeNull();
    await courier('perto').refuse(offer.offerId).expect(200);
    expect((await call(ids.call)).ringing).toMatchObject({ courierName: 'Moto medio' });

    // Médio deixou passar o prazo; sem mais ninguém a até 3 km, já toca para o mais longe.
    await age(ids.call, 1);
    expect((await call(ids.call))).toMatchObject({ phase: 'NEAR', ringing: { courierName: 'Moto longe', distanceM: expect.any(Number) } });
    // Todos já receberam nesta rodada: ninguém toca até a pendência.
    await age(ids.call, 6);
    expect((await call(ids.call))).toMatchObject({ phase: 'WIDE', ringing: null });
    await age(ids.call, 11);
    const pend = await call(ids.call);
    expect(pend).toMatchObject({ status: 'PENDING', ringing: null });
    expect(pend.tries.map((t: { response: string }) => t.response)).toEqual(['REFUSED', 'EXPIRED', 'EXPIRED']);
  });

  it('pendência reenviada com acréscimo; aceite é de um só e trava a troca (só o suporte troca)', async () => {
    const r = await owner().post(`/entregas/chamadas/${ids.call}/reenviar`).send({ bonusCents: 300 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'OPEN', round: 2, bonusCents: 300, ringing: { courierName: 'Moto perto' } });
    const offer = (await courier('perto').view()).body.callOffer;
    expect(offer).toMatchObject({ feeCents: 1000, bonusCents: 300 });
    // Outro motoboy não aceita a oferta de outro.
    expect((await courier('medio').accept(offer.offerId)).status).toBe(404);
    const [x, y] = await Promise.all([courier('perto').accept(offer.offerId), courier('perto').accept(offer.offerId)]);
    expect([x.status, y.status].sort()).toEqual([200, 200]);
    const c = await call(ids.call);
    expect(c).toMatchObject({ status: 'ACCEPTED', courierName: 'Moto perto' });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: ids.a }, include: { batch: true } });
    expect(order.courierBonusCents).toBe(300);
    expect(order.batch).toMatchObject({ courierId: ids.perto, callId: ids.call });
    expect(await prisma.deliveryBatch.count({ where: { callId: ids.call } })).toBe(1);
    // Depois do aceite a loja não troca nem tira; o suporte da Restora360 pode.
    expect((await owner().post(`/entregas/orders/${ids.a}/reassign`).send({ courierId: ids.medio })).status).toBe(403);
    expect((await owner().post(`/entregas/orders/${ids.a}/remove-from-batch`)).status).toBe(403);
    expect((await support().post(`/entregas/orders/${ids.a}/reassign`).send({ courierId: ids.perto })).status).toBe(200);
    // Cancelar chamada já aceita não pode.
    expect((await owner().post(`/entregas/chamadas/${ids.call}/cancelar`)).status).toBe(409);
  });

  it('entrega da chamada: o acréscimo entra no custo do motoboy (6.1)', async () => {
    await http().post(`/public/courier/${tok.perto}/pickup`).send({ orderIds: [ids.a] }).expect(200);
    await http().post(`/public/courier/${tok.perto}/orders/${ids.a}/deliver`).send({ code: '0001', receiverName: 'Ana Cliente' }).expect(200);
    const ev = await prisma.domainEvent.findFirstOrThrow({ where: { tenantId, type: 'entrega.concluida' } });
    expect(ev.payload).toMatchObject({ courierFeeCents: 1000 });
    // O "a receber hoje" do app mostra o mesmo valor do financeiro, com o acréscimo.
    expect((await http().get(`/public/courier/${tok.perto}/history`)).body.today).toMatchObject({ delivered: 1, feeCents: 1000 });
  });

  it('finalizada pelo painel: o acréscimo também vai para o motoboy; mudar o cadastro não muda o que já foi feito', async () => {
    const o = await readyOrder('(65) 98888-0021');
    const c = (await owner().post('/entregas/chamadas').send({ orderIds: [o], bonusCents: 250 }).expect(201)).body;
    const offer = (await courier('perto').view()).body.callOffer;
    expect(offer).toMatchObject({ callId: c.id, feeCents: 950 });
    await courier('perto').accept(offer.offerId).expect(200);
    await owner().patch(`/cardapio/orders/${o}/status`).send({ status: 'OUT_FOR_DELIVERY' }).expect(200);
    await owner().patch(`/cardapio/orders/${o}/status`).send({ status: 'COMPLETED' }).expect(200);
    const evs = await prisma.domainEvent.findMany({ where: { tenantId, type: 'entrega.concluida', payload: { path: ['orderId'], equals: o } } });
    expect(evs.map((e: { payload: unknown }) => e.payload)).toEqual([expect.objectContaining({ courierId: ids.perto, courierFeeCents: 950, manual: true })]);
    await owner().patch(`/entregas/couriers/${ids.perto}`).send({ feeCents: 5000 }).expect(200);
    expect((await http().get(`/public/courier/${tok.perto}/history`)).body.today).toMatchObject({ delivered: 2, feeCents: 1950 });
    await owner().patch(`/entregas/couriers/${ids.perto}`).send({ feeCents: 700 }).expect(200);
  });

  it('voltou com ocorrência e saiu de novo à mão: o acréscimo da corrida anterior não vai para o outro motoboy', async () => {
    const o = await readyOrder('(65) 98888-0022');
    await owner().post('/entregas/chamadas').send({ orderIds: [o], bonusCents: 300 }).expect(201);
    const offer = (await courier('perto').view()).body.callOffer;
    await courier('perto').accept(offer.offerId).expect(200);
    await http().post(`/public/courier/${tok.perto}/pickup`).send({ orderIds: [o] }).expect(200);
    await http().post(`/public/courier/${tok.perto}/orders/${o}/fail`).send({ reason: 'CUSTOMER_ABSENT' }).expect(200);
    await owner().post('/entregas/batches').send({ courierId: ids.medio, orderIds: [o] }).expect(201);
    await owner().patch(`/cardapio/orders/${o}/status`).send({ status: 'OUT_FOR_DELIVERY' }).expect(200);
    await owner().patch(`/cardapio/orders/${o}/status`).send({ status: 'COMPLETED' }).expect(200);
    const { feeCents } = await prisma.courier.findUniqueOrThrow({ where: { id: ids.medio } });
    const ev = await prisma.domainEvent.findFirstOrThrow({ where: { tenantId, type: 'entrega.concluida', payload: { path: ['orderId'], equals: o } } });
    expect(ev.payload).toMatchObject({ courierId: ids.medio, courierFeeCents: feeCents });
  });

  it('"hoje" no app é o dia da loja (Mato Grosso), não o do servidor', async () => {
    await prisma.store.update({ where: { tenantId }, data: { city: 'Cuiabá - MT' } });
    const { localAt, localDay } = await import('@delivery360/shared');
    const midnight = localAt(localDay(new Date(), 'America/Cuiaba'), 0, 'America/Cuiaba').getTime();
    const evs = await prisma.domainEvent.findMany({ where: { tenantId, type: 'entrega.concluida', payload: { path: ['courierId'], equals: ids.perto } }, orderBy: { createdAt: 'asc' } });
    // Uma entrega ontem às 23:59 e outra hoje às 00:01, no horário da loja.
    await prisma.domainEvent.update({ where: { id: evs[0].id }, data: { createdAt: new Date(midnight - 60_000) } });
    await prisma.domainEvent.update({ where: { id: evs[1].id }, data: { createdAt: new Date(midnight + 1_000) } });
    expect((await http().get(`/public/courier/${tok.perto}/history`)).body.today).toMatchObject({ delivered: 1, feeCents: 950 });
  });

  it('desligar "disponível" com a oferta tocando conta como recusa', async () => {
    const b = await readyOrder('(65) 98888-0002');
    const c = (await owner().post('/entregas/chamadas').send({ orderIds: [b] })).body;
    expect(c.ringing.courierName).toBe('Moto perto');
    await courier('perto').available(false).expect(200);
    expect((await call(c.id)).ringing).toMatchObject({ courierName: 'Moto medio' });
    await owner().post(`/entregas/chamadas/${c.id}/cancelar`).expect(200);
    expect(await prisma.deliveryCallOffer.count({ where: { callId: c.id, response: null } })).toBe(0);
    await courier('perto').available(true).expect(200);
  });

  it('pedido atribuído à mão, cancelado ou tirado da chamada: para de tocar para o motoboy', async () => {
    // Atribuído na mão para outro motoboy com a chamada tocando.
    const c1 = await readyOrder('(65) 98888-0011');
    const call1 = (await owner().post('/entregas/chamadas').send({ orderIds: [c1] }).expect(201)).body;
    const offer1 = (await courier('perto').view()).body.callOffer;
    expect(offer1).toMatchObject({ callId: call1.id });
    await owner().post('/entregas/batches').send({ courierId: ids.fora, orderIds: [c1] }).expect(201);
    expect((await courier('perto').view()).body.callOffer).toBeNull();
    expect((await courier('perto').accept(offer1.offerId)).status).toBe(409);
    expect(await prisma.deliveryCall.findUniqueOrThrow({ where: { id: call1.id } })).toMatchObject({ status: 'CANCELLED', orderIds: [c1] });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: c1 }, include: { batch: true } })).batch!.courierId).toBe(ids.fora);

    // Cancelado pela loja.
    const c2 = await readyOrder('(65) 98888-0012');
    const call2 = (await owner().post('/entregas/chamadas').send({ orderIds: [c2] }).expect(201)).body;
    await owner().patch(`/cardapio/orders/${c2}/status`).send({ status: 'CANCELLED' }).expect(200);
    expect((await courier('perto').view()).body.callOffer).toBeNull();
    expect((await prisma.deliveryCall.findUniqueOrThrow({ where: { id: call2.id } })).status).toBe('CANCELLED');

    // Chamada com dois pedidos: sai só o que a loja já resolveu; o outro continua sendo oferecido e pode ser aceito.
    const c3 = await readyOrder('(65) 98888-0013');
    const c4 = await readyOrder('(65) 98888-0014');
    const call3 = (await owner().post('/entregas/chamadas').send({ orderIds: [c3, c4] }).expect(201)).body;
    await owner().patch(`/cardapio/orders/${c3}/status`).send({ status: 'CANCELLED' }).expect(200);
    // Sobra de acréscimo de uma chamada antiga: não pode valer nesta, que não ofereceu nada.
    await prisma.order.update({ where: { id: c4 }, data: { courierBonusCents: 400 } });
    const offer3 = (await courier('perto').view()).body.callOffer;
    expect(offer3).toMatchObject({ callId: call3.id, feeCents: 700 });
    expect(offer3.orders).toHaveLength(1);
    await courier('perto').accept(offer3.offerId).expect(200);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: c4 }, include: { batch: true } })).toMatchObject({ courierBonusCents: 0, batch: { courierId: ids.perto, callId: call3.id } });

    // Pendência de pedido que a loja já resolveu também some, e o pedido pode ser chamado de novo depois.
    const c5 = await readyOrder('(65) 98888-0015');
    const call5 = (await owner().post('/entregas/chamadas').send({ orderIds: [c5] }).expect(201)).body;
    await age(call5.id, 11);
    expect((await call(call5.id)).status).toBe('PENDING');
    await owner().post('/entregas/batches').send({ courierId: ids.fora, orderIds: [c5] }).expect(201);
    expect(await call(call5.id)).toBeUndefined();
    expect((await owner().post(`/entregas/chamadas/${call5.id}/reenviar`).send({ bonusCents: 100 })).status).toBe(409);
    await owner().post(`/entregas/orders/${c5}/remove-from-batch`).expect(200);
    await owner().post('/entregas/chamadas').send({ orderIds: [c5] }).expect(201);
    await owner().patch(`/cardapio/orders/${c5}/status`).send({ status: 'CANCELLED' }).expect(200);

    // Deixa "perto" livre para os próximos testes.
    await http().post(`/public/courier/${tok.perto}/pickup`).send({ orderIds: [c4] }).expect(200);
    await http().post(`/public/courier/${tok.perto}/orders/${c4}/deliver`).send({ code: '0014', receiverName: 'Dora' }).expect(200);
  });

  it('ordem pelo GPS: fora da ordem só com motivo, que fica registrado', async () => {
    const perto = await readyOrder('(65) 98888-0003');
    const longe = await readyOrder('(65) 98888-0004');
    await prisma.order.update({ where: { id: perto }, data: { destinationLat: -15.595, destinationLng: -56.1 } });
    await prisma.order.update({ where: { id: longe }, data: { destinationLat: -15.55, destinationLng: -56.1 } });
    await owner().post('/entregas/batches').send({ courierId: ids.medio, orderIds: [longe, perto] }).expect(201);
    await http().post(`/public/courier/${tok.medio}/pickup`).send({ orderIds: [longe, perto] }).expect(200);
    expect((await courier('medio').view()).body.nextOrderId).toBe(perto);

    const blocked = await http().post(`/public/courier/${tok.medio}/orders/${longe}/deliver`).send({ code: '0004', receiverName: 'Beto' });
    expect(blocked.status).toBe(409);
    expect(blocked.body).toMatchObject({ code: 'OUT_OF_ORDER', expectedOrderId: perto });
    expect((await http().post(`/public/courier/${tok.medio}/orders/${longe}/deliver`).send({ code: '0004', receiverName: 'Beto', outOfOrderReason: 'XYZ' })).status).toBe(400);
    await http()
      .post(`/public/courier/${tok.medio}/orders/${longe}/deliver`)
      .send({ code: '0004', receiverName: 'Beto', outOfOrderReason: 'CLIENTE_PEDIU', outOfOrderNote: 'Ligou com pressa' })
      .expect(200);
    const att = await prisma.deliveryAttempt.findFirstOrThrow({ where: { orderId: longe } });
    expect(att).toMatchObject({ outOfOrderReason: 'CLIENTE_PEDIU', outOfOrderNote: 'Ligou com pressa', expectedOrderId: perto });
    // Sobrou um: sem sugestão e sem motivo.
    expect((await courier('medio').view()).body.nextOrderId).toBeNull();
    await http().post(`/public/courier/${tok.medio}/orders/${perto}/deliver`).send({ code: '0003', receiverName: 'Caio' }).expect(200);
    expect((await prisma.deliveryAttempt.findFirstOrThrow({ where: { orderId: perto } })).outOfOrderReason).toBeNull();
  });
});
