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

describe('Meta Pixel e Google Analytics da loja (e2e)', () => {
  let app: INestApplication;
  let ownerToken: string;
  let tenantId: string;
  let slug: string;
  let pizza: string;
  const http = () => request(app.getHttpServer());
  const owner = () => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    patch: (url: string) => http().patch(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
  });
  const order = (extra: Record<string, unknown> = {}) =>
    http()
      .post(`/public/stores/${slug}/orders`)
      .send({ type: 'PICKUP', customer: { name: 'Clara Dias', phone: '11966665555' }, items: [{ productId: pizza, quantity: 1 }], paymentMethod: 'CASH_ON_DELIVERY', ...extra });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Pizzaria Pixel' })).body.id;
    await admin(http().put(`/admin/tenants/${tenantId}/modules/cardapio`)).send({ active: true });
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Dono', email: 'dono@pixel.test', password: 'senha-forte-1', role: 'OWNER' });
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@pixel.test', password: 'senha-forte-1' })).body.accessToken;
    slug = (await owner().get('/cardapio/store')).body.slug;
    await owner().put('/cardapio/store').send({ isOpen: false, minOrderCents: 0, paymentMethods: ['CASH_ON_DELIVERY'], estimatedMinutes: 40 });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Pizzas' })).body.id;
    pizza = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'Margherita', priceCents: 5000 })).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('dono salva o Pixel e o Analytics; a loja recebe os IDs', async () => {
    const ruim = await owner().put('/cardapio/store').send({ metaPixelId: 'abc', gaMeasurementId: 'UA-123' });
    expect(ruim.status).toBe(400);

    const ok = await owner().put('/cardapio/store').send({ metaPixelId: '123456789012345', gaMeasurementId: 'G-AB12CD34EF' });
    expect(ok.status).toBe(200);
    const store = (await http().get(`/public/stores/${slug}`)).body.store;
    expect(store.tracking).toEqual({ metaPixelId: '123456789012345', gaMeasurementId: 'G-AB12CD34EF' });
  });

  it('vazio desliga', async () => {
    expect((await owner().put('/cardapio/store').send({ metaPixelId: '', gaMeasurementId: '' })).status).toBe(200);
    const store = (await http().get(`/public/stores/${slug}`)).body.store;
    expect(store.tracking).toEqual({ metaPixelId: null, gaMeasurementId: null });
  });
});
