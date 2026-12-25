import { createECDH, randomBytes } from 'node:crypto';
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
const ece = require('http_ece');

/** Loja e motoboys em Cuiabá: "perto" a ~1 km, "medio" a ~2 km e "longe" a ~6 km (fora dos 3 km). */
const LOJA = { lat: -15.6, lng: -56.1 };
const POS = { perto: { lat: -15.591, lng: -56.1 }, medio: { lat: -15.582, lng: -56.1 }, longe: { lat: -15.546, lng: -56.1 } };

describe('Avisos no celular do motoboy com o app fechado (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let adminToken: string;
  let ownerToken: string;
  let tenantId: string;
  let slug: string;
  const ids: Record<string, string> = {};
  const tok: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    patch: (url: string) => http().patch(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
  });
  const owner = () => as(ownerToken);
  const support = () => as(adminToken);
  const courier = (k: string) => ({
    view: () => http().get(`/public/courier/${tok[k]}`),
    available: (available: boolean) => http().post(`/public/courier/${tok[k]}/disponivel`).send({ available }),
    at: (p: { lat: number; lng: number }) => http().post(`/public/courier/${tok[k]}/location`).send(p),
    accept: (offerId: string) => http().post(`/public/courier/${tok[k]}/chamadas/${offerId}/aceitar`),
    refuse: (offerId: string) => http().post(`/public/courier/${tok[k]}/chamadas/${offerId}/recusar`),
  });

  // ---------- Celulares de mentira ----------

  const sent: { endpoint: string; ttl: string; push: { kind: string; title: string; body: string; url: string } }[] = [];
  let answer = 201;
  const phones: Record<string, { ecdh: ReturnType<typeof createECDH>; auth: Buffer }> = {};
  function device(name: string) {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    const auth = randomBytes(16);
    const endpoint = `https://fcm.googleapis.com/fcm/send/${name}`;
    phones[endpoint] = { ecdh, auth };
    return { endpoint, p256dh: ecdh.getPublicKey('base64url'), auth: auth.toString('base64url') };
  }
  /** Espera o aviso (sai depois da resposta da API). */
  async function pushes(n: number) {
    for (let i = 0; i < 50 && sent.length < n; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 60));
    return sent.splice(0);
  }

  async function readyOrder(phone: string) {
    const res = await http()
      .post(`/public/stores/${slug}/orders`)
      .send({
        type: 'DELIVERY',
        customer: { name: 'Cliente Chamada', phone },
        address: { zoneId: ids.zone, street: 'Rua B', number: '20' },
        items: [{ productId: ids.product, quantity: 1 }],
        paymentMethod: 'CASH_ON_DELIVERY',
      });
    const order = await prisma.order.findUniqueOrThrow({ where: { trackingCode: res.body.trackingCode } });
    await owner().patch(`/cardapio/orders/${order.id}/status`).send({ status: 'IN_PREPARATION' }).expect(200);
    await owner().patch(`/cardapio/orders/${order.id}/status`).send({ status: 'READY' }).expect(200);
    return order.id as string;
  }

  /** Volta o relógio da chamada (rodada começou há X min) e vence a oferta tocando. */
  async function age(callId: string, minutes: number) {
    await prisma.deliveryCall.update({ where: { id: callId }, data: { roundStartedAt: new Date(Date.now() - minutes * 60_000) } });
    await prisma.deliveryCallOffer.updateMany({ where: { callId, response: null }, data: { expiresAt: new Date(Date.now() - 1000) } });
  }
  const call = async (id: string) => (await owner().get('/entregas/chamadas')).body.find((c: { id: string }) => c.id === id);

  beforeAll(async () => {
    // Serviço de avisos de mentira: abre a mensagem com a chave do celular, como o navegador faz.
    jest.spyOn(global, 'fetch').mockImplementation((async (url: string, init: RequestInit) => {
      const p = phones[url];
      if (!p) throw new Error(`endereço inesperado: ${url}`);
      const h = init.headers as Record<string, string>;
      expect(h.Authorization).toMatch(/^vapid t=/);
      const text = ece.decrypt(Buffer.from(init.body as Uint8Array), { version: 'aes128gcm', privateKey: p.ecdh, authSecret: p.auth.toString('base64url') }).toString();
      sent.push({ endpoint: url, ttl: h.TTL, push: JSON.parse(text) });
      return new Response(null, { status: answer });
    }) as never);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Avisos Burger' })).body.id;
    for (const m of ['cardapio', 'entregas']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Dona', email: 'dono@avisoscelular.test', password: 'senha-forte-1', role: 'OWNER' });
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@avisoscelular.test', password: 'senha-forte-1' })).body.accessToken;
    slug = (await owner().get('/cardapio/store')).body.slug;
    await http().put('/cardapio/store').set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId).send({ isOpen: true });
    await prisma.store.update({ where: { tenantId }, data: { storeLat: LOJA.lat, storeLng: LOJA.lng } });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
    ids.product = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'X-Burger', priceCents: 3000 })).body.id;
    ids.zone = (await owner().post('/cardapio/zones').send({ name: 'Centro', feeCents: 500 })).body.id;
    for (const [k, phone] of [['perto', '65991110001'], ['medio', '65991110002'], ['longe', '65991110003'], ['fora', '65991110004']]) {
      const c = (await owner().post('/entregas/couriers').send({ name: `Moto ${k}`, phone, feeCents: 700 })).body;
      ids[k] = c.id;
      tok[k] = c.accessToken;
    }
    for (const k of ['perto', 'medio', 'longe'] as const) {
      await courier(k).available(true).expect(200);
      expect((await courier(k).at(POS[k]).expect(200)).body).toEqual({ tracking: true });
    }
    // "fora" não marcou disponível: a posição não é guardada.
    expect((await courier('fora').at(POS.perto).expect(200)).body).toEqual({ tracking: false });
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await app.close();
  });

  const on = (k: string, d: object) => http().post(`/public/courier/${tok[k]}/celular`).send(d);
  const seen = (k: string, minutesAgo: number) => prisma.courier.update({ where: { id: ids[k] }, data: { lastLocationAt: new Date(Date.now() - minutesAgo * 60_000) } });
  const noOne = () => prisma.courier.updateMany({ where: { tenantId }, data: { lastLocationAt: null } });
  const perto = device('perto');

  it('liga o celular; endereço que não é de serviço de avisos é recusado', async () => {
    expect((await courier('perto').view()).body.pushKey).toMatch(/^[\w-]{87}$/);
    await on('perto', perto).expect(200);
    await on('perto', perto).expect(200);
    expect(await prisma.courierPushDevice.count({ where: { courierId: ids.perto } })).toBe(1);
    await on('perto', { ...perto, endpoint: 'https://169.254.169.254/latest' }).expect(400);
    await on('perto', { ...perto, p256dh: 'curta' }).expect(400);
    await http().post('/public/courier/link-que-nao-existe/celular').send(perto).expect(404);
    // A lista de motoboys da loja não mostra os dados do celular.
    expect(JSON.stringify((await owner().get('/entregas/couriers')).body)).not.toContain('fcm.googleapis');
  });

  it('testar: chega neste celular; celular que não está ligado avisa o motoboy', async () => {
    await http().post(`/public/courier/${tok.perto}/celular/testar`).send({ endpoint: perto.endpoint }).expect(200);
    expect((await pushes(1))[0]).toMatchObject({ endpoint: perto.endpoint, push: { kind: 'TEST', url: `/entregador/${tok.perto}` } });
    await http().post(`/public/courier/${tok.medio}/celular/testar`).send({ endpoint: perto.endpoint }).expect(400);
  });

  it('chamada: com o app aberto também avisa no celular, uma vez por oferta e sem dados do cliente', async () => {
    const o = await readyOrder('(65) 98888-0101');
    const c = (await owner().post('/entregas/chamadas').send({ orderIds: [o], bonusCents: 300 }).expect(201)).body;
    expect(c.ringing).toMatchObject({ courierName: 'Moto perto' });
    await call(c.id);
    await courier('perto').view();
    const got = await pushes(1);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ ttl: '45', push: { kind: 'CALL', body: 'Centro. Toque para aceitar em até 45 segundos.' } });
    expect(got[0].push.title).toMatch(/10,00/);
    expect(JSON.stringify(got[0].push)).not.toMatch(/Cliente Chamada|98888|Rua B/);
    await owner().post(`/entregas/chamadas/${c.id}/cancelar`).expect(200);
  });

  it('app fechado: chama depois de quem está no mapa, com 90 s, e o aceite funciona', async () => {
    await on('longe', device('longe')).expect(200);
    await noOne();
    await seen('medio', 0);
    await seen('perto', 20);
    await seen('longe', 60 * 5);
    const o = await readyOrder('(65) 98888-0102');
    const c = (await owner().post('/entregas/chamadas').send({ orderIds: [o] }).expect(201)).body;
    expect(c.ringing).toMatchObject({ courierName: 'Moto medio' });
    expect(await pushes(0)).toHaveLength(0);
    const m = (await courier('medio').view()).body.callOffer;
    await courier('medio').refuse(m.offerId).expect(200);
    const r = await call(c.id);
    expect(r.ringing).toMatchObject({ courierName: 'Moto perto', distanceM: null });
    expect(new Date(r.ringing.expiresAt).getTime() - Date.now()).toBeGreaterThan(80_000);
    expect(await pushes(1)).toEqual([expect.objectContaining({ endpoint: perto.endpoint, ttl: '90' })]);
    const offer = (await courier('perto').view()).body.callOffer;
    expect(offer).toMatchObject({ distanceM: null, feeCents: 700 });
    await courier('perto').accept(offer.offerId).expect(200);
    expect(await call(c.id)).toMatchObject({ status: 'ACCEPTED', courierName: 'Moto perto' });
  });

  it('visto há mais de 4 h ou sem avisos ligados não recebe chamada com o app fechado', async () => {
    await noOne();
    await seen('longe', 60 * 5);
    await seen('medio', 20);
    const o = await readyOrder('(65) 98888-0103');
    const c = (await owner().post('/entregas/chamadas').send({ orderIds: [o] }).expect(201)).body;
    expect(c.ringing).toBeNull();
    expect(await pushes(0)).toHaveLength(0);
    await owner().post(`/entregas/chamadas/${c.id}/cancelar`).expect(200);
    ids.livre = o;
  });

  it('pedido atribuído e aviso da loja chegam no celular; motoboy errado não recebe', async () => {
    await owner().post('/entregas/batches').send({ courierId: ids.longe, orderIds: [ids.livre] }).expect(201);
    const a = await pushes(1);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ endpoint: expect.stringContaining('/longe'), push: { kind: 'ORDER', title: 'Pedido novo para você' } });
    await owner().post('/entregas/avisos').send({ kind: 'AVISO', title: 'Reunião às 18h', body: 'Passe na loja.' }).expect(201);
    const n = await pushes(2);
    expect(n.map((x) => x.endpoint).sort()).toEqual(['https://fcm.googleapis.com/fcm/send/longe', perto.endpoint].sort());
    expect(n[0].push).toMatchObject({ kind: 'NOTICE', body: 'Reunião às 18h' });
    await owner().post('/entregas/avisos').send({ kind: 'AVISO', title: 'Só para o perto', body: 'Oi, tudo bem?', courierId: ids.perto }).expect(201);
    expect((await pushes(1)).map((x) => x.endpoint)).toEqual([perto.endpoint]);
  });

  it('serviço de avisos fora do ar não trava a loja; celular que saiu é esquecido', async () => {
    answer = 500;
    const o = await readyOrder('(65) 98888-0104');
    await owner().post('/entregas/batches').send({ courierId: ids.longe, orderIds: [o] }).expect(201);
    await pushes(1);
    expect(await prisma.courierPushDevice.count({ where: { courierId: ids.longe } })).toBe(1);
    answer = 410;
    await http().post(`/public/courier/${tok.longe}/celular/testar`).send({ endpoint: 'https://fcm.googleapis.com/fcm/send/longe' }).expect(400);
    expect(await prisma.courierPushDevice.count({ where: { courierId: ids.longe } })).toBe(0);
    answer = 201;
    await pushes(0);
  });

  it('celular passou para outra pessoa, link trocado, desligado e inativo: param de receber', async () => {
    const count = (k: string) => prisma.courierPushDevice.count({ where: { courierId: ids[k] } });
    await on('medio', perto).expect(200);
    expect([await count('perto'), await count('medio')]).toEqual([0, 1]);
    await http().post(`/public/courier/${tok.medio}/celular/desligar`).send({ endpoint: perto.endpoint }).expect(200);
    expect(await count('medio')).toBe(0);
    await on('medio', perto).expect(200);
    await owner().post(`/entregas/couriers/${ids.medio}/new-link`).expect(200);
    expect(await count('medio')).toBe(0);
    tok.medio = (await prisma.courier.findUniqueOrThrow({ where: { id: ids.medio } })).accessToken;
    await on('medio', perto).expect(200);
    await owner().patch(`/entregas/couriers/${ids.medio}`).send({ active: false }).expect(200);
    await owner().post('/entregas/avisos').send({ kind: 'AVISO', title: 'Depois de sair', body: 'Nada deve chegar.' }).expect(201);
    expect(await pushes(0)).toHaveLength(0);
  });

  it('gorjeta no Pix e acerto avisam só o motoboy da entrega e abrem a carteira', async () => {
    const d = device('carteira');
    // O teste anterior trocou o link deste motoboy.
    const { accessToken } = await prisma.courier.update({ where: { id: ids.medio }, data: { active: true } });
    tok.medio = accessToken;
    await prisma.courierPushDevice.deleteMany({ where: { courierId: ids.medio } });
    await on('medio', d).expect(200);
    await pushes(0);
    const o = await readyOrder('(65) 98888-0909');
    await owner().post('/entregas/batches').send({ courierId: ids.medio, orderIds: [o] }).expect(201);
    await pushes(1);
    await http().post(`/public/courier/${tok.medio}/pickup`).send({ orderIds: [o] }).expect(200);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: o } });
    await http().post(`/public/courier/${tok.medio}/orders/${o}/deliver`).send({ code: order.deliveryCode ?? '0909', receiverName: 'Ana' }).expect(200);
    await http().post(`/public/orders/${order.trackingCode}/tip`).send({ amountCents: 500 }).expect(200);
    await http().post(`/public/orders/${order.trackingCode}/tip/simulate-payment`).expect(200);
    const url = `/entregador/${tok.medio}?aba=carteira`;
    const got = await pushes(1);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ endpoint: d.endpoint, push: { kind: 'TIP', url } });
    expect(got[0].push.title).toMatch(/5,00/);
    expect(JSON.stringify(got[0].push)).not.toMatch(/Cliente Chamada|98888|Rua B/);
    // O mesmo pagamento avisado de novo não repete o aviso.
    await http().post(`/public/orders/${order.trackingCode}/tip/simulate-payment`);
    expect(await pushes(0)).toHaveLength(0);
    const settle = (await owner().get('/entregas/acertos').expect(200)).body;
    const r = settle.couriers.find((c: { courier: { id: string } }) => c.courier.id === ids.medio);
    await owner().post(`/entregas/acertos/${ids.medio}`).send({ cashCents: r.cashCents, netCents: r.netCents, deliveriesCount: r.deliveries.length, cashOpen: settle.cashOpen, payout: 'PIX' }).expect(200);
    expect(await pushes(1)).toEqual([expect.objectContaining({ endpoint: d.endpoint, push: expect.objectContaining({ kind: 'SETTLEMENT', url }) })]);
    await prisma.courierPushDevice.deleteMany({ where: { courierId: ids.medio } });
  });

  it('app com CPF e senha: o aviso abre a loja certa; sair do app corta na hora', async () => {
    const cpf = '71428793860';
    const pin = (await owner().post(`/entregas/couriers/${ids.fora}/app-access`).send({ cpf }).expect(200)).body.tempPin;
    const s = (await http().post('/public/courier-app/login').send({ cpf, pin }).expect(200)).body.session;
    const appPost = (path: string, body: object) => http().post(`/public/courier-app${path}`).set('x-courier-session', s).send(body);
    await appPost('/pin', { currentPin: pin, newPin: '274913' }).expect(200);
    const d = device('app');
    await http().post(`/public/courier-app/couriers/${ids.fora}/celular`).send(d).expect(401);
    await appPost(`/couriers/${ids.fora}/celular`, d).expect(200);
    await appPost(`/couriers/${ids.fora}/celular/testar`, { endpoint: d.endpoint }).expect(200);
    expect((await pushes(1))[0].push.url).toBe(`/entregador/app?loja=${ids.fora}`);
    await appPost('/logout', {}).expect(200);
    await owner().post('/entregas/avisos').send({ kind: 'AVISO', title: 'Depois do sair', body: 'Nada deve chegar.' }).expect(201);
    expect(await pushes(0)).toHaveLength(0);
  });
});
