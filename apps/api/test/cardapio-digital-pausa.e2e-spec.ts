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

/** Botão "Abrir / Fechar cardápio digital" da Home: pausa só o site; PDV, telefone, totem e mesa seguem. */
describe('Pausa do cardápio digital (e2e)', () => {
  let app: INestApplication;
  const http = () => request(app.getHttpServer());
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  let tenantId: string;
  let otherTenant: string;
  let slug: string;
  let otherSlug: string;
  const as = (who: string, tenant = () => tenantId) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${tokens[who]}`).set('x-tenant-id', tenant()),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${tokens[who]}`).set('x-tenant-id', tenant()),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${tokens[who]}`).set('x-tenant-id', tenant()),
  });
  const owner = () => as('owner');
  const order = (extra: Record<string, unknown> = {}, s = () => slug, product = () => ids.burger) =>
    http()
      .post(`/public/stores/${s()}/orders`)
      .send({ type: 'PICKUP', customer: { name: 'Clara Dias', phone: '65966665555' }, items: [{ productId: product(), quantity: 1 }], paymentMethod: 'CASH_ON_DELIVERY', ...extra });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Lanche da Pausa' })).body.id;
    otherTenant = (await admin(http().post('/admin/tenants')).send({ name: 'Outra Loja da Pausa' })).body.id;
    for (const t of [tenantId, otherTenant]) {
      for (const m of ['cardapio', 'pdv', 'salao', 'gestao']) await admin(http().put(`/admin/tenants/${t}/modules/${m}`)).send({ active: true });
    }
    for (const [name, email, role, t] of [
      ['Dona Rosa', 'dono@pausa.test', 'OWNER', tenantId],
      ['Gerente Ana', 'gerente@pausa.test', 'MANAGER', tenantId],
      ['Atendente Caio', 'atende@pausa.test', 'STAFF', tenantId],
      ['Dono Outro', 'dono@outra-pausa.test', 'OWNER', otherTenant],
    ]) {
      await admin(http().post(`/admin/tenants/${t}/users`)).send({ name, email, password: 'senha-forte-1', role });
    }
    for (const [k, email] of [['owner', 'dono@pausa.test'], ['manager', 'gerente@pausa.test'], ['staff', 'atende@pausa.test'], ['other', 'dono@outra-pausa.test']]) {
      tokens[k] = (await http().post('/auth/login').send({ email, password: 'senha-forte-1' })).body.accessToken;
    }
    slug = (await owner().get('/cardapio/store')).body.slug;
    await owner().put('/cardapio/store').send({ isOpen: true, minOrderCents: 0, paymentMethods: ['CASH_ON_DELIVERY'], estimatedMinutes: 40 });
    await owner()
      .put('/cardapio/store')
      .send({ schedulingEnabled: true, scheduleOpensAt: '00:00', scheduleClosesAt: '23:30', scheduleLeadMinutes: 60, scheduleMaxDays: 2, scheduleSlotMinutes: 30 });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
    ids.burger = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'X-Pausa', priceCents: 3000 })).body.id;
    ids.zone = (await owner().post('/cardapio/zones').send({ name: 'Centro', feeCents: 500 })).body.id;

    const other = as('other', () => otherTenant);
    otherSlug = (await other.get('/cardapio/store')).body.slug;
    await other.put('/cardapio/store').send({ isOpen: true, minOrderCents: 0, paymentMethods: ['CASH_ON_DELIVERY'] });
    const oc = (await other.post('/cardapio/categories').send({ name: 'Pizzas' })).body.id;
    ids.otherPizza = (await other.post('/cardapio/products').send({ categoryId: oc, name: 'Calabresa', priceCents: 4000 })).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('aberto por padrão: o site recebe pedido e a Home mostra Aberta', async () => {
    const status = await owner().get('/cardapio/store/digital-menu');
    expect(status.body).toMatchObject({ paused: false, state: 'OPEN', open: true });
    const res = await order({ requestKey: 'antes-de-fechar-1' });
    expect(res.status).toBe(201);
    ids.before = res.body.trackingCode;
  });

  it('só dono e gerente fecham; atendente vê o estado mas não muda', async () => {
    expect((await as('staff').get('/cardapio/store/digital-menu')).status).toBe(200);
    expect((await as('staff').put('/cardapio/store/digital-menu').send({ paused: true })).status).toBe(403);
    expect((await owner().put('/cardapio/store/digital-menu').send({ paused: 'sim' })).status).toBe(400);
    expect((await owner().get('/cardapio/store/digital-menu')).body.paused).toBe(false);
  });

  it('fechar pela Home: site mostra o aviso, sem agendamento; entrega, retirada e agendado são recusados', async () => {
    // Carrinho aberto antes de fechar: o cliente já tinha pego um horário de agendamento.
    const slot = (await http().get(`/public/stores/${slug}`)).body.store.schedule.days[1].slots[0];

    const closed = await as('manager').put('/cardapio/store/digital-menu').send({ paused: true });
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({ paused: true, state: 'PAUSED', open: false });
    expect((await owner().get('/cardapio/store/digital-menu')).body.paused).toBe(true);

    const pub = (await http().get(`/public/stores/${slug}`)).body.store;
    expect(pub).toMatchObject({ digitalMenuPaused: true, schedule: null });

    const msg = 'Loja fechada para pedidos pelo cardápio digital.';
    const before = await app.get((await import('../src/prisma/prisma.service')).PrismaService).order.count({ where: { tenantId } });
    for (const res of [
      await order(),
      await order({ type: 'DELIVERY', address: { zoneId: ids.zone, street: 'Rua A', number: '10', neighborhood: 'Centro' } }),
      await order({ scheduledFor: slot }),
      await http().post(`/public/stores/${slug}/quote`).send({ type: 'PICKUP', items: [{ productId: ids.burger, quantity: 1 }] }),
    ]) {
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(msg);
    }
    const after = await app.get((await import('../src/prisma/prisma.service')).PrismaService).order.count({ where: { tenantId } });
    expect(after).toBe(before);

    // A resposta do pedido aceito antes de fechar se perdeu: repetir devolve o mesmo pedido.
    expect((await order({ requestKey: 'antes-de-fechar-1' })).body.trackingCode).toBe(ids.before);
  });

  it('fechado: pedido aceito antes segue no painel; outra loja não é afetada', async () => {
    const board = (await owner().get('/cardapio/orders/board')).body;
    expect(board.some((o: { trackingCode: string }) => o.trackingCode === ids.before)).toBe(true);
    expect((await http().get(`/public/orders/${ids.before}`)).status).toBe(200);
    const other = await order({}, () => otherSlug, () => ids.otherPizza);
    expect(other.status).toBe(201);
    expect((await as('other', () => otherTenant).get('/cardapio/store/digital-menu')).body.paused).toBe(false);
  });

  it('fechado: PDV, pedido por telefone, totem e mesa pelo QR seguem funcionando', async () => {
    await as('staff').post('/cardapio/pdv/caixa/abrir').send({ openingCents: 0 }).expect(201);
    const sale = await as('staff').post('/cardapio/pdv/vendas').send({ items: [{ productId: ids.burger, quantity: 1 }], payments: [{ key: 'PIX', amountCents: 3000 }], kitchen: false, receipt: 'NAO_FISCAL' });
    expect(sale.status).toBe(201);

    const phone = await as('staff')
      .post('/cardapio/pdv/telefone/pedidos')
      .send({ type: 'PICKUP', requestKey: 'fone-pausa-1', customer: { name: 'João', phone: '(65) 99111-0000' }, items: [{ productId: ids.burger, quantity: 1 }], paymentMethod: 'CASH_ON_DELIVERY' });
    expect(phone.status).toBe(201);

    const totem = (await owner().post('/cardapio/pdv/totens').send({ name: 'Totem da entrada' })).body.id;
    const t = await http().post(`/public/stores/${slug}/totem/${totem}/orders`).send({ consumption: 'EAT_IN', payHint: 'CARD', requestKey: 'totem-pausa-1', items: [{ productId: ids.burger, quantity: 1 }] });
    expect(t.status).toBe(201);

    await owner().post('/cardapio/salao/tables/bulk').send({ count: 1 });
    const qr = (await owner().put('/cardapio/salao/qr').send({ enabled: true })).body.tables[0].token;
    // Pedido pelo QR só com a mesa aberta pelo garçom.
    const mesaId = (await owner().get('/cardapio/salao/tables')).body.tables[0].id;
    expect((await owner().post(`/cardapio/salao/tables/${mesaId}/orders`).send({ items: [{ productId: ids.burger, quantity: 1 }] })).status).toBe(201);
    const mesa = await http().post(`/public/mesa/${qr}/orders`).send({ items: [{ productId: ids.burger, quantity: 1 }] });
    expect(mesa.status).toBe(201);
  });

  it('abrir pela Home: volta a receber; fora do horário, o horário continua valendo', async () => {
    const open = await owner().put('/cardapio/store/digital-menu').send({ paused: false });
    expect(open.body).toMatchObject({ paused: false, state: 'OPEN', open: true });
    expect((await order()).status).toBe(201);
    expect((await http().get(`/public/stores/${slug}`)).body.store.schedule.days.length).toBeGreaterThan(0);

    // Loja marcada como fechada na configuração (sem pausa): só agendado, e a Home explica o motivo.
    await owner().put('/cardapio/store').send({ isOpen: false });
    const status = (await owner().get('/cardapio/store/digital-menu')).body;
    expect(status).toMatchObject({ paused: false, state: 'SCHEDULE_ONLY', open: false });
    expect(status.reason).toContain('Fora do horário');
    const res = await order();
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('Escolha um horário');
  });
});
