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

/** Home: "você deixou de pagar R$ X ao iFood" com os pedidos de entrega e retirada do canal próprio. */
describe('Economia com o iFood (e2e)', () => {
  let app: INestApplication;
  const http = () => request(app.getHttpServer());
  const tokens: Record<string, string> = {};
  let tenantId: string;
  let slug: string;
  let burger: string;
  const as = (who: string) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${tokens[who]}`).set('x-tenant-id', tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${tokens[who]}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${tokens[who]}`).set('x-tenant-id', tenantId),
  });
  const owner = () => as('owner');
  const order = (extra: Record<string, unknown> = {}) =>
    http()
      .post(`/public/stores/${slug}/orders`)
      .send({ type: 'PICKUP', customer: { name: 'Clara Dias', phone: '65966665555' }, items: [{ productId: burger, quantity: 1 }], paymentMethod: 'CASH_ON_DELIVERY', ...extra });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Lanche da Economia' })).body.id;
    await admin(http().put(`/admin/tenants/${tenantId}/modules/cardapio`)).send({ active: true });
    await admin(http().put(`/admin/commission/tenants/${tenantId}`)).send({ bps: 300, fixedCents: 0 });
    for (const [name, email, role] of [
      ['Dona Rosa', 'dono@economia.test', 'OWNER'],
      ['Atendente Caio', 'atende@economia.test', 'STAFF'],
    ]) {
      await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name, email, password: 'senha-forte-1', role });
    }
    for (const [k, email] of [['owner', 'dono@economia.test'], ['staff', 'atende@economia.test']]) {
      tokens[k] = (await http().post('/auth/login').send({ email, password: 'senha-forte-1' })).body.accessToken;
    }
    slug = (await owner().get('/cardapio/store')).body.slug;
    await owner().put('/cardapio/store').send({ isOpen: true, minOrderCents: 0, paymentMethods: ['CASH_ON_DELIVERY', 'PIX'], estimatedMinutes: 40 });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
    burger = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'X-Economia', priceCents: 3000 })).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('sem pedido: zero, com a taxa do plano Básico do iFood', async () => {
    const r = (await owner().get('/cardapio/economia-ifood').expect(200)).body;
    expect(r.rates).toMatchObject({ commissionBps: 1200, paymentFeeBps: 320, label: '12% + 3,2%', fromSettings: false });
    expect(r.current).toMatchObject({ orders: 0, savedCents: 0 });
    expect(r.previous.orders).toBe(0);
  });

  it('conta os pedidos do site e tira a comissão da Restora360 só do pago online', async () => {
    expect((await order()).status).toBe(201);
    expect((await order({ paymentMethod: 'PIX' })).status).toBe(201);
    const r = (await owner().get('/cardapio/economia-ifood').expect(200)).body;
    // Cada pedido: 12% de 30,00 + 3,2% de 30,00 = 4,56. Comissão de 3% só no Pix = 0,90.
    expect(r.current).toMatchObject({ orders: 2, salesCents: 6000, ifoodCents: 912, restoraCents: 90, savedCents: 822 });
  });

  it('usa a taxa do iFood que a loja cadastrou', async () => {
    await owner().put('/cardapio/canais/IFOOD').send({ active: true, commissionBps: 2300, paymentFeeBps: 320, payoutDays: 30 }).expect(200);
    const r = (await owner().get('/cardapio/economia-ifood').expect(200)).body;
    expect(r.rates).toMatchObject({ label: '23% + 3,2%', fromSettings: true });
    // 23% de 30,00 + 3,2% de 30,00 = 7,86 por pedido.
    expect(r.current.ifoodCents).toBe(1572);
  });

  it('funcionário não vê', async () => {
    expect((await as('staff').get('/cardapio/economia-ifood')).status).toBe(403);
  });
});
