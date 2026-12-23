import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';
process.env.PAYMENTS_FAKE_ENABLED = 'true';
process.env.PUBLIC_WEB_URL = 'https://app.teste.local';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaService } = require('../src/prisma/prisma.service');

describe('Chat da entrega entre motoboy e cliente (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let ownerToken: string;
  let tenantId: string;
  const ids: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const owner = () => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    patch: (url: string) => http().patch(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
  });
  const courierChat = (token = ids.courierToken) => `/public/courier/${token}/orders/${ids.order}/chat`;
  const customerChat = () => `/public/orders/${ids.code}/chat`;
  const myOrder = async (token = ids.courierToken) =>
    ((await http().get(`/public/courier/${token}`)).body.batches as { orders: { id: string; chat: { open: boolean; unread: number; near: boolean } }[] }[])
      .flatMap((b) => b.orders)
      .find((o) => o.id === ids.order);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Pizzaria do Chat' })).body.id;
    for (const m of ['cardapio', 'pdv', 'entregas']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Dona Rita', email: 'dono@chat.test', password: 'senha-forte-1', role: 'OWNER' });
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@chat.test', password: 'senha-forte-1' })).body.accessToken;

    await owner().get('/cardapio/store');
    // Pedido da loja só entra com a loja aberta.
    await prisma.store.update({ where: { tenantId }, data: { isOpen: true } });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Pizzas' })).body.id;
    const product = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'Calabresa', priceCents: 4500 })).body.id;
    const zone = (await owner().post('/cardapio/zones').send({ name: 'Centro', feeCents: 500 })).body.id;
    const c1 = await owner().post('/entregas/couriers').send({ name: 'Jorge Moto', phone: '(65) 91111-2222', feeCents: 600 });
    const c2 = await owner().post('/entregas/couriers').send({ name: 'Outro Motoboy', phone: '(65) 93333-4444', feeCents: 600 });
    ids.courier = c1.body.id;
    ids.courierToken = c1.body.accessToken;
    ids.otherToken = c2.body.accessToken;
    await owner().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 5000 }).expect(201);

    const res = await owner().post('/cardapio/pdv/telefone/pedidos').send({
      type: 'DELIVERY',
      customer: { name: 'Marina Campos', phone: '(65) 99876-5432' },
      address: { zoneId: zone, street: 'Rua das Flores', number: '124', postalCode: '78110-000', city: 'Várzea Grande/MT' },
      items: [{ productId: product, quantity: 1 }],
      paymentMethod: 'CASH_ON_DELIVERY',
      requestKey: 'chat-0001',
    });
    expect(res.status).toBe(201);
    ids.order = res.body.orderId;
    const order = await prisma.order.update({ where: { id: ids.order }, data: { destinationLat: -15.6467, destinationLng: -56.1324 }, select: { trackingCode: true } });
    ids.code = order.trackingCode;
    await owner().patch(`/cardapio/orders/${ids.order}/status`).send({ status: 'IN_PREPARATION' }).expect(200);
    await owner().patch(`/cardapio/orders/${ids.order}/status`).send({ status: 'READY' }).expect(200);
    await owner().post('/entregas/batches').send({ courierId: ids.courier, orderIds: [ids.order] }).expect(201);
  });

  afterAll(async () => {
    await app.close();
  });

  it('antes da retirada o chat está fechado', async () => {
    expect((await myOrder())?.chat).toEqual({ open: false, unread: 0, near: false });
    const r = await http().post(courierChat()).send({ text: 'Oi' });
    expect(r.status).toBe(409);
    expect((await http().post(customerChat()).send({ text: 'Oi' })).status).toBe(409);
  });

  it('a caminho: o motoboy chega, avisa e o cliente responde pela página do pedido', async () => {
    await http().post(`/public/courier/${ids.courierToken}/pickup`).send({ orderIds: [ids.order] }).expect(200);
    // GPS a ~50 m do endereço: o app destaca "Cheguei".
    await http().post(`/public/courier/${ids.courierToken}/location`).send({ lat: -15.6471, lng: -56.1324, accuracy: 10 }).expect(200);
    expect((await myOrder())?.chat).toEqual({ open: true, unread: 0, near: true });

    const sent = await http().post(courierChat()).send({ text: '  Cheguei!   Estou na frente do endereço.  ' });
    expect(sent.status).toBe(200);
    expect(sent.body.messages).toEqual([expect.objectContaining({ sender: 'COURIER', senderName: 'Jorge', body: 'Cheguei! Estou na frente do endereço.', mine: true })]);

    // Cliente vê a mensagem, o nome do motoboy e que ele está na porta.
    const seen = await http().get(customerChat());
    expect(seen.status).toBe(200);
    expect(seen.body).toMatchObject({ open: true, courierName: 'Jorge', courierNear: true });
    expect(seen.body.messages[0]).toMatchObject({ body: 'Cheguei! Estou na frente do endereço.', mine: false });
    // Abriu a página: a mensagem do motoboy fica como vista.
    expect(seen.body.messages[0].readAt).not.toBeNull();

    const reply = await http().post(customerChat()).send({ text: 'Já estou descendo!' });
    expect(reply.status).toBe(200);
    expect(reply.body.messages.map((m: { body: string; mine: boolean }) => [m.body, m.mine])).toEqual([
      ['Cheguei! Estou na frente do endereço.', false],
      ['Já estou descendo!', true],
    ]);

    // O app do motoboy mostra 1 mensagem nova; ao abrir, fica lida.
    expect((await myOrder())?.chat.unread).toBe(1);
    const open = await http().get(courierChat());
    expect(open.body.messages.at(-1)).toMatchObject({ sender: 'CUSTOMER', senderName: 'Marina', mine: false });
    expect((await myOrder())?.chat.unread).toBe(0);
    // O WhatsApp da loja não está conectado no teste: a mensagem sai no chat mesmo assim.
    const stored = await prisma.deliveryChatMessage.findFirst({ where: { orderId: ids.order, sender: 'COURIER' } });
    expect(stored?.whatsapp).toBe('NO_WHATSAPP');
  });

  it('mensagem vazia, outro motoboy e código errado não passam', async () => {
    expect((await http().post(courierChat()).send({ text: '   ' })).status).toBe(400);
    expect((await http().get(courierChat(ids.otherToken))).status).toBe(404);
    expect((await http().post(courierChat(ids.otherToken)).send({ text: 'Oi' })).status).toBe(404);
    expect((await http().get('/public/orders/codigo-que-nao-existe/chat')).status).toBe(404);
  });

  it('a loja lê a conversa no pedido; depois de entregue o chat fecha', async () => {
    const store = await owner().get(`/entregas/orders/${ids.order}/chat`);
    expect(store.status).toBe(200);
    expect(store.body.messages.map((m: { sender: string }) => m.sender)).toEqual(['COURIER', 'CUSTOMER']);

    await http()
      .post(`/public/courier/${ids.courierToken}/orders/${ids.order}/deliver`)
      .send({ code: (await prisma.order.findUniqueOrThrow({ where: { id: ids.order } })).deliveryCode, receiverName: 'Marina' })
      .expect(200);
    expect((await http().post(customerChat()).send({ text: 'Obrigada!' })).status).toBe(409);
    const after = await http().get(customerChat());
    expect(after.body.open).toBe(false);
    expect(after.body.messages).toHaveLength(2);
  });
});
