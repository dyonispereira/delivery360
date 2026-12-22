import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';
process.env.WHATSAPP_FAKE_ENABLED = 'true';
process.env.PUBLIC_API_URL = 'https://loja.delivery360.test/api';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaService } = require('../src/prisma/prisma.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { MarketingService } = require('../src/whatsapp/marketing.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { FakeWhatsapp } = require('../src/whatsapp/whatsapp.provider');

const DAY = 86_400_000;
/** Meio-dia em Brasília (dentro do horário de envio). */
const noonBrt = () => {
  const d = new Date();
  d.setUTCHours(15, 0, 0, 0);
  return d;
};

describe('WhatsApp marketing: campanhas, automações e sair da lista (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let mk: InstanceType<typeof MarketingService>;
  let ownerToken: string;
  let staffToken: string;
  let slug: string;
  let tenantId: string;
  let product: string;
  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    patch: (url: string) => http().patch(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
  });
  const owner = () => as(ownerToken);
  const sent = () => FakeWhatsapp.sent as { instance: string; number: string; text: string }[];
  const order = async (name: string, phone: string, extra: Record<string, unknown> = {}) => {
    const res = await http()
      .post(`/public/stores/${slug}/orders`)
      .send({ type: 'PICKUP', customer: { name, phone, marketingOptIn: true, ...extra }, items: [{ productId: product, quantity: 1 }], paymentMethod: 'CASH_ON_DELIVERY' });
    if (res.status !== 201) throw new Error(JSON.stringify(res.body));
    return prisma.order.findUniqueOrThrow({ where: { trackingCode: res.body.trackingCode } });
  };
  /** Manda tudo o que está na fila (pula a espera entre mensagens). */
  const drain = async (now = noonBrt()) => {
    let total = 0;
    for (let i = 0; i < 20; i++) {
      await prisma.whatsappAccount.updateMany({ where: { tenantId }, data: { marketingNextAt: null } });
      const n = await mk.sendDue(now);
      if (!n) break;
      total += n;
    }
    return total;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    mk = app.get(MarketingService);
    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Pizzaria Recado' })).body.id;
    await admin(http().put(`/admin/tenants/${tenantId}/modules/cardapio`)).send({ active: true });
    for (const [email, role] of [['dono@recado.test', 'OWNER'], ['func@recado.test', 'STAFF']]) {
      await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: role, email, password: 'senha-forte-1', role });
    }
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@recado.test', password: 'senha-forte-1' })).body.accessToken;
    staffToken = (await http().post('/auth/login').send({ email: 'func@recado.test', password: 'senha-forte-1' })).body.accessToken;
    slug = (await owner().get('/cardapio/store')).body.slug;
    await owner().put('/cardapio/store').send({ isOpen: true, minOrderCents: 0, paymentMethods: ['CASH_ON_DELIVERY'] });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Pizzas' })).body.id;
    product = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'Calabresa', priceCents: 4000 })).body.id;
    await owner().post('/cardapio/whatsapp/connect');
    await owner().get('/cardapio/whatsapp');

    await order('Ana Souza', '11911110001');
    await order('Bruno Lima', '11911110002');
    const old = await order('Carla Dias', '11911110003');
    // Carla sumiu: último pedido há 45 dias.
    await prisma.order.update({ where: { id: old.id }, data: { createdAt: new Date(Date.now() - 45 * DAY) } });
  });

  afterAll(async () => {
    await app.close();
  });

  it('só dono e gerente mexem; a prévia conta o público', async () => {
    expect((await as(staffToken).get('/cardapio/whatsapp/marketing/campaigns')).status).toBe(403);
    const all = await owner().post('/cardapio/whatsapp/marketing/preview').send({ message: 'Oi {nome}, novidade na {loja}!', audience: 'ALL' });
    expect(all.status).toBe(200);
    expect(all.body.count).toBe(3);
    expect(all.body.sample).toContain('novidade na Pizzaria Recado');
    const sumidos = await owner().post('/cardapio/whatsapp/marketing/preview').send({ message: 'Oi', audience: 'INACTIVE', days: 30 });
    expect(sumidos.body.count).toBe(1);
  });

  it('campanha com cupom: confere o cupom, manda devagar e só em horário comercial', async () => {
    const semCupom = await owner().post('/cardapio/whatsapp/marketing/campaigns').send({ name: 'Volta', message: 'Oi {nome}! Cupom {cupom}', audience: 'INACTIVE', days: 30, couponCode: 'VOLTA10' });
    expect(semCupom.status).toBe(400);
    await owner().post('/cardapio/coupons').send({ code: 'VOLTA10', type: 'PERCENT', value: 1000 });
    const c = await owner().post('/cardapio/whatsapp/marketing/campaigns').send({ name: 'Volta', message: 'Oi {nome}! Cupom {cupom}: {link}', audience: 'INACTIVE', days: 30, couponCode: 'volta10' });
    expect(c.status).toBe(201);

    const before = sent().length;
    const queued = await owner().post(`/cardapio/whatsapp/marketing/campaigns/${c.body.id}/send`);
    expect(queued.status).toBe(200);
    expect(queued.body).toMatchObject({ status: 'SENDING', total: 1, pending: 1 });
    expect((await owner().post(`/cardapio/whatsapp/marketing/campaigns/${c.body.id}/send`)).status).toBe(400);

    // 23h em Brasília: não manda.
    const night = new Date(noonBrt().getTime() + 11 * 3_600_000);
    expect(await mk.sendDue(night)).toBe(0);

    expect(await drain()).toBe(1);
    const msg = sent().slice(before)[0];
    expect(msg.number).toBe('5511911110003');
    expect(msg.text).toContain('Oi Carla! Cupom VOLTA10: https://loja.delivery360.test/loja/');
    expect(msg.text).toContain('Não quer mais receber? https://loja.delivery360.test/sair/');

    const list = (await owner().get('/cardapio/whatsapp/marketing/campaigns')).body;
    expect(list[0]).toMatchObject({ status: 'DONE', sent: 1 });
  });

  it('o cliente sai da lista pelo link e não recebe mais', async () => {
    const carla = sent().find((s) => s.number === '5511911110003')!;
    const token = carla.text.match(/\/sair\/(\S+)/)![1];
    expect((await http().get(`/public/whatsapp/sair/${token}`)).body).toEqual({ store: 'Pizzaria Recado', optedOut: false });
    expect((await http().get(`/public/whatsapp/sair/${token.slice(0, -2)}xx`)).status).toBe(404);
    expect((await http().post(`/public/whatsapp/sair/${token}`).send({ optOut: true })).body.optedOut).toBe(true);
    const all = await owner().post('/cardapio/whatsapp/marketing/preview').send({ message: 'Oi', audience: 'ALL' });
    expect(all.body.count).toBe(2);
  });

  it('parar a campanha tira da fila o que não saiu', async () => {
    const c = await owner().post('/cardapio/whatsapp/marketing/campaigns').send({ name: 'Todos', message: 'Oi {nome}', audience: 'ALL' });
    await owner().post(`/cardapio/whatsapp/marketing/campaigns/${c.body.id}/send`);
    const stopped = await owner().post(`/cardapio/whatsapp/marketing/campaigns/${c.body.id}/cancel`);
    expect(stopped.body).toMatchObject({ status: 'CANCELLED', skipped: 2, pending: 0 });
    expect(await drain()).toBe(0);
  });

  it('automações: aniversário, cliente sumido e pedido de avaliação', async () => {
    // Aniversário: a loja só pergunta no carrinho com a mensagem ligada.
    expect((await http().get(`/public/stores/${slug}`)).body.store.askBirthday).toBe(false);
    const semCupom = await owner().put('/cardapio/whatsapp/marketing/automations/BIRTHDAY').send({ enabled: true, message: 'Parabéns {nome}! Cupom {cupom}' });
    expect(semCupom.status).toBe(400);
    expect((await owner().put('/cardapio/whatsapp/marketing/automations/BIRTHDAY').send({ enabled: true, message: 'Parabéns {nome}! Cupom {cupom}', couponCode: 'VOLTA10' })).status).toBe(200);
    expect((await http().get(`/public/stores/${slug}`)).body.store.askBirthday).toBe(true);
    const now = noonBrt();
    const brt = new Date(now.getTime() - 3 * 3_600_000);
    const done = await order('Davi Rocha', '11911110004', { birthDay: brt.getUTCDate(), birthMonth: brt.getUTCMonth() + 1 });

    // Avaliação: pedido concluído há 2 horas.
    expect((await owner().put('/cardapio/whatsapp/marketing/automations/FEEDBACK').send({ enabled: true, message: 'Como foi, {nome}? {link}', delayMinutes: 60 })).status).toBe(200);
    for (const s of ['IN_PREPARATION', 'READY', 'COMPLETED']) await owner().patch(`/cardapio/orders/${done.id}/status`).send({ status: s });
    await prisma.orderStatusHistory.updateMany({ where: { orderId: done.id, status: 'COMPLETED' }, data: { createdAt: new Date(now.getTime() - 2 * 3_600_000) } });

    // Sumido: Bruno não pede há 35 dias.
    await prisma.order.updateMany({ where: { tenantId, customerPhone: '11911110002' }, data: { createdAt: new Date(now.getTime() - 35 * DAY) } });
    expect((await owner().put('/cardapio/whatsapp/marketing/automations/WINBACK').send({ enabled: true, message: 'Saudade, {nome}!', days: 30 })).status).toBe(200);

    const queued = await mk.enqueueAutomations(now);
    expect(queued).toBe(3);
    expect(await mk.enqueueAutomations(now)).toBe(0); // não repete
    const before = sent().length;
    expect(await drain(now)).toBe(3);
    const texts = sent().slice(before).map((s) => s.text);
    expect(texts.some((t) => t.startsWith('Parabéns Davi! Cupom VOLTA10'))).toBe(true);
    expect(texts.some((t) => t.startsWith('Como foi, Davi? https://loja.delivery360.test/pedido/'))).toBe(true);
    expect(texts.some((t) => t.startsWith('Saudade, Bruno!'))).toBe(true);

    const autos = (await owner().get('/cardapio/whatsapp/marketing/automations')).body;
    expect(autos.find((a: { kind: string }) => a.kind === 'WINBACK').sent30d).toBe(1);
  });

  describe('campanha que leva mais de 3 dias', () => {
    const big = async (name: string, extra: Record<string, unknown> = {}) => {
      const c = await owner().post('/cardapio/whatsapp/marketing/campaigns').send({ name, message: 'Oi {nome}', audience: 'ALL', ...extra });
      const r = await owner().post(`/cardapio/whatsapp/marketing/campaigns/${c.body.id}/send`);
      expect(r.body.pending).toBeGreaterThanOrEqual(2);
      return c.body.id as string;
    };
    const age = (id: string, days: number) => prisma.whatsappOutbox.updateMany({ where: { campaignId: id }, data: { createdAt: new Date(noonBrt().getTime() - days * DAY) } });
    const find = async (id: string) => (await owner().get('/cardapio/whatsapp/marketing/campaigns')).body.find((c: { id: string }) => c.id === id);

    it('a fila andando continua até o fim; a mensagem automática passa na frente', async () => {
      const id = await big('Grande');
      await age(id, 5);
      // Ontem saíram mensagens desta loja: o WhatsApp está funcionando.
      await prisma.whatsappOutbox.updateMany({ where: { tenantId, status: 'SENT' }, data: { sentAt: new Date(noonBrt().getTime() - DAY) } });
      const customer = await prisma.customer.findFirstOrThrow({ where: { tenantId, marketingConsent: 'GRANTED', marketingOptOut: false } });
      await prisma.whatsappOutbox.create({ data: { tenantId, customerId: customer.id, phone: '5511911110002', text: 'Parabéns!', source: 'BIRTHDAY', dedupeKey: 'teste:aniversario' } });
      const before = sent().length;
      const total = (await find(id)).pending;
      expect(await drain()).toBe(total + 1);
      expect(sent()[before].text).toBe('Parabéns!');
      expect(await find(id)).toMatchObject({ status: 'DONE', sent: total, skipped: 0 });
    });

    it('loja 3 dias sem mandar nada: o resto não sai e a campanha termina', async () => {
      const id = await big('Parada');
      await age(id, 5);
      await prisma.whatsappOutbox.updateMany({ where: { tenantId, status: 'SENT' }, data: { sentAt: new Date(noonBrt().getTime() - 4 * DAY) } });
      expect(await drain()).toBe(0);
      const c = await find(id);
      expect(c).toMatchObject({ status: 'DONE', sent: 0, pending: 0 });
      expect(c.skipped).toBe(c.total);
    });

    it('último da fila saiu da lista: a campanha termina', async () => {
      const id = await big('Saída');
      await prisma.whatsappOutbox.updateMany({ where: { campaignId: id }, data: { status: 'SKIPPED', error: 'Cliente saiu da lista' } });
      await drain();
      expect((await find(id)).status).toBe('DONE');
    });

    it('cupom vencido no meio do envio: o resto não sai', async () => {
      const id = await big('Cupom', { message: 'Oi {nome}, use {cupom}', couponCode: 'VOLTA10' });
      await prisma.coupon.updateMany({ where: { tenantId, code: 'VOLTA10' }, data: { endsAt: new Date(Date.now() - DAY) } });
      expect(await drain()).toBe(0);
      expect(await find(id)).toMatchObject({ status: 'DONE', sent: 0, pending: 0 });
    });
  });
});
