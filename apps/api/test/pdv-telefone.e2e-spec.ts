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

describe('PDV: pedido por telefone com retirada e entrega (e2e)', () => {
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
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Lanchonete do Telefone' })).body.id;
    for (const m of ['cardapio', 'pdv', 'entregas', 'gestao']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    for (const [name, email, role] of [
      ['Dona Lúcia', 'dono@fone.test', 'OWNER'],
      ['Atendente Paulo Souza', 'atende@fone.test', 'STAFF'],
    ]) {
      await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name, email, password: 'senha-forte-1', role });
    }
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@fone.test', password: 'senha-forte-1' })).body.accessToken;
    staffToken = (await http().post('/auth/login').send({ email: 'atende@fone.test', password: 'senha-forte-1' })).body.accessToken;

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

  it('prévia: entrega soma a taxa do bairro; trocar para retirada tira o endereço e a taxa', async () => {
    const del = await staff().post('/cardapio/pdv/telefone/previa').send({ type: 'DELIVERY', items: items(), address: { zoneId: ids.zone } });
    expect(del.status).toBe(201);
    expect(del.body).toMatchObject({ subtotalCents: 5000, deliveryFeeCents: 700, totalCents: 5700, zonePending: false });
    const noZone = await staff().post('/cardapio/pdv/telefone/previa').send({ type: 'DELIVERY', items: items() });
    expect(noZone.body).toMatchObject({ zonePending: true, deliveryFeeCents: 0 });
    const pick = await staff().post('/cardapio/pdv/telefone/previa').send({ type: 'PICKUP', items: items(), address: { zoneId: ids.zone } });
    expect(pick.body).toMatchObject({ deliveryFeeCents: 0, totalCents: 5000 });
  });

  it('entrega com endereço incompleto não confirma; CPF inválido também não', async () => {
    const res = await staff().post('/cardapio/pdv/telefone/pedidos').send(delivery({ address: { zoneId: ids.zone, street: 'Rua das Flores', number: ' ' } }));
    expect(res.status).toBe(400);
    expect(String(res.body.message)).toMatch(/número/);
    const noZone = await staff().post('/cardapio/pdv/telefone/pedidos').send(delivery({ address: { street: 'Rua A', number: '1' } }));
    expect(noZone.status).toBe(400);
    expect(noZone.body.message).toMatch(/bairro/);
    const cpf = await staff().post('/cardapio/pdv/telefone/pedidos').send(delivery({ customer: { name: 'Maria', phone: '65998765432', document: '111.111.111-11' } }));
    expect(cpf.status).toBe(400);
    expect(await prisma.order.count({ where: { tenantId } })).toBe(0);
  });

  it('retirada paga no balcão: entra como RETIRADA, origem Telefone, não vai para o despacho; caixa recebe com troco', async () => {
    const res = await staff().post('/cardapio/pdv/telefone/pedidos').send({
      type: 'PICKUP',
      requestKey: 'retirada-0001',
      customer: { name: 'João', phone: '(65) 99111-0000' },
      items: items(),
      paymentMethod: 'CASH_ON_DELIVERY',
    });
    expect(res.status).toBe(201);
    ids.pickup = res.body.orderId;
    expect(res.body).toMatchObject({ type: 'PICKUP', status: 'PAID', totalCents: 5000, address: null });
    // Duplo clique: a mesma chave devolve o mesmo pedido.
    const again = await staff().post('/cardapio/pdv/telefone/pedidos').send({ type: 'PICKUP', requestKey: 'retirada-0001', customer: { name: 'João', phone: '(65) 99111-0000' }, items: items(), paymentMethod: 'CASH_ON_DELIVERY' });
    expect(again.body.orderId).toBe(ids.pickup);
    expect(await prisma.order.count({ where: { tenantId } })).toBe(1);

    const order = await prisma.order.findUniqueOrThrow({ where: { id: ids.pickup } });
    expect(order).toMatchObject({ viaPhone: true, type: 'PICKUP', channel: 'LOJA', waiterName: 'Atendente Paulo' });
    const board = await staff().get('/cardapio/orders/board');
    expect(board.body.find((o: { id: string }) => o.id === ids.pickup)).toMatchObject({ type: 'PICKUP', viaPhone: true });

    await staff().patch(`/cardapio/orders/${ids.pickup}/status`).send({ status: 'IN_PREPARATION' }).expect(200);
    await staff().patch(`/cardapio/orders/${ids.pickup}/status`).send({ status: 'READY' }).expect(200);
    expect((await staff().get('/entregas/overview')).body.queue).toHaveLength(0);

    const cupom = await staff().get(`/cardapio/pdv/pedidos/${ids.pickup}/cupom`);
    expect(cupom.body).toMatchObject({ origin: 'Telefone', totalCents: 5000 });

    // O cliente retira: entregar não é receber. O "a receber" só baixa quando o caixa registra.
    await staff().patch(`/cardapio/orders/${ids.pickup}/status`).send({ status: 'COMPLETED' }).expect(200);
    await sync();
    expect((await sale(ids.pickup))?.status).toBe('OPEN');

    const before = (await staff().get('/cardapio/pdv/caixa')).body.session.summary.expectedCashCents;
    const rcv = await staff().post(`/cardapio/pdv/telefone/pedidos/${ids.pickup}/receber`).send({ payments: [{ key: 'CASH', amountCents: 5000, receivedCents: 6000 }] });
    expect(rcv.status).toBe(201);
    expect(rcv.body).toMatchObject({ changeCents: 1000 });
    expect(rcv.body.receipt).toMatchObject({ origin: 'Telefone', payments: [{ label: 'Dinheiro', amountCents: 6000 }], changeCents: 1000 });
    // Repetir o clique não recebe duas vezes.
    expect((await staff().post(`/cardapio/pdv/telefone/pedidos/${ids.pickup}/receber`).send({ payments: [{ key: 'CASH', amountCents: 5000 }] })).status).toBe(409);
    const after = (await staff().get('/cardapio/pdv/caixa')).body.session.summary.expectedCashCents;
    expect(after - before).toBe(5000);
    expect(await prisma.counterPayment.count({ where: { orderId: ids.pickup } })).toBe(1);

    await sync();
    const entry = await sale(ids.pickup);
    expect(entry).toMatchObject({ status: 'PAID', amountCents: 5000, paymentMethod: 'CASH_ON_DELIVERY' });
    // Sem venda em dobro: nada lançado como 1.8 Balcão.
    expect(await prisma.financialEntry.count({ where: { tenantId, externalKey: { startsWith: 'pdvpay:' } } })).toBe(0);
    const list = (await staff().get('/cardapio/pdv/telefone/pedidos')).body;
    expect(list.find((o: { id: string }) => o.id === ids.pickup)).toMatchObject({ canReceive: false, payment: { paid: true }, received: 'Dinheiro R$ 50,00' });
  });

  it('entrega com dinheiro na entrega: taxa no total, ENTREGA na produção, aguardando motoboy e cobrança no app do motoboy', async () => {
    const res = await staff().post('/cardapio/pdv/telefone/pedidos').send(delivery({ requestKey: 'entrega-0001' }));
    expect(res.status).toBe(201);
    ids.delivery = res.body.orderId;
    ids.deliveryCode = res.body.trackingCode;
    expect(res.body).toMatchObject({ type: 'DELIVERY', status: 'PAID', deliveryFeeCents: 700, totalCents: 5700, changeForCents: 10000 });
    const o = await prisma.order.findUniqueOrThrow({ where: { id: ids.delivery } });
    expect(o).toMatchObject({
      viaPhone: true, addressStreet: 'Rua das Flores', addressNumber: '120', addressComplement: 'Casa 2', addressReference: 'Portão azul',
      addressPostalCode: '78110000', addressCity: 'Várzea Grande/MT', deliveryZoneName: 'Centro', customerDocument: '52998224725',
    });

    // Produção: pronto não conclui a entrega; vai para a fila do motoboy.
    await staff().patch(`/cardapio/orders/${ids.delivery}/status`).send({ status: 'IN_PREPARATION' }).expect(200);
    await staff().patch(`/cardapio/orders/${ids.delivery}/status`).send({ status: 'READY' }).expect(200);
    expect((await staff().patch(`/cardapio/orders/${ids.delivery}/status`).send({ status: 'COMPLETED' })).status).toBe(409);
    const queue = (await staff().get('/entregas/overview')).body.queue;
    expect(queue.map((q: { id: string }) => q.id)).toEqual([ids.delivery]);
    expect(queue[0]).toMatchObject({ status: 'READY', viaPhone: true });

    await staff().post('/entregas/batches').send({ courierId: ids.courier, orderIds: [ids.delivery] }).expect(201);
    // Atribuído: continua "Aguardando motoboy" e o telefone inteiro só aparece depois da retirada.
    expect((await http().get(`/public/orders/${o.trackingCode}`)).body.status).toBe('READY');
    expect((await http().get(`/public/courier/${ids.courierToken}`)).body.batches[0].orders[0].contactPhone).toBeNull();
    await http().post(`/public/courier/${ids.courierToken}/pickup`).send({ orderIds: [ids.delivery] }).expect(200);
    const view = (await http().get(`/public/courier/${ids.courierToken}`)).body;
    const mine = view.batches[0].orders[0];
    expect(mine).toMatchObject({
      customerName: 'Maria das Dores Silva', contactPhone: '65998765432', addressComplement: 'Casa 2', addressReference: 'Portão azul',
      addressCity: 'Várzea Grande/MT', addressPostalCode: '78110000',
      payment: { paid: false, toCollectCents: 5700, changeCents: 4300, label: 'Cobrar R$ 57,00' },
    });
    // CPF fica no caixa e na nota, não vai para o motoboy.
    expect(JSON.stringify(view)).not.toContain('52998224725');

    // O motoboy vê o telefone: o código é outro, sorteado. Ele aparece para o atendente e para o cliente, nunca para o motoboy.
    const code = o.deliveryCode as string;
    expect(code).toMatch(/^\d{4}$/);
    expect(code).not.toBe('5432');
    expect(res.body.deliveryCode).toBe(code);
    expect((await http().get(`/public/orders/${o.trackingCode}`)).body.deliveryCode).toBe(code);
    const row = (await staff().get('/cardapio/pdv/telefone/pedidos')).body.find((r: { id: string }) => r.id === ids.delivery);
    expect(row.deliveryCode).toBe(code);
    expect(mine).toMatchObject({ orderCode: true, appCode: false });
    expect(mine).not.toHaveProperty('deliveryCode');
    expect(mine).not.toHaveProperty('trackingCode');
    const deliver = (c: string) => http().post(`/public/courier/${ids.courierToken}/orders/${ids.delivery}/deliver`).send({ code: c, receiverName: 'Maria' });
    expect((await deliver('5432')).status).toBe(400);
    await deliver(code).expect(200);
    await sync();
    expect((await sale(ids.delivery))?.status).toBe('OPEN');

    // Prestação de contas do motoboy no caixa.
    const rcv = await staff().post(`/cardapio/pdv/telefone/pedidos/${ids.delivery}/receber`).send({ payments: [{ key: 'CASH', amountCents: 5700 }] });
    expect(rcv.status).toBe(201);
    expect(await prisma.counterPayment.findFirst({ where: { orderId: ids.delivery } })).toMatchObject({ label: 'Motoboy Jorge', amountCents: 5700 });
    const hist = await prisma.orderStatusHistory.findFirst({ where: { orderId: ids.delivery, note: { contains: 'Recebido no caixa' } } });
    expect(hist?.note).toContain('Jorge Moto');
    expect(hist?.note).toContain('Atendente Paulo');
    await sync();
    expect((await sale(ids.delivery))?.status).toBe('PAID');
  });

  it('Pix remoto: pendente não vai para a cozinha; confirmação e webhook repetido não duplicam; motoboy vê Pago', async () => {
    const res = await staff().post('/cardapio/pdv/telefone/pedidos').send(delivery({ requestKey: 'pix-remoto-0001', paymentMethod: 'PIX', changeForCents: undefined }));
    expect(res.status).toBe(201);
    ids.pix = res.body.orderId;
    expect(res.body.status).toBe('AWAITING_PAYMENT');
    expect(res.body.payment).toMatchObject({ status: 'PENDING', pixCopyPaste: expect.any(String) });
    // Mesmo clique de novo: mesma cobrança.
    const again = await staff().post('/cardapio/pdv/telefone/pedidos').send(delivery({ requestKey: 'pix-remoto-0001', paymentMethod: 'PIX', changeForCents: undefined }));
    expect(again.body.orderId).toBe(ids.pix);
    expect(await prisma.payment.count({ where: { orderId: ids.pix } })).toBe(1);
    // Online não se recebe no caixa: é o provedor que confirma.
    expect((await staff().post(`/cardapio/pdv/telefone/pedidos/${ids.pix}/receber`).send({ payments: [{ key: 'PIX', amountCents: 5700 }] })).status).toBe(409);

    const board = (await staff().get('/cardapio/orders/board')).body;
    expect(board.find((o: { id: string }) => o.id === ids.pix)).toBeUndefined();

    const pay = await prisma.payment.findFirstOrThrow({ where: { orderId: ids.pix } });
    const orders = app.get(OrdersService);
    await orders.markPaid(pay.provider, pay.externalId!);
    await orders.markPaid(pay.provider, pay.externalId!);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: ids.pix } })).status).toBe('PAID');
    expect(await prisma.domainEvent.count({ where: { tenantId, type: 'pedido.recebido', payload: { path: ['orderId'], equals: ids.pix } } })).toBe(1);

    await staff().patch(`/cardapio/orders/${ids.pix}/status`).send({ status: 'IN_PREPARATION' }).expect(200);
    await staff().patch(`/cardapio/orders/${ids.pix}/status`).send({ status: 'READY' }).expect(200);
    await staff().post('/entregas/batches').send({ courierId: ids.courier, orderIds: [ids.pix] }).expect(201);
    const view = (await http().get(`/public/courier/${ids.courierToken}`)).body;
    const o = view.batches.flatMap((b: { orders: { id: string }[] }) => b.orders).find((x: { id: string }) => x.id === ids.pix);
    expect(o.payment).toMatchObject({ paid: true, label: 'Pago', toCollectCents: 0 });
  });

  it('troca de forma: Pix não pago vira pagar no local (cobrança cancelada antes); depois de pago não troca', async () => {
    const res = await staff().post('/cardapio/pdv/telefone/pedidos').send({
      type: 'PICKUP', requestKey: 'troca-forma-0001', customer: { name: 'Ana', phone: '(65) 99222-3333' }, items: items(), paymentMethod: 'PIX',
    });
    expect(res.body.status).toBe('AWAITING_PAYMENT');
    const id = res.body.orderId;
    const sw = await staff().post(`/cardapio/pdv/telefone/pedidos/${id}/pagar-no-local`).send({ method: 'CASH_ON_DELIVERY' });
    expect(sw.status).toBe(201);
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, include: { payments: { orderBy: { createdAt: 'asc' } } } });
    expect(order).toMatchObject({ status: 'PAID', paymentMethod: 'CASH_ON_DELIVERY' });
    expect(order.payments.map((p: { status: string; provider: string }) => [p.provider, p.status])).toEqual([['fake', 'FAILED'], ['offline', 'PENDING']]);
    // O webhook do Pix cancelado chegando depois não confirma nada.
    await expect(app.get(OrdersService).markPaid('fake', order.payments[0].externalId!)).rejects.toThrow();
    expect((await staff().post(`/cardapio/pdv/telefone/pedidos/${id}/pagar-no-local`).send({ method: 'CASH_ON_DELIVERY' })).status).toBe(409);
    await staff().post(`/cardapio/pdv/telefone/pedidos/${id}/receber`).send({ payments: [{ key: 'DEBIT', amountCents: 5000 }] }).expect(201);
    await sync();
    expect((await sale(id))?.paymentMethod).toBe('CARD_ON_DELIVERY');
  });

  it('cancelar depois de receber: vira devolução (2.5), sem sumir do caixa por engano', async () => {
    await owner().patch(`/cardapio/orders/${ids.pickup}/status`).send({ status: 'CANCELLED', note: 'teste' });
    // Pedido retirado não cancela pelo painel (fluxo existente).
    const done = await prisma.order.findUniqueOrThrow({ where: { id: ids.pickup } });
    expect(done.status).toBe('COMPLETED');

    const res = await staff().post('/cardapio/pdv/telefone/pedidos').send({
      type: 'PICKUP', requestKey: 'cancelar-0001', customer: { name: 'Bia', phone: '(65) 99444-5555' }, items: items(), paymentMethod: 'CASH_ON_DELIVERY',
    });
    const id = res.body.orderId;
    const before = (await staff().get('/cardapio/pdv/caixa')).body.session.summary;
    await staff().post(`/cardapio/pdv/telefone/pedidos/${id}/receber`).send({ payments: [{ key: 'PIX', amountCents: 5000 }] }).expect(201);
    await owner().patch(`/cardapio/orders/${id}/status`).send({ status: 'CANCELLED', note: 'Cliente desistiu' }).expect(200);
    await sync();
    const refund = await prisma.financialEntry.findUnique({ where: { tenantId_externalKey: { tenantId, externalKey: `order:${id}:refund` } } });
    expect(refund).toMatchObject({ type: 'PAYABLE', amountCents: 5000, status: 'OPEN' });
    // O valor continua no caixa (a devolução está em aberto no contas a pagar): não pode sumir dos dois lados.
    const cash = (await staff().get('/cardapio/pdv/caixa')).body;
    const pix = cash.session.summary.byMethod.find((r: { label: string }) => r.label === 'Pix');
    expect(pix.totalCents).toBeGreaterThanOrEqual(5000);
    expect(cash.session.summary.salesCents - before.salesCents).toBe(5000);
    expect((await staff().post(`/cardapio/pdv/telefone/pedidos/${id}/receber`).send({ payments: [{ key: 'PIX', amountCents: 5000 }] })).status).toBe(409);
  });

  it('cliente cadastrado: o atendente vê o último endereço para confirmar', async () => {
    const r = await staff().get('/cardapio/pdv/telefone/cliente?telefone=65998765432');
    expect(r.body.customer).toMatchObject({ name: 'Maria das Dores Silva', lastAddress: { street: 'Rua das Flores', number: '120', zoneId: ids.zone, reference: 'Portão azul' } });
    expect((await staff().get('/cardapio/pdv/telefone/cliente?telefone=65900000000')).body.customer).toBeNull();
  });
  it('pagar no local sempre disponível no telefone, mesmo com o cardápio online só em Pix', async () => {
    await owner().put('/cardapio/store').send({ paymentMethods: ['PIX'] });
    const opts = (await staff().get('/cardapio/pdv/telefone/opcoes')).body;
    expect(opts.methods).toEqual(expect.arrayContaining(['CASH_ON_DELIVERY', 'CARD_ON_DELIVERY', 'PIX']));
    const res = await staff().post('/cardapio/pdv/telefone/pedidos').send(delivery({ requestKey: 'so-pix-0001' }));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ paymentMethod: 'CASH_ON_DELIVERY', status: 'PAID' });
    await owner().put('/cardapio/store').send({ paymentMethods: ['PIX', 'CASH_ON_DELIVERY', 'CARD_ON_DELIVERY'] });
  });
  it('localização do WhatsApp: acha o ponto no link e a taxa por distância sai dele', async () => {
    const LOJA = { lat: -15.6014, lng: -56.0979 };
    const before = (await owner().get('/cardapio/store')).body;
    await owner().put('/cardapio/store').send({ deliveryFeeMode: 'DISTANCE', storeLat: LOJA.lat, storeLng: LOJA.lng, deliveryDistanceTiers: [{ upToKm: 2, feeCents: 500 }, { upToKm: 6, feeCents: 900 }] }).expect(200);
    try {
      const loc = await staff().post('/cardapio/location').send({ text: 'Olha minha localização https://maps.google.com/maps?q=-15.6314%2C-56.0979&z=17' });
      expect(loc.status).toBe(200);
      expect(loc.body).toMatchObject({ lat: -15.6314, lng: -56.0979, roadMeters: null });
      expect(loc.body.straightMeters).toBeGreaterThan(3000);
      expect((await staff().post('/cardapio/location').send({ text: 'Rua das Flores, 120' })).status).toBe(400);
      const q = await staff().post('/cardapio/pdv/telefone/previa').send({ type: 'DELIVERY', items: items(), address: { lat: loc.body.lat, lng: loc.body.lng } });
      expect(q.status).toBe(201);
      expect(q.body).toMatchObject({ deliveryFeeCents: 900, zonePending: false });
      expect(q.body.distanceMeters).toBe(loc.body.straightMeters);
    } finally {
      await owner().put('/cardapio/store').send({ deliveryFeeMode: before.deliveryFeeMode ?? 'ZONE' }).expect(200);
    }
  });
  it('Home: vendas da semana somam todos os pedidos do dia no servidor (sem cancelado), não só os 100 mais novos', async () => {
    const all = await prisma.order.findMany({ where: { tenantId, status: { notIn: ['CANCELLED', 'AWAITING_PAYMENT'] } }, select: { totalCents: true } });
    const r = await staff().get('/cardapio/orders/semana').expect(200);
    expect(r.body.days).toHaveLength(7);
    const today = r.body.days[6];
    expect(today.count).toBe(all.length);
    expect(today.cents).toBe(all.reduce((s: number, o: { totalCents: number }) => s + o.totalCents, 0));
    expect(all.length).toBeGreaterThan(0);
  });
});
