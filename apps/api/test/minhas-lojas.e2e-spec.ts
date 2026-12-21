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

/** Várias lojas num painel: o dono com duas lojas vê as vendas de cada uma e a soma. */
describe('Minhas lojas (e2e)', () => {
  let app: INestApplication;
  const http = () => request(app.getHttpServer());
  const tokens: Record<string, string> = {};
  const stores: { id: string; slug: string; product: string }[] = [];
  const as = (who: string, tenantId?: string) => ({
    get: (url: string) => {
      const r = http().get(url).set('Authorization', `Bearer ${tokens[who]}`);
      return tenantId ? r.set('x-tenant-id', tenantId) : r;
    },
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${tokens[who]}`).set('x-tenant-id', tenantId!),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${tokens[who]}`).set('x-tenant-id', tenantId!),
  });
  const order = (s: { slug: string; product: string }, quantity: number) =>
    http()
      .post(`/public/stores/${s.slug}/orders`)
      .send({ type: 'PICKUP', customer: { name: 'Clara Dias', phone: '65966665555' }, items: [{ productId: s.product, quantity }], paymentMethod: 'CASH_ON_DELIVERY' });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    for (const name of ['Rede Centro', 'Rede Bairro']) {
      const id = (await admin(http().post('/admin/tenants')).send({ name })).body.id;
      await admin(http().put(`/admin/tenants/${id}/modules/cardapio`)).send({ active: true });
      // Mesmo e-mail nas duas: a mesma conta vira dona das duas lojas.
      await admin(http().post(`/admin/tenants/${id}/users`)).send({ name: 'Dona Lia', email: 'dona@rede.test', password: 'senha-forte-1', role: 'OWNER' }).expect(201);
      stores.push({ id, slug: '', product: '' });
    }
    await admin(http().post(`/admin/tenants/${stores[1].id}/users`)).send({ name: 'Caio', email: 'caio@rede.test', password: 'senha-forte-1', role: 'STAFF' }).expect(201);
    for (const [k, email] of [['owner', 'dona@rede.test'], ['staff', 'caio@rede.test']]) {
      tokens[k] = (await http().post('/auth/login').send({ email, password: 'senha-forte-1' })).body.accessToken;
    }
    for (const s of stores) {
      const o = as('owner', s.id);
      s.slug = (await o.get('/cardapio/store')).body.slug;
      await o.put('/cardapio/store').send({ isOpen: true, minOrderCents: 0, paymentMethods: ['CASH_ON_DELIVERY'], estimatedMinutes: 40 });
      const cat = (await o.post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
      s.product = (await o.post('/cardapio/products').send({ categoryId: cat, name: 'X-Rede', priceCents: 2000 })).body.id;
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it('dono das duas lojas vê cada uma e a soma, sem precisar escolher a loja', async () => {
    expect((await order(stores[0], 1)).status).toBe(201);
    expect((await order(stores[1], 3)).status).toBe(201);
    const r = (await as('owner').get('/minhas-lojas/resumo').expect(200)).body;
    expect(r.rows.map((x: { name: string }) => x.name)).toEqual(['Rede Bairro', 'Rede Centro']);
    expect(r.rows[0]).toMatchObject({ tenantId: stores[1].id, today: { orders: 1, cents: 6000 }, month: { orders: 1, cents: 6000 }, shareBps: 7500 });
    expect(r.total).toMatchObject({ stores: 2, open: 2, today: { orders: 2, cents: 8000 }, month: { orders: 2, cents: 8000 } });
  });

  it('loja fechada aparece fechada', async () => {
    await as('owner', stores[0].id).put('/cardapio/store').send({ isOpen: false }).expect(200);
    const r = (await as('owner').get('/minhas-lojas/resumo').expect(200)).body;
    expect(r.rows.find((x: { tenantId: string }) => x.tenantId === stores[0].id).open).toBe(false);
    expect(r.total.open).toBe(1);
  });

  it('funcionário (sem ser dono ou gerente) não vê o painel', async () => {
    const r = await as('staff').get('/minhas-lojas/resumo');
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/dono nem gerente/);
  });
});
