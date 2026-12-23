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

describe('Carteira de clientes e score (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let ownerToken: string;
  let waiterToken: string;
  let tenantId: string;
  const ids: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    patch: (url: string) => http().patch(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    delete: (url: string) => http().delete(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
  });
  const owner = () => as(ownerToken);
  const waiter = () => as(waiterToken);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Pastelaria da Carteira' })).body.id;
    for (const m of ['cardapio', 'pdv', 'gestao']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    for (const [name, email, role] of [
      ['Dona Rosa', 'dono@carteira.test', 'OWNER'],
      ['Caio Lima', 'caixa@carteira.test', 'STAFF'],
    ]) {
      await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name, email, password: 'senha-forte-1', role });
    }
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@carteira.test', password: 'senha-forte-1' })).body.accessToken;
    waiterToken = (await http().post('/auth/login').send({ email: 'caixa@carteira.test', password: 'senha-forte-1' })).body.accessToken;
    await owner().get('/cardapio/store');
    // Pedido da loja só entra com a loja aberta.
    await prisma.store.update({ where: { tenantId }, data: { isOpen: true } });
    ids.cat = (await owner().post('/cardapio/categories').send({ name: 'Pastéis' })).body.id;
    ids.pastel = (await owner().post('/cardapio/products').send({ categoryId: ids.cat, name: 'Pastel de carne', priceCents: 1000 })).body.id;
    await waiter().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 0 }).expect(201);
  });

  afterAll(async () => {
    await app.close();
  });

  let n = 0;
  const pickup = async (name: string, phone: string) => {
    const r = await waiter().post('/cardapio/pdv/telefone/pedidos').send({ type: 'PICKUP', requestKey: `carteira-${++n}-xyz`, customer: { name, phone }, items: [{ productId: ids.pastel, quantity: 2 }], paymentMethod: 'CASH_ON_DELIVERY' });
    expect(r.status).toBe(201);
    return r.body.orderId as string;
  };

  it('cancelar pedido guarda quem causou (cliente ou loja)', async () => {
    for (let i = 0; i < 3; i++) {
      const id = await pickup('Ana Souza', '65991110000');
      await prisma.order.update({ where: { id }, data: { status: 'COMPLETED' } });
    }
    ids.c1 = await pickup('Ana Souza', '65991110000');
    const r1 = await owner().patch(`/cardapio/orders/${ids.c1}/status`).send({ status: 'CANCELLED', note: 'Cliente desistiu', cancelCause: 'CUSTOMER' });
    expect(r1.status).toBe(200);
    ids.c2 = await pickup('Ana Souza', '65991110000');
    await owner().patch(`/cardapio/orders/${ids.c2}/status`).send({ status: 'CANCELLED', note: 'Acabou o recheio', cancelCause: 'STORE' }).expect(200);
    expect((await owner().patch(`/cardapio/orders/${ids.c2}/status`).send({ status: 'CANCELLED', cancelCause: 'OUTRO' })).status).toBe(400);
    const orders = await prisma.order.findMany({ where: { id: { in: [ids.c1, ids.c2] } }, select: { id: true, cancelCause: true } });
    expect(Object.fromEntries(orders.map((o: { id: string; cancelCause: string }) => [o.id, o.cancelCause]))).toEqual({ [ids.c1]: 'CUSTOMER', [ids.c2]: 'STORE' });
  });

  it('carteira: só dono/gerente; score com fatores; cancelamento da loja não tira ponto; fiado vencido tira', async () => {
    expect((await waiter().get('/cardapio/carteira')).status).toBe(403);
    // Bruno: um fiado já vencido.
    const sale = await waiter().post('/cardapio/pdv/vendas').send({ items: [{ productId: ids.pastel, quantity: 1 }], payments: [{ key: 'FIADO', amountCents: 1000 }], kitchen: false, receipt: 'NAO_FISCAL', fiado: { phone: '65992220000', name: 'Bruno' } });
    expect(sale.status).toBe(201);
    await prisma.fiadoCharge.updateMany({ where: { orderId: sale.body.orderId }, data: { dueDate: new Date('2026-01-10T00:00:00Z') } });

    const list = await owner().get('/cardapio/carteira');
    expect(list.status).toBe(200);
    const ana = list.body.find((r: { name: string }) => r.name === 'Ana Souza');
    const bruno = list.body.find((r: { name: string }) => r.name === 'Bruno');
    expect(list.body.some((r: { phone: string }) => r.phone === 'balcao')).toBe(false);
    expect(ana).toMatchObject({ completedOrders: 3, spentCents: 6000, avgTicketCents: 2000, customerCancels: 1, storeCancels: 1, score: 50 + 9 - 10, band: 'ATENCAO' });
    expect(bruno).toMatchObject({ completedOrders: 1, fiadoOpenCents: 1000, fiadoOverdueCents: 1000, score: 50 + 3 - 15, band: 'ATENCAO' });

    const detail = await owner().get(`/cardapio/carteira/${ana.id}`);
    expect(detail.body.factors).toContainEqual({ label: '1 cancelamento(s) do cliente', points: -10 });
    expect(detail.body.factors).toContainEqual({ label: '1 cancelamento(s) da loja (não conta)', points: 0 });
    expect(detail.body.orders.find((o: { id: string }) => o.id === ids.c2)).toMatchObject({ cancelCause: 'STORE', cancelNote: 'Acabou o recheio', origin: 'Telefone' });

    expect((await owner().get('/cardapio/carteira?faixa=ATENCAO')).body.map((r: { name: string }) => r.name)).toEqual(['Ana Souza', 'Bruno']);
    expect((await owner().get('/cardapio/carteira?faixa=RISCO')).body).toEqual([]);
    expect((await owner().get('/cardapio/carteira?busca=9222')).body.map((r: { name: string }) => r.name)).toEqual(['Bruno']);
  });

  it('pesos da loja mudam o score', async () => {
    expect((await owner().put('/cardapio/carteira/pesos').send({ customerCancel: 200 })).status).toBe(400);
    const saved = await owner().put('/cardapio/carteira/pesos').send({ customerCancel: 0, perOrder: 10 });
    expect(saved.body).toMatchObject({ customerCancel: 0, perOrder: 10, base: 50 });
    const ana = (await owner().get('/cardapio/carteira?busca=Ana')).body[0];
    expect(ana.score).toBe(80);
    expect(ana.band).toBe('OTIMO');
  });

  it('histórico com itens, o que mais pede, sumidos e resumão', async () => {
    const ana = (await owner().get('/cardapio/carteira?busca=Ana')).body[0];
    expect(ana.favoriteItem).toBe('Pastel de carne');
    const d = (await owner().get(`/cardapio/carteira/${ana.id}`)).body;
    expect(d.ordersTotal).toBe(5);
    expect(d.orders[0].items).toEqual([{ name: 'Pastel de carne', quantity: 2 }]);
    expect(d.topItems[0]).toMatchObject({ name: 'Pastel de carne', quantity: 6, orders: 3 });
    expect(d.rebuy.text).toContain('Pastel de carne');
    // Sem autorização de ofertas: não monta a mensagem.
    expect(d.marketingConsent).toBe(false);
    expect(d.rebuyMessage).toBeNull();

    // Ana some há 40 dias e autoriza ofertas.
    await prisma.order.updateMany({ where: { tenantId, customerId: ana.id }, data: { createdAt: new Date(Date.now() - 40 * 86_400_000) } });
    await prisma.customer.update({ where: { id: ana.id }, data: { marketingConsent: 'GRANTED' } });
    expect((await owner().get('/cardapio/carteira?sumidos=30')).body.map((r: { name: string }) => r.name)).toEqual(['Ana Souza']);
    expect((await owner().get('/cardapio/carteira?sumidos=60')).body).toEqual([]);
    expect((await owner().get(`/cardapio/carteira?produto=${ids.pastel}`)).body.map((r: { name: string }) => r.name).sort()).toEqual(['Ana Souza', 'Bruno']);
    expect((await owner().get(`/cardapio/carteira/${ana.id}`)).body.rebuyMessage).toContain('Pastel de carne');

    const s = await owner().get('/cardapio/carteira/resumo?dias=30');
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ lapsedDays: 30, customers: 2, active: 1, lapsed: 1, lapsedWithConsent: 1 });
    expect(s.body.topItems[0]).toMatchObject({ productId: ids.pastel, name: 'Pastel de carne' });
    expect(s.body.hours).toHaveLength(24);
    expect(s.body.peakHour).not.toBeNull();
    expect((await waiter().get('/cardapio/carteira/resumo')).status).toBe(403);
  });

  it('Balcão, Salão e Totem não são clientes: ficam fora da lista e do resumão', async () => {
    const before = (await owner().get('/cardapio/carteira')).body as { id: string }[];
    const summary = (await owner().get('/cardapio/carteira/resumo?dias=30')).body;
    for (const [i, phone] of ['balcao', 'salao', 'totem'].entries()) {
      const c = await prisma.customer.upsert({ where: { tenantId_phone: { tenantId, phone } }, update: {}, create: { tenantId, phone, name: phone } });
      await prisma.order.create({
        data: {
          tenantId, customerId: c.id, number: 9000 + i, trackingCode: `interno-${phone}`, type: 'COUNTER', status: 'COMPLETED', customerName: phone, customerPhone: phone,
          subtotalCents: 1000, deliveryFeeCents: 0, totalCents: 1000, paymentMethod: 'CASH_ON_DELIVERY', createdAt: new Date(Date.now() - 100 * 86_400_000),
        },
      });
    }
    expect(((await owner().get('/cardapio/carteira')).body as { id: string }[]).map((c) => c.id)).toEqual(before.map((c) => c.id));
    expect((await owner().get('/cardapio/carteira/resumo?dias=30')).body).toEqual(summary);
  });
});
