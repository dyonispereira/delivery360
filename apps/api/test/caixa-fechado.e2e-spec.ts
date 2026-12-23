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

/** Decisão do Talles (23/12/2026): com o caixa fechado, a loja não lança pedido (balcão, telefone, mesa, QR e totem). */
describe('Caixa fechado não recebe pedido na loja (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let tenantId: string;
  let adminToken: string;
  let ownerToken: string;
  let slug: string;
  const ids: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
  const as = (r: request.Test) => r.set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId);
  const items = () => [{ productId: ids.prato, quantity: 1 }];
  const phone = (requestKey: string, paymentMethod = 'CASH_ON_DELIVERY') =>
    as(http().post('/cardapio/pdv/telefone/pedidos')).send({ type: 'PICKUP', requestKey, customer: { name: 'João', phone: '(65) 99111-0000', document: '529.982.247-25' }, items: items(), paymentMethod });
  const sale = (requestKey: string) =>
    as(http().post('/cardapio/pdv/vendas')).send({ items: items(), payments: [{ key: 'PIX', amountCents: 3000 }], kitchen: true, receipt: 'NAO_FISCAL', requestKey });
  const totem = (requestKey: string) =>
    http().post(`/public/stores/${slug}/totem/${ids.totem}/orders`).send({ consumption: 'TAKEAWAY', payHint: 'CASH', requestKey, items: items() });
  const round = (requestKey: string, table = ids.mesa1) => as(http().post(`/cardapio/salao/tables/${table}/orders`)).send({ items: items(), requestKey });
  const qr = (requestKey: string) => http().post(`/public/mesa/${ids.qr1}/orders`).send({ items: items(), requestKey });
  const cashClosed = async () => (await as(http().get('/cardapio/salao/tables'))).body.cashClosed;
  const totemClosed = async () => (await http().get(`/public/stores/${slug}/totem/${ids.totem}`)).body.cashClosed;
  const count = () => prisma.order.count({ where: { tenantId } });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Loja Caixa Fechado' })).body.id;
    for (const m of ['cardapio', 'pdv', 'salao']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Dono', email: 'dono@caixafechado.test', password: 'senha-forte-1', role: 'OWNER' });
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@caixafechado.test', password: 'senha-forte-1' })).body.accessToken;
    slug = (await as(http().get('/cardapio/store'))).body.slug;
    await as(http().put('/cardapio/store')).send({ isOpen: true, minOrderCents: 0, paymentMethods: ['PIX', 'CASH_ON_DELIVERY'] });
    const cat = (await as(http().post('/cardapio/categories')).send({ name: 'Pratos' })).body.id;
    ids.prato = (await as(http().post('/cardapio/products')).send({ categoryId: cat, name: 'Prato feito', priceCents: 3000 })).body.id;
    ids.totem = (await as(http().post('/cardapio/pdv/totens')).send({ name: 'Totem' })).body.id;
    await as(http().post('/cardapio/salao/tables/bulk')).send({ count: 2 });
    await prisma.store.update({ where: { tenantId }, data: { tableQrEnabled: true } });
    const tables = await prisma.diningTable.findMany({ where: { tenantId }, orderBy: { position: 'asc' } });
    Object.assign(ids, { mesa1: tables[0].id, mesa2: tables[1].id, qr1: 'qr-loja-caixa-fechado-1' });
    await prisma.diningTable.update({ where: { id: ids.mesa1 }, data: { qrToken: ids.qr1 } });
  });

  afterAll(async () => {
    await app.close();
  });

  const refusesAll = async (staffMessage: RegExp, tag: string) => {
    const before = await count();
    for (const r of [await sale(`balcao-${tag}-01`), await phone(`fone-${tag}-01`), await phone(`fone-pix-${tag}-01`, 'PIX'), await phone(`fone-fiado-${tag}-01`, 'FIADO'), await round(`mesa-${tag}-01`), await round(`mesa2-${tag}-01`, ids.mesa2)]) {
      expect(r.status).toBe(409);
      expect(r.body.message).toMatch(staffMessage);
    }
    for (const r of [await qr(`qr-${tag}-0001`), await totem(`totem-${tag}-01`)]) {
      expect(r.status).toBe(409);
      expect(r.body.message).toMatch(/não está recebendo pedidos/);
      expect(r.body.message).not.toMatch(/caixa/i);
    }
    expect(await count()).toBe(before);
  };

  it('nunca abriu o caixa: recusa tudo o que é lançado na loja, sem gravar nada', async () => {
    expect(await cashClosed()).toBe(true);
    expect(await totemClosed()).toBe(true);
    await refusesAll(/Abra o caixa/, 'nunca');
    expect(await prisma.tableTab.count({ where: { tenantId } })).toBe(0);
  });

  it('com o caixa de hoje aberto, tudo entra', async () => {
    await as(http().post('/cardapio/pdv/caixa/abrir')).send({ openingCents: 0 }).expect(201);
    expect(await cashClosed()).toBe(false);
    expect(await totemClosed()).toBe(false);
    for (const r of [await sale('balcao-aberto-01'), await phone('fone-aberto-01'), await round('mesa-aberto-01'), await qr('qr-aberto-0001'), await totem('totem-aberto-01')]) expect(r.status).toBe(201);
  });

  it('caixa de outro dia: também não lança pedido', async () => {
    const s = await prisma.cashSession.findUniqueOrThrow({ where: { openKey: tenantId } });
    await prisma.cashSession.update({ where: { id: s.id }, data: { openedAt: new Date(Date.now() - 2 * 86_400_000) } });
    expect(await cashClosed()).toBe(true);
    expect(await totemClosed()).toBe(true);
    expect((await http().get(`/public/mesa/${ids.qr1}`)).body).toMatchObject({ canOrder: false });
    await refusesAll(/O caixa aberto é de/, 'velho');
  });

  it('fechou o caixa: Pix do telefone não pago não vira "pagar no local" (só então iria para a cozinha); com o caixa aberto, vira', async () => {
    await as(http().post('/cardapio/pdv/caixa/fechar')).send({ countedCents: 0 }).expect(201);
    await as(http().post('/cardapio/pdv/caixa/abrir')).send({ openingCents: 0 }).expect(201);
    const pix = await phone('fone-pix-espera-01', 'PIX');
    expect(pix.status).toBe(201);
    await as(http().post('/cardapio/pdv/caixa/fechar')).send({ countedCents: 0 }).expect(201);
    const toSite = () => as(http().post(`/cardapio/pdv/telefone/pedidos/${pix.body.orderId}/pagar-no-local`)).send({ method: 'CASH_ON_DELIVERY' });
    const no = await toSite();
    expect([no.status, no.body.message]).toEqual([409, expect.stringMatching(/Abra o caixa/)]);
    // A cobrança online continua valendo: o cliente ainda pode pagar o Pix.
    expect(await prisma.payment.findFirst({ where: { orderId: pix.body.orderId } })).toMatchObject({ status: 'PENDING' });
    await as(http().post('/cardapio/pdv/caixa/abrir')).send({ openingCents: 0 }).expect(201);
    expect((await toSite()).status).toBe(201);
  });

  it('fechar no mesmo instante: nenhum pedido entra depois do fechamento', async () => {
    for (let i = 0; i < 6; i++) {
      const wait = new Promise((ok) => setTimeout(ok, i * 15));
      const [closed, ...rounds] = await Promise.all([
        wait.then(() => as(http().post('/cardapio/pdv/caixa/fechar')).send({ countedCents: 0 })),
        ...Array.from({ length: 4 }, (_, n) => round(`corrida-${i}-${n}-01`, n % 2 ? ids.mesa1 : ids.mesa2)),
      ]);
      expect(closed.status).toBe(201);
      const session = await prisma.cashSession.findFirstOrThrow({ where: { tenantId }, orderBy: { openedAt: 'desc' } });
      for (const r of rounds) {
        expect([201, 409]).toContain(r.status);
        if (r.status === 201) expect((await prisma.order.findUniqueOrThrow({ where: { id: r.body.orderId } })).createdAt.getTime()).toBeLessThanOrEqual(session.closedAt!.getTime() + 5);
      }
      await as(http().post('/cardapio/pdv/caixa/abrir')).send({ openingCents: 0 }).expect(201);
    }
  });

  it('fechou o caixa: para de receber, e repetir um pedido já aceito devolve o mesmo', async () => {
    await as(http().post('/cardapio/pdv/caixa/fechar')).send({ countedCents: 0 }).expect(201);
    await refusesAll(/Abra o caixa/, 'fechou');
    const before = await count();
    for (const r of [await phone('fone-aberto-01'), await round('mesa-aberto-01'), await totem('totem-aberto-01')]) expect(r.status).toBe(201);
    expect(await count()).toBe(before);
  });

  it('loja fechada, com o caixa aberto: nada entra, nem agendado; mesa já aberta segue com o garçom e os apps seguem', async () => {
    const open = (isOpen: boolean) => as(http().put('/cardapio/store')).send({ isOpen }).expect(200);
    const site = (extra = {}) =>
      http().post(`/public/stores/${slug}/orders`).send({ type: 'PICKUP', customer: { name: 'Ana', phone: '(11) 98765-4321' }, items: items(), paymentMethod: 'CASH_ON_DELIVERY', ...extra });
    await as(http().post('/cardapio/pdv/caixa/abrir')).send({ openingCents: 0 }).expect(201);
    await as(http().put('/cardapio/store')).send({ schedulingEnabled: true, scheduleOpensAt: '00:00', scheduleClosesAt: '23:30' }).expect(200);
    const slot = (await http().get(`/public/stores/${slug}`)).body.store.schedule.days.at(-1).slots[0];
    // Pix cobrado no balcão com a loja aberta: a venda do cliente que já pagou fecha depois.
    const charge = await as(http().post('/cardapio/pdv/pix')).send({ amountCents: 3000, document: '529.982.247-25' });
    await as(http().post(`/cardapio/pdv/pix/${charge.body.id}/simular`)).expect(201);
    ids.mesa3 = (await as(http().post('/cardapio/salao/tables')).send({ name: 'Mesa livre' })).body.id;

    await open(false);
    expect((await as(http().get('/cardapio/salao/tables'))).body.storeClosed).toBe(true);
    expect((await as(http().get('/cardapio/pdv/caixa'))).body.storeClosed).toBe(true);
    expect((await http().get(`/public/mesa/${ids.qr1}`)).body).toMatchObject({ canOrder: false, storeClosed: true });
    expect((await http().get(`/public/stores/${slug}/totem/${ids.totem}`)).body.storeClosed).toBe(true);
    const before = await count();
    const refused = [
      await site(), await site({ scheduledFor: slot }), await totem('totem-loja-fechada'), await qr('qr-loja-fechada-1'),
      await phone('fone-loja-fechada-1'), await phone('fone-loja-fechada-2', 'PIX'), await sale('balcao-loja-fechada'), await round('mesa-loja-fechada', ids.mesa3),
      await as(http().post('/cardapio/pdv/pix')).send({ amountCents: 3000, document: '529.982.247-25' }),
    ];
    for (const r of refused) {
      expect([400, 409]).toContain(r.status);
      expect(r.body.message).toMatch(/loja está fechada/);
    }
    expect(await count()).toBe(before);

    expect((await round('mesa-aberta-loja-fechada')).status).toBe(201);
    expect((await as(http().post('/cardapio/pdv/vendas')).send({ items: items(), payments: [{ key: 'PIX', amountCents: 3000 }], pixChargeIds: [charge.body.id], kitchen: true, receipt: 'NAO_FISCAL', requestKey: 'balcao-pix-ja-pago' })).status).toBe(201);
    const ifood = await as(http().post('/cardapio/canais/pedidos')).send({ channel: 'IFOOD', externalId: 'ifood-loja-fechada', type: 'PICKUP', customer: { name: 'Cliente do app', phone: '0800 000 0000' }, items: [{ name: 'Prato feito', quantity: 1, unitPriceCents: 3000 }], paymentMethod: 'APP_ONLINE' });
    expect(ifood.status).toBe(200);

    await open(true);
    for (const r of [await site(), await totem('totem-reabriu-001'), await phone('fone-reabriu-001'), await sale('balcao-reabriu-001'), await round('mesa-reabriu-001', ids.mesa3)]) expect(r.status).toBe(201);
  });

  it('loja sem o PDV contratado não tem caixa para abrir: o salão segue lançando', async () => {
    await admin(http().put(`/admin/tenants/${tenantId}/modules/pdv`)).send({ active: false });
    expect(await cashClosed()).toBe(false);
    expect((await round('mesa-sem-pdv-01')).status).toBe(201);
    expect((await qr('qr-sem-pdv-0001')).status).toBe(201);
  });
});
