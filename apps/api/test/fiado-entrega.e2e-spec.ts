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

describe('Fiado no pedido de entrega por telefone (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let ownerToken: string;
  let tenantId: string;
  const ids: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const owner = () => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    patch: (url: string) => http().patch(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
  });
  const sync = () => app.get(GestaoSyncService).processPending(tenantId);
  const entry = (key: string) => prisma.financialEntry.findUnique({ where: { tenantId_externalKey: { tenantId, externalKey: key } }, include: { account: true } });
  const order = (extra: Record<string, unknown>) =>
    owner().post('/cardapio/pdv/telefone/pedidos').send({
      type: 'DELIVERY',
      customer: { name: 'Dona Cida', phone: '(65) 99777-1111' },
      address: { zoneId: ids.zone, street: 'Rua do Fiado', number: '10', postalCode: '78110-000', city: 'Várzea Grande/MT' },
      items: [{ productId: ids.marmita, quantity: 2 }],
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
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Marmitaria Fiado' })).body.id;
    for (const m of ['cardapio', 'pdv', 'entregas', 'gestao']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Dono Fiado', email: 'dono@fiadoentrega.test', password: 'senha-forte-1', role: 'OWNER' });
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@fiadoentrega.test', password: 'senha-forte-1' })).body.accessToken;
    await owner().get('/cardapio/store');
    // Pedido da loja só entra com a loja aberta.
    await prisma.store.update({ where: { tenantId }, data: { isOpen: true } });
    await owner().put('/gestao/settings').send({ salesTaxBps: 0, pixFeeBps: 0, cardOnDeliveryFeeBps: 0, taxDueDay: 20 });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Marmitas' })).body.id;
    ids.marmita = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'Marmita', priceCents: 2000 })).body.id;
    ids.zone = (await owner().post('/cardapio/zones').send({ name: 'Centro', feeCents: 500 })).body.id;
    const c = await owner().post('/entregas/couriers').send({ name: 'Jorge Moto', phone: '(65) 91111-2222', feeCents: 600 });
    ids.courier = c.body.id;
    ids.courierToken = c.body.accessToken;
    await owner().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 5000 }).expect(201);
  });

  afterAll(async () => {
    await app.close();
  });

  it('o site não aceita fiado', async () => {
    const slug = (await owner().get('/cardapio/store')).body.slug;
    const r = await http().post(`/public/stores/${slug}/orders`).send({
      type: 'DELIVERY',
      customer: { name: 'Fulano', phone: '(65) 99888-0000' },
      address: { zoneId: ids.zone, street: 'Rua A', number: '1' },
      items: [{ productId: ids.marmita, quantity: 2 }],
      paymentMethod: 'FIADO',
    });
    expect(r.status).toBe(400);
  });

  it('pedido de entrega fiado: a dívida vai para a conta do cliente e o motoboy não cobra', async () => {
    // A prévia da conta aceita fiado (mesmo total de pagar no local).
    const quote = await owner().post('/cardapio/pdv/telefone/previa').send({ type: 'DELIVERY', items: [{ productId: ids.marmita, quantity: 2 }], address: { zoneId: ids.zone }, paymentMethod: 'FIADO' });
    expect(quote.status).toBe(201);
    expect(quote.body.totalCents).toBe(4500);
    const res = await order({ paymentMethod: 'FIADO', requestKey: 'fiado-ent-001', fiadoDueDate: '2099-01-10' });
    expect(res.status).toBe(201);
    ids.order = res.body.orderId;
    expect(res.body.status).toBe('PAID');
    // Repetir a mesma tela não lança outra dívida.
    expect((await order({ paymentMethod: 'FIADO', requestKey: 'fiado-ent-001' })).body.orderId).toBe(ids.order);

    const charges = await prisma.fiadoCharge.findMany({ where: { orderId: ids.order } });
    expect(charges).toHaveLength(1);
    expect(charges[0]).toMatchObject({ amountCents: 4500, status: 'OPEN' });
    expect(charges[0].dueDate.toISOString().slice(0, 10)).toBe('2099-01-10');
    const list = (await owner().get('/cardapio/pdv/fiado')).body;
    expect(list).toEqual([expect.objectContaining({ name: 'Dona Cida', openCents: 4500 })]);
    ids.customer = list[0].customerId;

    // Fila do telefone: já está lançado (não aparece para receber).
    const phoneList = (await owner().get('/cardapio/pdv/telefone/pedidos')).body as { id: string; canReceive: boolean }[];
    expect(phoneList.find((o) => o.id === ids.order)?.canReceive).toBe(false);

    // Motoboy: "Fiado: não cobrar".
    await owner().patch(`/cardapio/orders/${ids.order}/status`).send({ status: 'IN_PREPARATION' }).expect(200);
    await owner().patch(`/cardapio/orders/${ids.order}/status`).send({ status: 'READY' }).expect(200);
    await owner().post('/entregas/batches').send({ courierId: ids.courier, orderIds: [ids.order] }).expect(201);
    const view = (await http().get(`/public/courier/${ids.courierToken}`)).body;
    const o = view.batches.flatMap((b: { orders: unknown[] }) => b.orders).find((x: { id: string }) => x.id === ids.order);
    expect(o.payment).toMatchObject({ paid: true, toCollectCents: 0, label: 'Fiado: não cobrar (fica na conta do cliente)' });

    // Financeiro: a venda não entra como paga; fica em aberto no nome do cliente, com o vencimento.
    await sync();
    expect((await entry(`order:${ids.order}:sale`))?.status).toBe('CANCELLED');
    const pay = await prisma.counterPayment.findFirstOrThrow({ where: { orderId: ids.order } });
    const fiado = await entry(`pdvpay:${pay.id}:sale`);
    expect(fiado).toMatchObject({ status: 'OPEN', amountCents: 4500, paymentMethod: 'FIADO', counterparty: 'Dona Cida' });
    expect(fiado!.dueDate?.toISOString().slice(0, 10)).toBe('2099-01-10');
  });

  it('cliente paga parte do fiado no balcão: o aberto diminui', async () => {
    await owner().post(`/cardapio/pdv/fiado/${ids.customer}/pagamentos`).send({ amountCents: 2000, key: 'CASH', requestKey: 'fiado-ent-pag1' }).expect(201);
    await sync();
    const pay = await prisma.counterPayment.findFirstOrThrow({ where: { orderId: ids.order } });
    expect((await entry(`pdvpay:${pay.id}:sale`))).toMatchObject({ status: 'OPEN', amountCents: 2500 });
    // Com pagamento no fiado, o pedido não cancela.
    const cancel = await owner().patch(`/cardapio/orders/${ids.order}/status`).send({ status: 'CANCELLED' });
    expect(cancel.status).toBe(409);
  });

  it('fiado na prestação de contas: parte em dinheiro, parte fiado; cancelar tira a dívida', async () => {
    const res = await order({ paymentMethod: 'CASH_ON_DELIVERY', requestKey: 'fiado-ent-002' });
    ids.order2 = res.body.orderId;
    const rcv = await owner().post(`/cardapio/pdv/telefone/pedidos/${ids.order2}/receber`).send({ payments: [{ key: 'CASH', amountCents: 1500 }, { key: 'FIADO', amountCents: 3000 }] });
    expect(rcv.status).toBe(201);
    const charge = await prisma.fiadoCharge.findFirstOrThrow({ where: { orderId: ids.order2 } });
    expect(charge).toMatchObject({ amountCents: 3000, status: 'OPEN' });
    await sync();
    expect(await entry(`order:${ids.order2}:sale`)).toMatchObject({ status: 'PAID', amountCents: 1500, paymentMethod: 'CASH_ON_DELIVERY' });
    expect(await entry(`pdvpay:${charge.counterPaymentId}:sale`)).toMatchObject({ status: 'OPEN', amountCents: 3000 });

    // Cancelado: a dívida some da conta do cliente e o aberto sai; o dinheiro vira devolução (2.5).
    await owner().patch(`/cardapio/orders/${ids.order2}/status`).send({ status: 'CANCELLED' }).expect(200);
    await sync();
    expect((await prisma.fiadoCharge.findUniqueOrThrow({ where: { id: charge.id } })).status).toBe('CANCELLED');
    expect((await entry(`pdvpay:${charge.counterPaymentId}:sale`))?.status).toBe('CANCELLED');
    expect(await entry(`order:${ids.order2}:refund`)).toMatchObject({ status: 'OPEN', amountCents: 1500 });
  });

  it('limite do fiado vale na entrega', async () => {
    await owner().put(`/cardapio/pdv/fiado/${ids.customer}/limite`).send({ creditLimitCents: 5000 }).expect(200);
    // Em aberto: 2.500. Mais 4.500 passa de 5.000.
    const r = await order({ paymentMethod: 'FIADO', requestKey: 'fiado-ent-003' });
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/limite do fiado/);
    expect(await prisma.order.count({ where: { tenantId, requestKey: 'fiado-ent-003' } })).toBe(0);
  });
  it('pedido todo fiado cancelado: o imposto e as deduções saem junto (não ficam em aberto)', async () => {
    await owner().put('/gestao/settings').send({ salesTaxBps: 600 }).expect(200);
    try {
      const res = await owner().post('/cardapio/pdv/telefone/pedidos').send({
        type: 'PICKUP', requestKey: 'fiado-ent-imposto', customer: { name: 'Seu Zé', phone: '(65) 99777-2222' },
        items: [{ productId: ids.marmita, quantity: 2 }], paymentMethod: 'FIADO',
      });
      expect(res.status).toBe(201);
      const id = res.body.orderId;
      await sync();
      expect(await entry(`order:${id}:tax`)).toMatchObject({ status: 'OPEN', amountCents: 240 });
      expect((await entry(`order:${id}:sale`))?.status).toBe('CANCELLED'); // a venda foi para o fiado

      await owner().patch(`/cardapio/orders/${id}/status`).send({ status: 'CANCELLED' }).expect(200);
      await sync();
      expect((await entry(`order:${id}:tax`))?.status).toBe('CANCELLED');
      expect(await entry(`order:${id}:refund`)).toBeNull(); // nada foi pago: não há o que devolver
      const charge = await prisma.fiadoCharge.findFirstOrThrow({ where: { orderId: id } });
      expect(charge.status).toBe('CANCELLED');
      expect((await entry(`pdvpay:${charge.counterPaymentId}:sale`))?.status).toBe('CANCELLED');
    } finally {
      await owner().put('/gestao/settings').send({ salesTaxBps: 0 }).expect(200);
    }
  });

  it('pedido fiado cancelado por engano e reativado: a dívida volta para o cliente e para o financeiro', async () => {
    // Todo fiado.
    const full = await order({ paymentMethod: 'FIADO', requestKey: 'fiado-reativa-1', customer: { name: 'Dona Lia', phone: '(65) 99777-3333' } });
    expect(full.status).toBe(201);
    // Parte em dinheiro, parte fiado.
    const mixed = await order({ paymentMethod: 'CASH_ON_DELIVERY', requestKey: 'fiado-reativa-2', customer: { name: 'Seu Ari', phone: '(65) 99777-4444' } });
    await owner().post(`/cardapio/pdv/telefone/pedidos/${mixed.body.orderId}/receber`).send({ payments: [{ key: 'CASH', amountCents: 1500 }, { key: 'FIADO', amountCents: 3000 }] }).expect(201);
    await sync();

    for (const [id, owed] of [[full.body.orderId, 4500], [mixed.body.orderId, 3000]] as const) {
      await owner().patch(`/cardapio/orders/${id}/status`).send({ status: 'CANCELLED' }).expect(200);
      await sync();
      const charge = await prisma.fiadoCharge.findFirstOrThrow({ where: { orderId: id } });
      expect(charge.status).toBe('CANCELLED');

      await owner().post(`/cardapio/orders/${id}/reactivate`).expect(200);
      await sync();
      expect(await prisma.fiadoCharge.findUniqueOrThrow({ where: { id: charge.id } })).toMatchObject({ status: 'OPEN', amountCents: owed });
      expect(await entry(`pdvpay:${charge.counterPaymentId}:sale`)).toMatchObject({ status: 'OPEN', amountCents: owed });
      const list = (await owner().get('/cardapio/pdv/fiado')).body as { customerId: string; openCents: number }[];
      expect(list.find((c) => c.customerId === charge.customerId)?.openCents).toBe(owed);
    }
    // A venda toda fiada segue só no fiado (não entra em dobro) e a do dinheiro continua paga, sem devolução.
    expect((await entry(`order:${full.body.orderId}:sale`))?.status).toBe('CANCELLED');
    expect(await entry(`order:${mixed.body.orderId}:sale`)).toMatchObject({ status: 'PAID', amountCents: 1500 });
    expect((await entry(`order:${mixed.body.orderId}:refund`))?.status).toBe('CANCELLED');

    // Cancelar de novo tira a dívida outra vez.
    await owner().patch(`/cardapio/orders/${full.body.orderId}/status`).send({ status: 'CANCELLED' }).expect(200);
    await sync();
    const again = await prisma.fiadoCharge.findFirstOrThrow({ where: { orderId: full.body.orderId } });
    expect(again.status).toBe('CANCELLED');
    expect((await entry(`pdvpay:${again.counterPaymentId}:sale`))?.status).toBe('CANCELLED');
  });

  it('caixa fechado: não lança pedido novo; o que já existia pode ir para o fiado, e dinheiro continua pedindo o caixa', async () => {
    const customer = { name: 'Dona Eva', phone: '(65) 99777-5555' };
    const toFiado = await order({ paymentMethod: 'CASH_ON_DELIVERY', requestKey: 'fiado-fechado-1', customer });
    const cash = await order({ paymentMethod: 'CASH_ON_DELIVERY', requestKey: 'fiado-fechado-2', customer });
    expect([toFiado.status, cash.status]).toEqual([201, 201]);
    await owner().post('/cardapio/pdv/caixa/fechar').send({ countedCents: 0 }).expect(201);

    expect((await order({ paymentMethod: 'FIADO', requestKey: 'fiado-fechado-3', customer })).status).toBe(409);

    const rcv = (orderId: string, payments: unknown[]) => owner().post(`/cardapio/pdv/telefone/pedidos/${orderId}/receber`).send({ payments });
    expect((await rcv(toFiado.body.orderId, [{ key: 'FIADO', amountCents: 4500 }])).status).toBe(201);
    const charge = await prisma.fiadoCharge.findFirstOrThrow({ where: { orderId: toFiado.body.orderId } });
    expect(charge).toMatchObject({ status: 'OPEN', amountCents: 4500 });
    await sync();
    expect(await entry(`pdvpay:${charge.counterPaymentId}:sale`)).toMatchObject({ status: 'OPEN', amountCents: 4500 });
    const row = ((await owner().get('/cardapio/pdv/telefone/pedidos')).body as { id: string; canReceive: boolean }[]).find((o) => o.id === toFiado.body.orderId);
    expect(row?.canReceive).toBe(false);

    expect((await rcv(cash.body.orderId, [{ key: 'CASH', amountCents: 4500 }])).status).toBe(409);
    expect((await rcv(cash.body.orderId, [{ key: 'CASH', amountCents: 1500 }, { key: 'FIADO', amountCents: 3000 }])).status).toBe(409);
    expect(await prisma.fiadoCharge.count({ where: { orderId: cash.body.orderId } })).toBe(0);
  });
});
