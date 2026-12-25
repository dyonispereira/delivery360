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

describe('Promoções nos apps: alerta de prejuízo e simulador (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let adminToken: string;
  let ownerToken: string;
  let staffToken: string;
  let tenantId: string;
  let slug: string;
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

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const plans = (await http().get('/admin/plans').set('Authorization', `Bearer ${adminToken}`)).body;
    const full = plans.find((p: { name: string }) => p.name === 'Gestão 360');
    tenantId = (await http().post('/admin/tenants').set('Authorization', `Bearer ${adminToken}`).send({ name: 'Lanchonete Promo', planId: full.id })).body.id;
    for (const [email, role] of [
      ['dono@promo.test', 'OWNER'],
      ['func@promo.test', 'STAFF'],
    ]) {
      await http().post(`/admin/tenants/${tenantId}/users`).set('Authorization', `Bearer ${adminToken}`).send({ name: role, email, password: 'senha-forte-1', role });
    }
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@promo.test', password: 'senha-forte-1' })).body.accessToken;
    staffToken = (await http().post('/auth/login').send({ email: 'func@promo.test', password: 'senha-forte-1' })).body.accessToken;

    const cat = (await owner().post('/cardapio/categories').send({ name: 'Combos' })).body.id;
    ids.combo = (
      await owner()
        .post('/cardapio/products')
        .send({
          categoryId: cat,
          name: 'Combo Keeta',
          priceCents: 4000,
          pdvCode: 'CB01',
          costItems: [{ name: 'Lanche + batata + refri', kind: 'INGREDIENT', costCents: 2200 }],
        })
    ).body.id;
    await owner().put('/cardapio/canais/KEETA').send({ active: true, commissionBps: 2500, paymentFeeBps: 0, payoutDays: 30 });
  });

  afterAll(async () => {
    await app.close();
  });

  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
  const month = today.slice(0, 7);
  const keeta = (externalId: string, discountCents: number) => ({
    channel: 'KEETA',
    externalId,
    externalCode: externalId,
    type: 'PICKUP',
    customer: { name: 'Cliente Keeta', phone: '11999990000' },
    items: [{ pdvCode: 'CB01', name: 'Combo Promo', quantity: 1, unitPriceCents: 4000 }],
    discountCents,
    paymentMethod: 'APP_ONLINE',
  });

  it('combo vendido com promoção abaixo do custo aparece no alerta do mês, por canal', async () => {
    // Sem promoção: 4000 − 25% − 2200 = +800 (lucro, fora do alerta).
    expect((await owner().post('/cardapio/canais/pedidos').send(keeta('k-ok', 0))).status).toBe(200);
    // Promoção de R$ 12: cliente paga 2800; comissão 700; 2800 − 700 − 2200 = −100.
    expect((await owner().post('/cardapio/canais/pedidos').send(keeta('k-promo', 1200))).status).toBe(200);
    const res = await owner().get(`/gestao/prejuizo?from=${month}-01&to=${today}`);
    expect(res.status).toBe(200);
    expect(res.body.totalLossCents).toBe(-100);
    expect(res.body.channels).toEqual([{ channel: 'KEETA', label: 'Keeta', orders: 1, quantity: 1, lossCents: -100 }]);
    expect(res.body.rows[0]).toMatchObject({ name: 'Combo Keeta', quantity: 1, soldQuantity: 2, discountCents: 1200, deductionsCents: 700, costCents: 2200 });
  });

  it('simulador traz produto, custo e taxas do app; equipe não vê', async () => {
    const res = await owner().get('/gestao/simulador-promocao');
    expect(res.status).toBe(200);
    expect(res.body.channels).toEqual([expect.objectContaining({ channel: 'KEETA', commissionBps: 2500 })]);
    expect(res.body.products.find((p: { id: string }) => p.id === ids.combo)).toMatchObject({ priceCents: 4000, costCents: 2200 });
    expect((await staff().get('/gestao/simulador-promocao')).status).toBe(403);
    expect((await staff().get(`/gestao/prejuizo?from=${month}-01&to=${today}`)).status).toBe(403);
  });

  it('painel de CMV: prato com ficha, canal e o que sobra; a equipe não vê', async () => {
    const url = `/gestao/painel-cmv?from=${month}-01&to=${today}`;
    // O painel conta só venda concluída.
    await prisma.order.updateMany({ where: { tenantId }, data: { status: 'COMPLETED' } });
    const res = await owner().get(url);
    expect(res.status).toBe(200);
    const dish = res.body.dishes.find((d: { productId: string }) => d.productId === ids.combo);
    // 2 vendas de R$ 40 pelo app, custo R$ 22 e 25% de comissão: sobram R$ 8 em cada (cupom fica fora, como na Margem).
    expect(dish).toMatchObject({ category: 'Combos', quantity: 2, cmvPct: 55, health: 'high', profitCents: 1600, channels: [{ channel: 'KEETA', quantity: 2, unitProfitCents: 800 }] });
    expect(dish.today).toMatchObject({ priceCents: 4000, costCents: 2200, storeQuantity: 0, targetPriceCents: 7390 });
    expect((await owner().get(`${url}&channel=LOJA`)).body.dishes[0]).toMatchObject({ quantity: 0, group: 'NO_SALES' });
    expect((await owner().get(`${url}&channel=UBER`)).status).toBe(400);
    expect((await staff().get(url)).status).toBe(403);
  });
});
