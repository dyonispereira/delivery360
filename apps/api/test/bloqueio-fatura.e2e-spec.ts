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
const { ChannelHubService } = require('../src/cardapio/channel-hub.service');

/** Decisão do Talles (22/12/2026): loja bloqueada por fatura em atraso não recebe nenhum pedido novo. */
describe('Loja bloqueada por fatura em atraso (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let tenantId: string;
  let ownerToken: string;
  let slug: string;
  const ids: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const owner = () => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
  });
  const items = () => [{ productId: ids.prato, quantity: 1 }];
  const site = (requestKey: string) =>
    http().post(`/public/stores/${slug}/orders`).send({ type: 'PICKUP', requestKey, customer: { name: 'Ana', phone: '(11) 98765-4321' }, items: items(), paymentMethod: 'CASH_ON_DELIVERY' });
  const phone = (requestKey: string) =>
    owner().post('/cardapio/pdv/telefone/pedidos').send({ type: 'PICKUP', requestKey, customer: { name: 'João', phone: '(65) 99111-0000' }, items: items(), paymentMethod: 'CASH_ON_DELIVERY' });
  const sale = (requestKey: string, extra: Record<string, unknown> = {}) =>
    owner().post('/cardapio/pdv/vendas').send({ items: items(), payments: [{ key: 'PIX', amountCents: 3000 }], kitchen: true, receipt: 'NAO_FISCAL', requestKey, ...extra });
  const totem = (requestKey: string) =>
    http().post(`/public/stores/${slug}/totem/${ids.totem}/orders`).send({ consumption: 'TAKEAWAY', payHint: 'CASH', requestKey, items: items() });
  const round = (table: string) => owner().post(`/cardapio/salao/tables/${table}/orders`).send({ items: items(), people: 2 });
  const qr = (token: string) => http().post(`/public/mesa/${token}/orders`).send({ items: items() });
  const appOrder = (channel: string, externalId: string) =>
    owner().post('/cardapio/canais/pedidos').send({ channel, externalId, type: 'PICKUP', customer: { name: 'Cliente do app', phone: '0800 000 0000' }, items: [{ name: 'Prato feito', quantity: 1, unitPriceCents: 3000 }], paymentMethod: 'APP_ONLINE' });
  const pix = () => owner().post('/cardapio/pdv/pix').send({ amountCents: 3000, document: '529.982.247-25' });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Loja Devedora' })).body.id;
    for (const m of ['cardapio', 'pdv', 'salao']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Dono', email: 'dono@devedora.test', password: 'senha-forte-1', role: 'OWNER' });
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@devedora.test', password: 'senha-forte-1' })).body.accessToken;
    slug = (await owner().get('/cardapio/store')).body.slug;
    await owner().put('/cardapio/store').send({ isOpen: true, minOrderCents: 0, paymentMethods: ['PIX', 'CASH_ON_DELIVERY'] });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Pratos' })).body.id;
    ids.prato = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'Prato feito', priceCents: 3000 })).body.id;
    ids.totem = (await owner().post('/cardapio/pdv/totens').send({ name: 'Totem' })).body.id;
    await prisma.channelMerchant.create({ data: { tenantId, channel: 'IFOOD', merchantId: 'loja-devedora' } });
    await owner().post('/cardapio/salao/tables/bulk').send({ count: 2 });
    await prisma.store.update({ where: { tenantId }, data: { tableQrEnabled: true } });
    const tables = await prisma.diningTable.findMany({ where: { tenantId }, orderBy: { position: 'asc' } });
    Object.assign(ids, { mesa1: tables[0].id, mesa2: tables[1].id, qr1: 'qr-loja-devedora-mesa-1' });
    await prisma.diningTable.update({ where: { id: ids.mesa1 }, data: { qrToken: ids.qr1 } });
    await owner().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 0 }).expect(201);
  });

  afterAll(async () => {
    await prisma.platformSettings.deleteMany();
    await app.close();
  });

  it('antes do bloqueio, todos os canais recebem', async () => {
    expect((await site('site-antes-0001')).status).toBe(201);
    const p = await phone('fone-antes-0001');
    expect(p.status).toBe(201);
    ids.phone = p.body.orderId;
    expect((await sale('balcao-antes-0001')).status).toBe(201);
    const t = await totem('totem-antes-0001');
    expect(t.status).toBe(201);
    ids.totemOrder = (await prisma.order.findFirstOrThrow({ where: { tenantId, totemId: ids.totem } })).id;
    const r = await round(ids.mesa1);
    expect(r.status).toBe(201);
    ids.tab = r.body.tab.id;
    expect((await qr(ids.qr1)).status).toBe(201);
    expect((await appOrder('IFOOD', 'ifood-antes-1')).status).toBe(200);
    const c = await pix();
    expect(c.status).toBe(201);
    ids.pix = c.body.id;
    await owner().post(`/cardapio/pdv/pix/${ids.pix}/simular`).expect(201);
  });

  it('bloqueada: recusa site, telefone, balcão, totem, mesa e QR, sem gravar nada', async () => {
    await prisma.commissionInvoice.create({ data: { tenantId, month: '2026-10', salesCount: 0, salesCents: 0, amountCents: 9990, bps: 0, fixedCents: 0, dueDate: new Date(Date.now() - 20 * 86_400_000) } });
    const settings = { blockOnOverdue: true, blockAfterDays: 10 };
    await prisma.platformSettings.upsert({ where: { id: 'default' }, update: settings, create: { id: 'default', ...settings } });
    const before = await prisma.order.count({ where: { tenantId } });

    for (const r of [await site('site-depois-0001'), await totem('totem-depois-0001'), await qr(ids.qr1)]) {
      expect(r.status).toBe(400);
      // O cliente não fica sabendo da dívida da loja.
      expect(r.body.message).toMatch(/não está recebendo pedidos/);
      expect(r.body.message).not.toMatch(/fatura/i);
    }
    for (const r of [await phone('fone-depois-0001'), await sale('balcao-depois-0001'), await round(ids.mesa1), await round(ids.mesa2), await pix()]) {
      expect(r.status).toBe(400);
      expect(r.body.message).toMatch(/fatura da Restora360 em atraso/);
    }
    const machine = await owner().post('/cardapio/pdv/maquininha/cobrancas').send({ machineId: '00000000-0000-4000-8000-000000000000', amountCents: 3000, kind: 'DEBIT' });
    expect(machine.status).toBe(400);
    expect(machine.body.message).toMatch(/fatura da Restora360 em atraso/);
    expect(await prisma.order.count({ where: { tenantId } })).toBe(before);
  });

  it('bloqueada: o cardápio digital já aparece fechado para o cliente e para o dono', async () => {
    expect((await http().get(`/public/stores/${slug}`)).body.store.digitalMenuPaused).toBe(true);
    expect((await owner().get('/cardapio/store/digital-menu')).body).toMatchObject({ open: false, state: 'OVERDUE' });
  });

  it('bloqueada: quem já estava sendo atendido termina', async () => {
    // Repetir um pedido aceito antes devolve o mesmo.
    expect((await site('site-antes-0001')).status).toBe(201);
    expect((await phone('fone-antes-0001')).body.orderId).toBe(ids.phone);
    expect((await sale('balcao-antes-0001')).status).toBe(201);
    // Pix na tela para receber o pedido do totem que já existia.
    const totemPix = await owner().post('/cardapio/pdv/pix').send({ amountCents: 3000, document: '529.982.247-25', totemOrderId: ids.totemOrder });
    expect(totemPix.status).toBe(201);
    await owner().post(`/cardapio/pdv/pix/${totemPix.body.id}/cancelar`).send({});
    // Recebe o telefone, o totem e a mesa que já estavam abertos.
    expect((await owner().post(`/cardapio/pdv/telefone/pedidos/${ids.phone}/receber`).send({ payments: [{ key: 'CASH', amountCents: 3000 }], receipt: 'NAO_FISCAL' })).status).toBe(201);
    expect((await owner().post(`/cardapio/pdv/totem/pedidos/${ids.totemOrder}/receber`).send({ payments: [{ key: 'CASH', amountCents: 3000 }], receipt: 'NAO_FISCAL' })).status).toBe(201);
    const tab = (await owner().get(`/cardapio/salao/tables/${ids.mesa1}/tab`)).body;
    expect((await owner().post(`/cardapio/salao/tabs/${ids.tab}/payments`).send({ method: 'CASH_ON_DELIVERY', amountCents: tab.remainingCents })).status).toBe(201);
    expect((await owner().post(`/cardapio/salao/tabs/${ids.tab}/close`).send({ kitchen: 'FINISH' })).status).toBe(201);
    // Pix que o cliente já pagou antes do bloqueio: a venda dele fecha.
    expect((await sale('balcao-pix-pago-0001', { pixChargeIds: [ids.pix] })).status).toBe(201);
  });

  it('bloqueada: pedido novo de app também não entra; fica anotado e entra depois da fatura paga', async () => {
    // Pela entrada direta, nos três apps.
    for (const channel of ['IFOOD', 'FOOD99', 'KEETA']) {
      const r = await appOrder(channel, `${channel}-bloq-1`);
      expect(r.status).toBe(400);
      expect(r.body.message).toMatch(/fatura da Restora360 em atraso/);
    }
    // Pedido que entrou antes do bloqueio e veio de novo: devolve o mesmo.
    expect((await appOrder('IFOOD', 'ifood-antes-1')).body.duplicated).toBe(true);
    // Pela integração: o evento é recebido (o app não fica reenviando), sem criar pedido, com o motivo para o dono.
    const r = await app.get(ChannelHubService).ingestIfood({
      id: 'ev-bloq-1', fullCode: 'PLACED', orderId: 'ifood-hub-1', merchantId: 'loja-devedora',
      order: { id: 'ifood-hub-1', displayId: '7001', orderType: 'TAKEOUT', customer: { name: 'Bia' }, items: [{ name: 'Prato feito', quantity: 1, unitPrice: 30 }], total: { subTotal: 30, deliveryFee: 0, benefits: 0, orderAmount: 30 }, payments: { methods: [{ method: 'CREDIT', type: 'ONLINE', value: 30 }] } },
    });
    expect(r.status).toBe('FAILED');
    expect(r.error).toMatch(/^Pedidos bloqueados: há fatura da Restora360 em atraso/);
    ids.event = r.id;
    expect((await app.get(ChannelHubService).reprocess(tenantId, ids.event)).status).toBe('FAILED');
    expect(await prisma.order.count({ where: { tenantId, channel: { not: 'LOJA' } } })).toBe(1);
  });

  it('fatura paga: volta a receber na hora', async () => {
    await prisma.commissionInvoice.updateMany({ where: { tenantId }, data: { status: 'PAID', paidAt: new Date() } });
    expect((await phone('fone-pago-0001')).status).toBe(201);
    expect((await sale('balcao-pago-0001')).status).toBe(201);
    expect((await round(ids.mesa2)).status).toBe(201);
    expect((await site('site-pago-0001')).status).toBe(201);
    expect((await appOrder('IFOOD', 'ifood-pago-1')).status).toBe(200);
    expect((await app.get(ChannelHubService).reprocess(tenantId, ids.event)).status).toBe('PROCESSED');
  });
});
