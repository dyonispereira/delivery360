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
const { WhatsappService } = require('../src/whatsapp/whatsapp.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { FakeWhatsapp } = require('../src/whatsapp/whatsapp.provider');

/** Meio-dia em Brasília (dentro do horário de envio). */
const noonBrt = () => {
  const d = new Date();
  d.setUTCHours(15, 0, 0, 0);
  return d;
};

describe('Cadastro do cliente no cardápio e autorização de ofertas (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let mk: InstanceType<typeof MarketingService>;
  let wa: InstanceType<typeof WhatsappService>;
  let adminToken: string;
  const http = () => request(app.getHttpServer());
  const sent = () => FakeWhatsapp.sent as { instance: string; number: string; text: string }[];

  interface Shop {
    tenantId: string;
    slug: string;
    product: string;
    token: string;
  }
  let a: Shop;
  let b: Shop;
  const as = (s: Shop) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${s.token}`).set('x-tenant-id', s.tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${s.token}`).set('x-tenant-id', s.tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${s.token}`).set('x-tenant-id', s.tenantId),
  });

  async function shop(name: string, email: string): Promise<Shop> {
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    const tenantId = (await admin(http().post('/admin/tenants')).send({ name })).body.id;
    await admin(http().put(`/admin/tenants/${tenantId}/modules/cardapio`)).send({ active: true });
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Dono', email, password: 'senha-forte-1', role: 'OWNER' });
    const token = (await http().post('/auth/login').send({ email, password: 'senha-forte-1' })).body.accessToken;
    const s = { tenantId, token, slug: '', product: '' };
    s.slug = (await as(s).get('/cardapio/store')).body.slug;
    await as(s).put('/cardapio/store').send({ isOpen: true, minOrderCents: 0, paymentMethods: ['CASH_ON_DELIVERY'] });
    const cat = (await as(s).post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
    s.product = (await as(s).post('/cardapio/products').send({ categoryId: cat, name: 'X-Burger', priceCents: 3000 })).body.id;
    await as(s).post('/cardapio/whatsapp/connect');
    await as(s).get('/cardapio/whatsapp');
    return s;
  }

  const order = (s: Shop, customer: Record<string, unknown>) =>
    http()
      .post(`/public/stores/${s.slug}/orders`)
      .send({ type: 'PICKUP', customer, items: [{ productId: s.product, quantity: 1 }], paymentMethod: 'CASH_ON_DELIVERY' });

  /** Pede o código, lê no WhatsApp de mentira e confirma. Devolve a chave do cliente. */
  async function confirm(s: Shop, phone: string) {
    const r = await http().post(`/public/stores/${s.slug}/cliente/codigo`).send({ phone });
    expect(r.status).toBe(200);
    const code = sent().at(-1)!.text.match(/\*(\d{6})\*/)![1];
    const v = await http().post(`/public/stores/${s.slug}/cliente/entrar`).send({ phone, code });
    expect(v.status).toBe(200);
    return v.body as { token: string; profile: Record<string, unknown> };
  }
  const customer = (s: Shop, phone: string) => prisma.customer.findUnique({ where: { tenantId_phone: { tenantId: s.tenantId, phone } } });
  const preview = (s: Shop, audience = 'ALL') => as(s).post('/cardapio/whatsapp/marketing/preview').send({ message: 'Oi {nome}', audience });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    mk = app.get(MarketingService);
    wa = app.get(WhatsappService);
    adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    a = await shop('Lanchonete Alfa', 'dono@alfa.test');
    b = await shop('Lanchonete Beta', 'dono@beta.test');
  });

  afterAll(async () => {
    await app.close();
  });

  it('navega sem cadastro: o cardápio abre sem telefone', async () => {
    const r = await http().get(`/public/stores/${a.slug}`);
    expect(r.status).toBe(200);
    expect((await http().get(`/public/stores/${a.slug}/cliente`)).status).toBe(401);
  });

  it('cadastro pelo convite, sem pedido: confirma o WhatsApp e autoriza ofertas', async () => {
    const { token, profile } = await confirm(a, '(65) 99999-0001');
    expect(profile).toMatchObject({ phone: '65999990001', registered: false, marketing: null });
    const saved = await http()
      .put(`/public/stores/${a.slug}/cliente`)
      .set('x-customer-token', token)
      .send({ name: 'Ana Convite', birthDay: 29, birthMonth: 2, marketingOptIn: true, source: 'CONVITE' });
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ registered: true, name: 'Ana Convite', birthDay: 29, birthMonth: 2, marketing: 'GRANTED' });
    const c = await customer(a, '65999990001');
    expect(c).toMatchObject({ marketingConsent: 'GRANTED', marketingConsentSource: 'CONVITE', marketingConsentVersion: '2026-12-09' });
    expect(await prisma.customerConsentLog.count({ where: { customerId: c!.id } })).toBe(1);
    // Ainda sem pedido, já entra em "todos" (não em ativos).
    expect((await preview(a)).body.count).toBe(1);
    expect((await preview(a, 'ACTIVE')).body.count).toBe(0);
  });

  it('código errado, vencido ou pedido demais não entra', async () => {
    const phone = '65999990009';
    await http().post(`/public/stores/${a.slug}/cliente/codigo`).send({ phone });
    const code = sent().at(-1)!.text.match(/\*(\d{6})\*/)![1];
    const wrong = code === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) expect((await http().post(`/public/stores/${a.slug}/cliente/entrar`).send({ phone, code: wrong })).status).toBe(400);
    // Depois de 5 tentativas, nem o certo passa.
    expect((await http().post(`/public/stores/${a.slug}/cliente/entrar`).send({ phone, code })).status).toBe(400);
    await http().post(`/public/stores/${a.slug}/cliente/codigo`).send({ phone });
    await http().post(`/public/stores/${a.slug}/cliente/codigo`).send({ phone });
    const tooMany = await http().post(`/public/stores/${a.slug}/cliente/codigo`).send({ phone });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.message).toContain('muitos códigos');
    // Chave inventada não abre o cadastro.
    expect((await http().get(`/public/stores/${a.slug}/cliente`).set('x-customer-token', 'abc.def')).status).toBe(401);
  });

  it('aniversário: data que não existe é recusada; 29/02 vale', async () => {
    const bad = await order(a, { name: 'Bia', phone: '65999990002', birthDay: 31, birthMonth: 4 });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toContain('não existe');
    expect(await customer(a, '65999990002')).toBeNull();
    const ok = await order(a, { name: 'Bia', phone: '65999990002', birthDay: 29, birthMonth: 2 });
    expect(ok.status).toBe(201);
    expect(await customer(a, '65999990002')).toMatchObject({ birthDay: 29, birthMonth: 2, marketingConsent: null });
  });

  it('primeiro pedido sem autorização: recebe os avisos do pedido e fica fora das campanhas', async () => {
    const r = await order(a, { name: 'Caio Sem Oferta', phone: '65999990003' });
    expect(r.status).toBe(201);
    expect(r.body.preferencesPending).toBe(false);
    const o = await prisma.order.findUniqueOrThrow({ where: { trackingCode: r.body.trackingCode } });
    const before = sent().length;
    await http().patch(`/cardapio/orders/${o.id}/status`).set('Authorization', `Bearer ${a.token}`).set('x-tenant-id', a.tenantId).send({ status: 'IN_PREPARATION' });
    await wa.processPending();
    expect(sent().slice(before).some((m) => m.number === '5565999990003')).toBe(true);
    // Público: Ana (convite). Bia e Caio não autorizaram.
    expect((await preview(a)).body.count).toBe(1);
  });

  it('primeiro pedido com autorização; volta com o mesmo número sem duplicar e sem mudar o cadastro de quem não confirmou', async () => {
    const first = await order(a, { name: 'Davi', phone: '65 99999-0004', marketingOptIn: true, birthDay: 10, birthMonth: 10 });
    expect(first.status).toBe(201);
    expect(await customer(a, '65999990004')).toMatchObject({ name: 'Davi', marketingConsent: 'GRANTED', marketingConsentSource: 'CHECKOUT', birthDay: 10 });

    // Outra pessoa digita o número do Davi: o pedido sai, mas o cadastro não muda.
    const other = await order(a, { name: 'Intruso', phone: '+55 65 99999-0004', marketingOptIn: false, birthDay: 1, birthMonth: 1 });
    expect(other.status).toBe(201);
    expect(other.body.preferencesPending).toBe(true);
    expect(await customer(a, '65999990004')).toMatchObject({ name: 'Davi', marketingConsent: 'GRANTED', birthDay: 10 });
    expect(await prisma.customer.count({ where: { tenantId: a.tenantId, phone: '65999990004' } })).toBe(1);

    // Não tocou na opção: mantém a escolha anterior.
    await order(a, { name: 'Davi', phone: '65999990004' });
    expect((await customer(a, '65999990004'))!.marketingConsent).toBe('GRANTED');
  });

  it('cliente que já existe muda as preferências só com o WhatsApp confirmado', async () => {
    const { token, profile } = await confirm(a, '65999990003');
    expect(profile).toMatchObject({ registered: true, name: 'Caio Sem Oferta', marketing: null });
    const r = await order(a, { name: 'Caio', phone: '65999990003', marketingOptIn: true, token });
    expect(r.body.preferencesPending).toBe(false);
    expect(await customer(a, '65999990003')).toMatchObject({ name: 'Caio', marketingConsent: 'GRANTED' });
  });

  it('dois pedidos ao mesmo tempo do mesmo número novo criam um cliente só', async () => {
    const both = await Promise.all([
      order(a, { name: 'Eva', phone: '65999990005', marketingOptIn: true }),
      order(a, { name: 'Eva', phone: '65999990005', marketingOptIn: true }),
    ]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(await prisma.customer.count({ where: { tenantId: a.tenantId, phone: '65999990005' } })).toBe(1);
  });

  it('aniversário sem autorização não recebe; com autorização recebe uma vez só', async () => {
    const now = noonBrt();
    const brt = new Date(now.getTime() - 3 * 3_600_000);
    const today = { birthDay: brt.getUTCDate(), birthMonth: brt.getUTCMonth() + 1 };
    await order(a, { name: 'Fabi Sem', phone: '65999990006', ...today });
    await order(a, { name: 'Gil Com', phone: '65999990007', marketingOptIn: true, ...today });
    await as(a).post('/cardapio/coupons').send({ code: 'NIVER10', type: 'PERCENT', value: 1000 });
    expect((await as(a).put('/cardapio/whatsapp/marketing/automations/BIRTHDAY').send({ enabled: true, message: 'Parabéns {nome}! {cupom}', couponCode: 'NIVER10' })).status).toBe(200);
    const rows = await mk.enqueueAutomations(now);
    expect(rows).toBe(1);
    expect(await mk.enqueueAutomations(now)).toBe(0);
    const queued = await prisma.whatsappOutbox.findMany({ where: { tenantId: a.tenantId, source: 'BIRTHDAY' }, include: { customer: true } });
    expect(queued.map((q: { customer: { name: string } }) => q.customer.name)).toEqual(['Gil Com']);
    await as(a).put('/cardapio/whatsapp/marketing/automations/BIRTHDAY').send({ enabled: false, message: 'Parabéns {nome}! {cupom}', couponCode: 'NIVER10' });
    await prisma.whatsappOutbox.updateMany({ where: { tenantId: a.tenantId, source: 'BIRTHDAY' }, data: { status: 'SKIPPED' } });
  });

  it('cupom vencido trava a campanha', async () => {
    await as(a).post('/cardapio/coupons').send({ code: 'VELHO', type: 'PERCENT', value: 1000, endsAt: new Date(Date.now() - 86_400_000).toISOString() });
    const r = await as(a).post('/cardapio/whatsapp/marketing/campaigns').send({ name: 'Velho', message: 'Oi {nome} {cupom}', audience: 'ALL', couponCode: 'VELHO' });
    expect(r.status).toBe(400);
  });

  it('descadastro depois de entrar na fila: a oferta não sai, os avisos do pedido continuam', async () => {
    const c = await as(a).post('/cardapio/whatsapp/marketing/campaigns').send({ name: 'Novidade', message: 'Oi {nome}, novidade!', audience: 'ALL' });
    const q = await as(a).post(`/cardapio/whatsapp/marketing/campaigns/${c.body.id}/send`);
    expect(q.status).toBe(200);
    const queuedTo = (await prisma.whatsappOutbox.findMany({ where: { campaignId: c.body.id } })).map((r: { phone: string }) => r.phone).sort();
    // Ana (convite), Caio (confirmou), Davi, Eva, Gil.
    expect(queuedTo).toEqual(['5565999990001', '5565999990003', '5565999990004', '5565999990005', '5565999990007']);

    // Ana revoga pelo próprio cadastro: sai da fila na hora.
    const { token } = await confirm(a, '65999990001');
    const off = await http().put(`/public/stores/${a.slug}/cliente`).set('x-customer-token', token).send({ name: 'Ana Convite', marketingOptIn: false, source: 'PERFIL' });
    expect(off.body.marketing).toBe('REVOKED');
    // Davi sai pelo link "não quero mais receber".
    const daviId = (await customer(a, '65999990004'))!.id;
    const link = (await prisma.whatsappOutbox.findFirstOrThrow({ where: { campaignId: c.body.id, customerId: daviId } })).text.match(/\/sair\/(\S+)/)![1];
    expect((await http().post(`/public/whatsapp/sair/${link}`).send({ optOut: true })).body.optedOut).toBe(true);
    // Eva perde a autorização sem passar pela fila (ex.: mudança direta): confere antes de mandar.
    await prisma.customer.updateMany({ where: { tenantId: a.tenantId, phone: '65999990005' }, data: { marketingConsent: 'REVOKED' } });

    const before = sent().length;
    for (let i = 0; i < 10; i++) {
      await prisma.whatsappAccount.updateMany({ where: { tenantId: a.tenantId }, data: { marketingNextAt: null } });
      await mk.sendDue(noonBrt());
    }
    const got = sent().slice(before).filter((m) => m.text.includes('novidade!')).map((m) => m.number).sort();
    expect(got).toEqual(['5565999990003', '5565999990007']);
    const rows = await prisma.whatsappOutbox.findMany({ where: { campaignId: c.body.id, status: 'SKIPPED' } });
    expect(rows).toHaveLength(3);
    expect((await prisma.whatsappCampaign.findUniqueOrThrow({ where: { id: c.body.id } })).status).toBe('DONE');
    expect(await customer(a, '65999990004')).toMatchObject({ marketingConsent: 'REVOKED', marketingOptOut: true });

    // Davi volta a receber só com ação explícita (marcar a opção).
    await order(a, { name: 'Davi', phone: '65999990004' });
    expect((await customer(a, '65999990004'))!.marketingConsent).toBe('REVOKED');
    const { token: dt } = await confirm(a, '65999990004');
    await order(a, { name: 'Davi', phone: '65999990004', marketingOptIn: true, token: dt });
    expect(await customer(a, '65999990004')).toMatchObject({ marketingConsent: 'GRANTED', marketingOptOut: false });

    // Resumo do painel, sem nomes nem telefones.
    const summary = (await as(a).get('/cardapio/whatsapp/marketing/consent')).body;
    expect(summary).toMatchObject({ granted: 3, revoked: 2, fromInvite: 0 });
    expect(JSON.stringify(summary)).not.toContain('6599999');
  });

  it('um número de uma loja não abre nem muda o cadastro de outra', async () => {
    const { token } = await confirm(a, '65999990007');
    expect((await http().get(`/public/stores/${b.slug}/cliente`).set('x-customer-token', token)).status).toBe(401);
    expect((await http().put(`/public/stores/${b.slug}/cliente`).set('x-customer-token', token).send({ name: 'Xavier', marketingOptIn: true, source: 'PERFIL' })).status).toBe(401);
    const r = await order(b, { name: 'Gil na Beta', phone: '65999990007', token });
    expect(r.status).toBe(201);
    // Na Beta é um cliente novo: sem a autorização nem o aniversário da Alfa.
    expect(await customer(b, '65999990007')).toMatchObject({ name: 'Gil na Beta', marketingConsent: null, birthDay: null });
    const beta = await confirm(b, '65999990007');
    expect(beta.profile).toMatchObject({ registered: true, marketing: null, birthDay: null });
    expect((await preview(b)).body.count).toBe(0);
    expect((await as(b).get('/cardapio/whatsapp/marketing/consent')).body.granted).toBe(0);
  });
});
