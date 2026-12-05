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

/** Dia de hoje em Brasília (AAAA-MM-DD). */
const today = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);

describe('Tráfego pago (e2e)', () => {
  let app: INestApplication;
  let adminToken: string;
  let ownerToken: string;
  let tenantId: string;
  let slug: string;
  let pizza: string;
  let campaignId: string;
  const http = () => request(app.getHttpServer());
  const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
  const owner = (r: request.Test) => r.set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId);
  const order = (extra: Record<string, unknown> = {}, phone = '11966665555') =>
    http()
      .post(`/public/stores/${slug}/orders`)
      .send({ type: 'PICKUP', customer: { name: 'Clara Dias', phone }, items: [{ productId: pizza, quantity: 1 }], paymentMethod: 'CASH_ON_DELIVERY', ...extra });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Pizzaria Anúncio' })).body.id;
    await admin(http().put(`/admin/tenants/${tenantId}/modules/cardapio`)).send({ active: true });
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Dono', email: 'dono@anuncio.test', password: 'senha-forte-1', role: 'OWNER' });
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@anuncio.test', password: 'senha-forte-1' })).body.accessToken;
    slug = (await owner(http().get('/cardapio/store'))).body.slug;
    await owner(http().put('/cardapio/store')).send({ isOpen: true, minOrderCents: 0, paymentMethods: ['CASH_ON_DELIVERY'] });
    const cat = (await owner(http().post('/cardapio/categories')).send({ name: 'Pizzas' })).body.id;
    pizza = (await owner(http().post('/cardapio/products')).send({ categoryId: cat, name: 'Margherita', priceCents: 5000 })).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('sem o módulo Tráfego, o dono não vê o painel', async () => {
    expect((await owner(http().get(`/trafego/resultados?from=${today()}&to=${today()}`))).status).toBe(403);
    await admin(http().put(`/admin/tenants/${tenantId}/modules/trafego`)).send({ active: true });
    expect((await owner(http().get(`/trafego/resultados?from=${today()}&to=${today()}`))).status).toBe(200);
  });

  it('a equipe cadastra a campanha; o dono não consegue', async () => {
    const body = { name: 'Pizza de sexta', platform: 'META', utmCampaign: 'Pizza Sexta', couponCode: 'sextou' };
    expect((await owner(http().post(`/admin/trafego/${tenantId}/campanhas`)).send(body)).status).toBe(403);
    const res = await admin(http().post(`/admin/trafego/${tenantId}/campanhas`)).send(body);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ utmCampaign: 'pizza-sexta', couponCode: 'SEXTOU' });
    campaignId = res.body.id;
    expect((await admin(http().post(`/admin/trafego/${tenantId}/campanhas`)).send(body)).status).toBe(409);
  });

  it('lança números à mão e por planilha', async () => {
    const d = today();
    const m = await admin(http().put(`/admin/trafego/campanhas/${campaignId}/metricas`)).send({ rows: [{ date: d, spendCents: 2000, impressions: 1000, reach: 800, clicks: 40 }] });
    expect(m.status).toBe(200);
    const bad = await admin(http().post(`/admin/trafego/${tenantId}/importar`)).send({ csv: `data;campanha;investimento\n${d};nao-existe;10` });
    expect(bad.body.imported).toBe(0);
    expect(bad.body.errors[0]).toContain('nao-existe');
    const [y, mo, da] = d.split('-');
    // O mesmo dia de novo substitui (não soma com o lançamento manual).
    const ok = await admin(http().post(`/admin/trafego/${tenantId}/importar`)).send({ csv: `data;campanha;investimento;impressoes;alcance;cliques\n${da}/${mo}/${y};pizza-sexta;R$ 30,00;1.500;900;60` });
    expect(ok.body).toEqual({ imported: 1, errors: [] });
    const list = await admin(http().get(`/admin/trafego/${tenantId}/campanhas`));
    expect(list.body.campaigns[0].totals).toEqual({ spendCents: 3000, impressions: 1500, reach: 900, clicks: 60 });
    expect(list.body.tenant.slug).toBe(slug);
  });

  it('pedido pelo link ou com o cupom conta para a campanha', async () => {
    expect((await order({ utmSource: 'instagram', utmCampaign: 'PIZZA-SEXTA' })).status).toBe(201);
    expect((await order({}, '11955554444')).status).toBe(201); // sem link: não conta
    const res = await owner(http().get(`/trafego/resultados?from=${today()}&to=${today()}`));
    expect(res.status).toBe(200);
    expect(res.body.total).toMatchObject({ spendCents: 3000, orders: 1, revenueCents: 5000, newCustomers: 1, costPerOrderCents: 3000 });
    expect(res.body.total.roas).toBeCloseTo(1.67, 2);
    expect(res.body.campaigns[0]).toMatchObject({ name: 'Pizza de sexta', orders: 1 });
  });

  it('gera o relatório mensal em PDF', async () => {
    const res = await owner(http().get(`/trafego/relatorio.pdf?month=${today().slice(0, 7)}`)).buffer(true).parse((r, cb) => {
      const chunks: Buffer[] = [];
      r.on('data', (c: Buffer) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('application/pdf');
    expect((res.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('puxa os números da conta de anúncios da Meta e substitui o lançamento manual do dia', async () => {
    const d = today();
    // Sem token configurado, avisa em vez de quebrar.
    delete process.env.META_ADS_ACCESS_TOKEN;
    expect((await admin(http().put(`/admin/trafego/${tenantId}/meta`)).send({ adAccountId: 'act_555666777' })).status).toBe(200);
    const semToken = await admin(http().post(`/admin/trafego/${tenantId}/meta/sincronizar`)).send({});
    expect(semToken.status).toBe(400);
    expect(semToken.body.message).toContain('META_ADS_ACCESS_TOKEN');

    process.env.META_ADS_ACCESS_TOKEN = 'token-de-teste';
    const realFetch = global.fetch;
    const calls: string[] = [];
    global.fetch = jest.fn(async (url: string | URL) => {
      calls.push(String(url));
      const body = String(url).includes('/campaigns')
        ? { data: [{ id: '120001', name: 'Pizza sexta - Meta', effective_status: 'ACTIVE' }] }
        : { data: [
          { campaign_id: '120001', campaign_name: 'Pizza sexta - Meta', date_start: d, spend: '42.50', impressions: '5000', reach: '3100', clicks: '120' },
          { campaign_id: '999', campaign_name: 'Campanha sem ligação', date_start: d, spend: '10.00', impressions: '10', reach: '10', clicks: '1' },
        ] };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    try {
      const list = await admin(http().get(`/admin/trafego/${tenantId}/meta/campanhas`));
      expect(list.body).toEqual([{ id: '120001', name: 'Pizza sexta - Meta', status: 'ACTIVE' }]);
      const camp = (await admin(http().get(`/admin/trafego/${tenantId}/campanhas`))).body.campaigns[0];
      const linked = await admin(http().put(`/admin/trafego/campanhas/${campaignId}`)).send({ name: camp.name, platform: camp.platform, utmCampaign: camp.utmCampaign, couponCode: camp.couponCode, metaCampaignId: '120001' });
      expect(linked.body.metaCampaignId).toBe('120001');
      const sync = await admin(http().post(`/admin/trafego/${tenantId}/meta/sincronizar`)).send({ from: d, to: d });
      expect(sync.body).toMatchObject({ days: 1, campaigns: 1, unmatched: ['Campanha sem ligação'] });
      expect(calls.some((u) => u.includes('/act_555666777/insights'))).toBe(true);
      const res = await owner(http().get(`/trafego/resultados?from=${d}&to=${d}`));
      expect(res.body.total).toMatchObject({ spendCents: 4250, clicks: 120, orders: 1, revenueCents: 5000 });
      const after = (await admin(http().get(`/admin/trafego/${tenantId}/campanhas`))).body;
      expect(after.meta).toMatchObject({ configured: true, adAccountId: 'act_555666777', lastError: null });
      expect(after.campaigns[0].metrics[0]).toMatchObject({ date: d, spendCents: 4250, source: 'META' });
    } finally {
      global.fetch = realFetch;
      delete process.env.META_ADS_ACCESS_TOKEN;
    }
  });
});
