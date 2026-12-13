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

describe('Salão: pedido pelo QR Code da mesa e chamar o garçom (e2e)', () => {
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
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Cantina do QR' })).body.id;
    for (const m of ['cardapio', 'pdv', 'salao', 'gestao']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    for (const [name, email, role] of [
      ['Dona Rosa', 'dono@qr.test', 'OWNER'],
      ['Caio Brandão Lima', 'garcom@qr.test', 'STAFF'],
      ['Bia Garçom', 'bia@qr.test', 'WAITER'],
    ]) {
      await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name, email, password: 'senha-forte-1', role });
    }
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@qr.test', password: 'senha-forte-1' })).body.accessToken;
    waiterToken = (await http().post('/auth/login').send({ email: 'garcom@qr.test', password: 'senha-forte-1' })).body.accessToken;
    ids.biaToken = (await http().post('/auth/login').send({ email: 'bia@qr.test', password: 'senha-forte-1' })).body.accessToken;

    await owner().get('/cardapio/store');
    ids.cat = (await owner().post('/cardapio/categories').send({ name: 'Pratos' })).body.id;
    ids.prato = (await owner().post('/cardapio/products').send({ categoryId: ids.cat, name: 'Parmegiana', priceCents: 5000 })).body.id;
    ids.ponto = (await owner().post(`/cardapio/products/${ids.prato}/groups`).send({ name: 'Acompanhamento', minSelect: 1, maxSelect: 1 })).body.id;
    ids.arroz = (await owner().post(`/cardapio/groups/${ids.ponto}/options`).send({ name: 'Arroz e fritas', priceCents: 0 })).body.id;
    ids.refri = (await owner().post('/cardapio/products').send({ categoryId: ids.cat, name: 'Refrigerante lata', priceCents: 700 })).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('dono liga o QR Code; garçom não mexe; cada mesa tem seu link', async () => {
    await owner().post('/cardapio/salao/tables/bulk').send({ count: 2 });
    expect((await waiter().put('/cardapio/salao/qr').send({ enabled: true })).status).toBe(403);
    const off = await owner().get('/cardapio/salao/qr');
    expect(off.body.enabled).toBe(false);
    expect(off.body.tables).toHaveLength(2);
    ids.qr1 = off.body.tables[0].token;
    expect(ids.qr1.length).toBeGreaterThanOrEqual(16);

    // Desligado: a mesa abre, mas não pede.
    const info = await http().get(`/public/mesa/${ids.qr1}`);
    expect(info.body).toMatchObject({ tableName: 'Mesa 1', enabled: false, tab: null });
    expect((await http().post(`/public/mesa/${ids.qr1}/orders`).send({ items: [{ productId: ids.refri, quantity: 1 }] })).status).toBe(400);
    expect((await http().get('/public/mesa/nao-existe')).status).toBe(404);

    expect((await owner().put('/cardapio/salao/qr').send({ enabled: true })).body.enabled).toBe(true);
  });

  it('cliente pede pela mesa: vira rodada na conta e vai para a cozinha', async () => {
    const res = await http()
      .post(`/public/mesa/${ids.qr1}/orders`)
      .send({ items: [{ productId: ids.prato, quantity: 1, optionIds: [ids.arroz] }, { productId: ids.refri, quantity: 2 }], notes: 'sem cebola' });
    expect(res.status).toBe(201);
    expect(res.body.table.tab).toMatchObject({ subtotalCents: 6400 });
    expect(res.body.table.tab.items).toHaveLength(2);

    const order = await prisma.order.findFirstOrThrow({ where: { tenantId, number: res.body.number } });
    expect(order).toMatchObject({ type: 'DINE_IN', status: 'PAID', tableName: 'Mesa 1', waiterName: 'Cliente (QR)', notes: 'sem cebola' });
    const board = (await owner().get('/cardapio/orders/board')).body;
    expect(board.some((o: { id: string }) => o.id === order.id)).toBe(true);

    // O garçom vê a mesa ocupada, sem responsável, e o pedido seguinte cai na mesma conta.
    const tables = (await waiter().get('/cardapio/salao/tables')).body.tables;
    const mesa1 = tables.find((t: { name: string }) => t.name === 'Mesa 1');
    expect(mesa1.tab).toMatchObject({ waiterId: null, subtotalCents: 6400, rounds: 1 });
    const garcom = await waiter().post(`/cardapio/salao/tables/${mesa1.id}/orders`).send({ items: [{ productId: ids.refri, quantity: 1 }] });
    expect(garcom.body.tab.subtotalCents).toBe(7100);
  });

  it('rodada repetida pela tela (resposta perdida, toque duplo) não vai duas vezes para a cozinha', async () => {
    const body = { items: [{ productId: ids.refri, quantity: 1 }], requestKey: 'rodada-mesa-0001' };
    const before = await prisma.order.count({ where: { tenantId } });
    const a = await http().post(`/public/mesa/${ids.qr1}/orders`).send(body);
    const b = await http().post(`/public/mesa/${ids.qr1}/orders`).send(body);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(b.body.number).toBe(a.body.number);
    const mesa1 = (await waiter().get('/cardapio/salao/tables')).body.tables.find((t: { name: string }) => t.name === 'Mesa 1');
    const together = await Promise.all([1, 2, 3].map(() => waiter().post(`/cardapio/salao/tables/${mesa1.id}/orders`).send({ ...body, requestKey: 'rodada-garcom-0002' })));
    expect(together.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(new Set(together.map((r) => r.body.number)).size).toBe(1);
    expect(await prisma.order.count({ where: { tenantId } })).toBe(before + 2);
  });

  it('pedir a conta: aparece para o garçom até ele atender; "chamar garçom" não existe mais', async () => {
    expect((await http().post(`/public/mesa/${ids.qr1}/call`).send({ reason: 'WAITER' })).status).toBe(400);
    expect((await http().post(`/public/mesa/${ids.qr1}/call`).send({ reason: 'DANCE' })).status).toBe(400);
    await http().post(`/public/mesa/${ids.qr1}/call`).send({ reason: 'BILL' });
    const again = await http().post(`/public/mesa/${ids.qr1}/call`).send({ reason: 'BILL' });
    expect(again.body.pendingCalls).toEqual(['BILL']);

    const calls = (await waiter().get('/cardapio/salao/calls')).body;
    expect(calls.map((c: { reason: string; tableName: string }) => `${c.tableName}:${c.reason}`)).toEqual(['Mesa 1:BILL']);
    const left = (await waiter().post(`/cardapio/salao/calls/${calls[0].id}/done`)).body;
    expect(left).toHaveLength(0);
    expect((await http().get(`/public/mesa/${ids.qr1}`)).body.pendingCalls).toEqual([]);
  });

  it('trocar o código: o QR antigo para de funcionar', async () => {
    const mesa1 = (await owner().get('/cardapio/salao/qr')).body.tables[0];
    const novo = (await owner().post(`/cardapio/salao/tables/${mesa1.id}/qr/reset`)).body.tables[0].token;
    expect(novo).not.toBe(ids.qr1);
    expect((await http().get(`/public/mesa/${ids.qr1}`)).status).toBe(404);
    expect((await http().get(`/public/mesa/${novo}`)).status).toBe(200);
  });
});
