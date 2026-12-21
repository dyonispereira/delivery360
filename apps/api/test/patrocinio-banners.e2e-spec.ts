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

/** Empresa de outro ramo patrocinando o banner da rede: "Oferecimento" na loja, vistas, toques, pedidos e relatório. */
describe('Patrocínio nos banners (e2e)', () => {
  let app: INestApplication;
  const http = () => request(app.getHttpServer());
  let adminToken: string;
  let ownerToken: string;
  let tenantId: string;
  let slug: string;
  let burger: string;
  let campaignId: string;
  const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
  const owner = (r: request.Test) => r.set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Lanche Patrocinado' })).body.id;
    await admin(http().put(`/admin/tenants/${tenantId}/modules/cardapio`)).send({ active: true });
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Dono', email: 'dono@patrocinio.test', password: 'senha-forte-1', role: 'OWNER' });
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@patrocinio.test', password: 'senha-forte-1' })).body.accessToken;
    slug = (await owner(http().get('/cardapio/store'))).body.slug;
    await owner(http().put('/cardapio/store')).send({ isOpen: true, minOrderCents: 0, paymentMethods: ['CASH_ON_DELIVERY'], estimatedMinutes: 40 });
    const cat = (await owner(http().post('/cardapio/categories')).send({ name: 'Lanches' })).body.id;
    burger = (await owner(http().post('/cardapio/products')).send({ categoryId: cat, name: 'X-Gelado', priceCents: 4000 })).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('a equipe cria o banner com patrocinador e a loja mostra "Oferecimento"', async () => {
    const c = await admin(http().post('/admin/campaigns')).send({
      title: 'Verão gelado',
      imageUrl: 'https://cdn.delivery360.test/verao.png',
      tenantIds: [tenantId],
      couponCode: 'GELADA10',
      type: 'PERCENT',
      value: 1000,
      sponsorName: '  Academia Força Total ',
      sponsorSegment: 'Academia',
      sponsorFeeCents: 50_000,
    });
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ sponsorName: 'Academia Força Total', sponsorFeeCents: 50_000, platformShareBps: 10000 });
    campaignId = c.body.id;
    const menu = (await http().get(`/public/stores/${slug}`).expect(200)).body;
    expect(menu.banners).toEqual([expect.objectContaining({ id: campaignId, sponsorName: 'Academia Força Total' })]);
  });

  it('conta vistas e toques só de campanha da loja e monta o relatório', async () => {
    const ev = (body: object) => http().post(`/public/stores/${slug}/banners/eventos`).send(body);
    await ev({ views: [campaignId] }).expect(200);
    await ev({ views: [campaignId] }).expect(200);
    await ev({ click: campaignId }).expect(200);
    // Id que não é campanha desta loja: ignorado sem erro.
    await ev({ views: ['00000000-0000-4000-8000-000000000000'] }).expect(200);
    expect((await ev({ views: ['nao-e-id'] })).status).toBe(400);

    const order = await http()
      .post(`/public/stores/${slug}/orders`)
      .send({ type: 'PICKUP', customer: { name: 'Clara Dias', phone: '65966665555' }, items: [{ productId: burger, quantity: 1 }], paymentMethod: 'CASH_ON_DELIVERY', couponCode: 'GELADA10' });
    expect(order.status).toBe(201);

    const list = (await admin(http().get('/admin/campaigns')).expect(200)).body.campaigns;
    expect(list.find((x: { id: string }) => x.id === campaignId).sponsor).toMatchObject({ views: 2, clicks: 1, stores: 1, orders: 1, ctrBps: 5000, discountGivenCents: 400, netCents: 49_600 });

    const r = (await admin(http().get(`/admin/campaigns/${campaignId}/patrocinio`)).expect(200)).body;
    expect(r.text).toContain('*Academia Força Total*');
    expect(r.text).toContain('2 vezes que o banner apareceu, em 1 loja');
    expect(r.text).toContain('*Vendas com o cupom GELADA10*');
  });

  it('recusa patrocinador do ramo alimentício ou sem ramo; só o super admin vende', async () => {
    const base = { title: 'Concorrente', imageUrl: 'https://cdn.delivery360.test/c.png', tenantIds: [tenantId], sponsorFeeCents: 10_000 };
    const food = await admin(http().post('/admin/campaigns')).send({ ...base, sponsorName: 'Distribuidora Boa Bebida', sponsorSegment: 'Bebidas' });
    expect(food.status).toBe(400);
    expect(food.body.message).toMatch(/alimentício/);
    expect((await admin(http().post('/admin/campaigns')).send({ ...base, sponsorName: 'Academia X' })).status).toBe(400);
    expect((await owner(http().post('/admin/campaigns')).send({ ...base, sponsorName: 'Academia X', sponsorSegment: 'Academia' })).status).toBe(403);
  });

  it('só o super admin vê o relatório; campanha sem patrocinador avisa', async () => {
    expect((await owner(http().get(`/admin/campaigns/${campaignId}/patrocinio`))).status).toBe(403);
    const plain = (await admin(http().post('/admin/campaigns')).send({ title: 'Sem patrocínio', imageUrl: 'https://cdn.delivery360.test/x.png', tenantIds: [tenantId] })).body.id;
    const r = await admin(http().get(`/admin/campaigns/${plain}/patrocinio`));
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/não tem patrocinador/);
  });
});
