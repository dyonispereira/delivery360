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
const { KeetaPollingService } = require('../src/cardapio/keeta-polling.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { KeetaApiClient } = require('../src/cardapio/keeta-api');

describe('Keeta (Open Delivery): conexão, pedido pela busca, cancelamento (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let token = '';
  let tenant = '';
  const http = () => request(app.getHttpServer());
  const as = {
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenant),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenant),
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenant),
  };

  // Keeta falsa: fila de eventos, pedidos e registro das chamadas.
  const BRL = (value: number) => ({ value, currency: 'BRL' });
  let queue: unknown[] = [];
  const calls: { path: string; method?: string; headers?: Record<string, string>; body?: string }[] = [];
  const keetaOrder = (id: string) => ({
    id,
    displayId: '5501',
    type: 'DELIVERY',
    merchant: { id: 'x' },
    customer: { name: 'Caio Keeta', phone: { number: '11999990000' } },
    delivery: { deliveredBy: 'MARKETPLACE', deliveryAddress: { street: 'Rua K', number: '5', district: 'Centro' } },
    items: [{ externalCode: 'XB01', name: 'X-Burger', quantity: 1, unitPrice: BRL(30) }],
    otherFees: [{ type: 'DELIVERY_FEE', price: BRL(5) }],
    total: { itemsPrice: BRL(30), otherFees: BRL(5), discount: BRL(0), orderAmount: BRL(35) },
    payments: { prepaid: BRL(35), methods: [{ value: BRL(35), type: 'PREPAID', method: 'CREDIT' }] },
  });
  const fetcher = async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => {
    const path = url.replace('https://open.mykeeta.com/api/open/opendelivery', '');
    calls.push({ path, ...init });
    let status = 200;
    let body: unknown = '';
    if (path === '/oauth/token') body = { access_token: 'tk', expires_in: 3600 };
    else if (path.startsWith('/v1/merchantOnboarding')) status = 201;
    else if (path === '/v1/events:polling') {
      if (queue.length) [body, queue] = [queue, []];
      else status = 204;
    } else if (path === '/v1/events/acknowledgment' || path.endsWith('/confirm')) status = 202;
    else if (path.startsWith('/v1/orders/')) body = keetaOrder(path.split('/')[3]);
    return { status, ok: true, text: async () => (body === '' ? '' : JSON.stringify(body)) };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    app.get(KeetaPollingService).setClient(new KeetaApiClient({ clientId: 'app', clientSecret: 'sec' }, fetcher));

    const admin = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const plans = (await http().get('/admin/plans').set('Authorization', `Bearer ${admin}`)).body;
    const full = plans.find((p: { name: string }) => p.name === 'Gestão 360');
    tenant = (await http().post('/admin/tenants').set('Authorization', `Bearer ${admin}`).send({ name: 'Keeta Lanches', planId: full.id })).body.id;
    await http().post(`/admin/tenants/${tenant}/users`).set('Authorization', `Bearer ${admin}`).send({ name: 'Dono', email: 'dono@keeta.test', password: 'senha-forte-1', role: 'OWNER' });
    token = (await http().post('/auth/login').send({ email: 'dono@keeta.test', password: 'senha-forte-1' })).body.accessToken;
    const cat = (await as.post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
    await as.post('/cardapio/products').send({ categoryId: cat, name: 'X-Burger', priceCents: 3000, pdvCode: 'XB01' });
  });

  afterAll(async () => {
    app.get(KeetaPollingService).setClient(null);
    await app.close();
  });

  it('conectar: exige o número da loja e liga o nosso código (id do restaurante) ao da Keeta', async () => {
    expect((await as.post('/cardapio/canais/keeta/conectar')).status).toBe(400);
    await as.put('/cardapio/canais/KEETA').send({ active: true, commissionBps: 1000, paymentFeeBps: 300, payoutDays: 7, merchantId: '778899' });
    const r = await as.post('/cardapio/canais/keeta/conectar');
    expect(r.body).toMatchObject({ ok: true, ourMerchantId: tenant, keetaMerchantId: 778899 });
    const call = calls.find((c) => c.path.startsWith('/v1/merchantOnboarding'))!;
    expect(call.path).toBe(`/v1/merchantOnboarding?merchantId=${tenant}`);
    expect(JSON.parse(call.body!)).toEqual({ keetaMerchantId: 778899 });
  });

  it('pedido novo entra pela busca com origem Keeta, uma vez só, e recebe "recebido"', async () => {
    queue = [{ eventId: 'ke-1', eventType: 'CREATED', orderId: 'K-100' }];
    const r = await as.post('/cardapio/canais/keeta/buscar-eventos');
    expect(r.body).toMatchObject({ received: 1, acknowledged: 1 });
    expect(calls.filter((c) => c.path === '/v1/events:polling').at(-1)?.headers?.['x-polling-merchants']).toBe(tenant);
    const order = await prisma.order.findFirstOrThrow({ where: { tenantId: tenant, externalId: 'K-100' } });
    expect(order).toMatchObject({ channel: 'KEETA', totalCents: 3500 });
    // O mesmo evento de novo não duplica.
    queue = [{ eventId: 'ke-1', eventType: 'CREATED', orderId: 'K-100' }];
    await as.post('/cardapio/canais/keeta/buscar-eventos');
    expect(await prisma.order.count({ where: { externalId: 'K-100' } })).toBe(1);
    const events = (await as.get('/cardapio/canais/keeta/eventos')).body;
    expect(events[0]).toMatchObject({ type: 'PLACED', status: 'PROCESSED' });
  });

  it('confirmar avisa a Keeta; cancelamento da Keeta cancela o pedido', async () => {
    const order = await prisma.order.findFirstOrThrow({ where: { tenantId: tenant, externalId: 'K-100' } });
    expect((await as.post(`/cardapio/canais/keeta/pedidos/${order.id}/confirm`)).body).toMatchObject({ ok: true });
    expect(calls.at(-1)?.path).toBe('/v1/orders/K-100/confirm');
    queue = [{ eventId: 'ke-2', eventType: 'CANCELLED', orderId: 'K-100' }];
    await as.post('/cardapio/canais/keeta/buscar-eventos');
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('CANCELLED');
  });
});
