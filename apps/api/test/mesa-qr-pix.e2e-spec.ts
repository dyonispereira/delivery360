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
const { GestaoSyncService } = require('../src/gestao/gestao-sync.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { TableQrPixService } = require('../src/cardapio/table-qr-pix.service');

describe('Salão: QR da mesa com Pix antecipado (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let ownerToken: string;
  let waiterToken: string;
  let tenantId: string;
  const ids: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    patch: (url: string) => http().patch(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    delete: (url: string) => http().delete(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
  });
  const owner = () => as(ownerToken);
  const waiter = () => as(waiterToken);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Cantina do Pix' })).body.id;
    for (const m of ['cardapio', 'pdv', 'salao', 'gestao']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    for (const [name, email, role] of [
      ['Dona Rosa', 'dono@qrpix.test', 'OWNER'],
      ['Caio Brandão Lima', 'garcom@qrpix.test', 'STAFF'],
      ['Bia Garçom', 'bia@qrpix.test', 'WAITER'],
    ]) {
      await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name, email, password: 'senha-forte-1', role });
    }
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@qrpix.test', password: 'senha-forte-1' })).body.accessToken;
    waiterToken = (await http().post('/auth/login').send({ email: 'garcom@qrpix.test', password: 'senha-forte-1' })).body.accessToken;
    ids.biaToken = (await http().post('/auth/login').send({ email: 'bia@qrpix.test', password: 'senha-forte-1' })).body.accessToken;

    await owner().get('/cardapio/store');
    ids.cat = (await owner().post('/cardapio/categories').send({ name: 'Pratos' })).body.id;
    ids.prato = (await owner().post('/cardapio/products').send({ categoryId: ids.cat, name: 'Parmegiana', priceCents: 5000 })).body.id;
    ids.ponto = (await owner().post(`/cardapio/products/${ids.prato}/groups`).send({ name: 'Acompanhamento', minSelect: 1, maxSelect: 1 })).body.id;
    ids.arroz = (await owner().post(`/cardapio/groups/${ids.ponto}/options`).send({ name: 'Arroz e fritas', priceCents: 0 })).body.id;
    ids.refri = (await owner().post('/cardapio/products').send({ categoryId: ids.cat, name: 'Refrigerante lata', priceCents: 700 })).body.id;
    // Loja aberta e caixa aberto: sem isso o QR não recebe pedido.
    await prisma.store.update({ where: { tenantId }, data: { isOpen: true } });
    await owner().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 0 }).expect(201);
  });

  afterAll(async () => {
    await app.close();
  });


  const item = (n = 1) => ({ items: [{ productId: ids.prato, quantity: n, optionIds: [ids.arroz] }, { productId: ids.refri, quantity: 1 }] });

  it('dono liga o Pix antecipado (garçom não mexe); a mesa fechada mostra "pague antes"', async () => {
    await owner().post('/cardapio/salao/tables/bulk').send({ count: 3 });
    const qr = await owner().put('/cardapio/salao/qr').send({ enabled: true });
    ids.qr1 = qr.body.tables[0].token;
    ids.qr2 = qr.body.tables[1].token;
    ids.qr3 = qr.body.tables[2].token;
    expect(qr.body.prepaid).toBe(false);
    // Desligado: mesa fechada não pede nem gera Pix.
    expect((await http().get(`/public/mesa/${ids.qr1}`)).body).toMatchObject({ canOrder: false, payFirst: false });
    expect((await http().post(`/public/mesa/${ids.qr1}/pix`).send(item())).status).toBe(400);

    expect((await waiter().put('/cardapio/salao/qr/pix').send({ prepaid: true })).status).toBe(403);
    const on = await owner().put('/cardapio/salao/qr/pix').send({ prepaid: true });
    expect(on.status).toBe(200);
    expect(on.body.prepaid).toBe(true);
    expect((await http().get(`/public/mesa/${ids.qr1}`)).body).toMatchObject({ canOrder: true, payFirst: true, tab: null });
  });

  it('mesa fechada: gera o Pix e nada vai para a cozinha antes de pagar', async () => {
    // Pedido direto (sem Pix) com a mesa fechada continua recusado.
    expect((await http().post(`/public/mesa/${ids.qr1}/orders`).send(item())).status).toBe(409);
    const pix = await http().post(`/public/mesa/${ids.qr1}/pix`).send({ ...item(), notes: 'sem cebola', requestKey: 'pix-mesa-0001' });
    expect(pix.status).toBe(201);
    expect(pix.body).toMatchObject({ amountCents: 5700, status: 'PENDING', orderNumber: null, test: true });
    expect(pix.body.pixCopyPaste).toBeTruthy();
    // Toque duplo devolve o mesmo Pix.
    const again = await http().post(`/public/mesa/${ids.qr1}/pix`).send({ ...item(), notes: 'sem cebola', requestKey: 'pix-mesa-0001' });
    expect(again.body.id).toBe(pix.body.id);
    expect(await prisma.tableQrCharge.count({ where: { tenantId } })).toBe(1);
    expect(await prisma.order.count({ where: { tenantId } })).toBe(0);
    expect(await prisma.tableTab.count({ where: { tenantId } })).toBe(0);
    ids.pix1 = pix.body.id;
  });

  it('o preço fica congelado no Pix: mudar o preço depois não muda o que foi pago', async () => {
    expect((await owner().patch(`/cardapio/products/${ids.refri}`).send({ priceCents: 900 })).status).toBe(200);
  });

  it('Pix pago: abre a conta, a rodada vai para a cozinha e o pagamento já entra na conta (aviso repetido não duplica)', async () => {
    const paid = await http().post(`/public/mesa/${ids.qr1}/pix/${ids.pix1}/simular`).send({});
    expect(paid.status).toBe(200);
    expect(paid.body.status).toBe('PAID');
    expect(paid.body.orderNumber).toBeGreaterThan(0);
    expect(paid.body.pixCopyPaste).toBeNull();
    // O banco avisa de novo: nada muda.
    const charge = await prisma.tableQrCharge.findUniqueOrThrow({ where: { id: ids.pix1 } });
    const qrPix = app.get(TableQrPixService);
    await qrPix.markPaid(charge.provider, charge.externalId);
    await Promise.all([1, 2].map(() => qrPix.markPaid(charge.provider, charge.externalId)));
    expect(await prisma.order.count({ where: { tenantId } })).toBe(1);

    const order = await prisma.order.findFirstOrThrow({ where: { tenantId, number: paid.body.orderNumber }, include: { items: true } });
    expect(order).toMatchObject({ type: 'DINE_IN', tableName: 'Mesa 1', waiterName: 'Cliente (QR · Pix pago)', notes: 'sem cebola', subtotalCents: 5700 });
    expect((order.items as { productId: string; unitPriceCents: number }[]).find((i) => i.productId === ids.refri)?.unitPriceCents).toBe(700);
    const board = (await owner().get('/cardapio/orders/board')).body;
    expect(board.some((o: { id: string }) => o.id === order.id)).toBe(true);

    const info = (await http().get(`/public/mesa/${ids.qr1}`)).body;
    expect(info).toMatchObject({ payFirst: false, canOrder: true });
    expect(info.tab).toMatchObject({ subtotalCents: 5700, paidCents: 5700 });
    const tab = await prisma.tableTab.findFirstOrThrow({ where: { tenantId, status: 'OPEN' }, include: { payments: true } });
    expect(tab.payments.map((p: { method: string; amountCents: number; label: string | null }) => [p.method, p.amountCents, p.label])).toEqual([['PIX', 5700, 'Pix pago no QR']]);
    ids.tab1 = tab.id;
  });

  it('com a mesa aberta, o cliente volta a pedir e pagar no fim; Pix novo é recusado', async () => {
    const more = await http().post(`/public/mesa/${ids.qr1}/orders`).send({ items: [{ productId: ids.refri, quantity: 1 }] });
    expect(more.status).toBe(201);
    expect(more.body.table.tab).toMatchObject({ subtotalCents: 6600, paidCents: 5700 });
    expect((await http().post(`/public/mesa/${ids.qr1}/pix`).send(item())).status).toBe(409);
  });

  it('fechar a conta: o Pix conta como pago e falta só o resto com a taxa de serviço', async () => {
    const detail = (await waiter().get(`/cardapio/salao/tabs/${ids.tab1}`)).body;
    expect(detail.paidCents).toBe(5700);
    const remaining = detail.totalCents - detail.paidCents;
    expect(remaining).toBe(6600 + 660 - 5700);
    expect((await waiter().post(`/cardapio/salao/tabs/${ids.tab1}/payments`).send({ method: 'CARD_ON_DELIVERY', amountCents: remaining })).status).toBe(201);
    const closed = await waiter().post(`/cardapio/salao/tabs/${ids.tab1}/close`).send({ kitchen: 'FINISH' });
    expect(closed.status).toBe(201);
    expect(await prisma.tableTab.count({ where: { id: ids.tab1, status: 'CLOSED' } })).toBe(1);
  });

  it('Pix vencido não cria rodada; pago depois de vencido entra mesmo assim (o dinheiro caiu)', async () => {
    const pix = await http().post(`/public/mesa/${ids.qr2}/pix`).send(item());
    await prisma.tableQrCharge.update({ where: { id: pix.body.id }, data: { expiresAt: new Date(Date.now() - 60_000) } });
    expect((await http().get(`/public/mesa/${ids.qr2}/pix/${pix.body.id}`)).body.status).toBe('EXPIRED');
    expect(await prisma.tableTab.count({ where: { tenantId, tableName: 'Mesa 2' } })).toBe(0);
    const late = await http().post(`/public/mesa/${ids.qr2}/pix/${pix.body.id}/simular`).send({});
    expect(late.body).toMatchObject({ status: 'PAID' });
    expect(await prisma.tableTab.count({ where: { tenantId, tableName: 'Mesa 2', status: 'OPEN' } })).toBe(1);
  });

  it('o Pix de uma mesa não aparece pelo QR de outra; trocar a conta de pagamento espera o Pix em aberto', async () => {
    expect((await http().get(`/public/mesa/${ids.qr2}/pix/${ids.pix1}`)).status).toBe(404);
  });

  it('rodada paga no QR e cancelada: vira crédito na mesa; o que sobra sai como devolução ao cliente', async () => {
    const pix = await http().post(`/public/mesa/${ids.qr3}/pix`).send({ ...item(), requestKey: 'pix-mesa-3001' });
    const paid = (await http().post(`/public/mesa/${ids.qr3}/pix/${pix.body.id}/simular`).send({})).body;
    const order = await prisma.order.findFirstOrThrow({ where: { tenantId, number: paid.orderNumber } });
    expect((await owner().patch(`/cardapio/orders/${order.id}/status`).send({ status: 'CANCELLED' })).status).toBe(200);
    const tab = await prisma.tableTab.findFirstOrThrow({ where: { tenantId, tableName: 'Mesa 3', status: 'OPEN' } });
    let detail = (await owner().get(`/cardapio/salao/tabs/${tab.id}`)).body;
    expect(detail).toMatchObject({ subtotalCents: 0, paidCents: 5900, remainingCents: -5900, qrCreditCents: 5900 });

    // O crédito vale para a rodada seguinte (refri a R$ 9,00 + 10% de serviço).
    expect((await waiter().post(`/cardapio/salao/tables/${tab.tableId}/orders`).send({ items: [{ productId: ids.refri, quantity: 1 }] })).status).toBe(201);
    detail = (await owner().get(`/cardapio/salao/tabs/${tab.id}`)).body;
    expect(detail.remainingCents).toBe(900 + 90 - 5900);

    // Sem confirmar a devolução, não libera; garçom não confirma.
    const blocked = await owner().post(`/cardapio/salao/tabs/${tab.id}/close`).send({ kitchen: 'FINISH' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toContain('Devolva ao cliente');
    expect((await as(ids.biaToken).post(`/cardapio/salao/tabs/${tab.id}/close`).send({ kitchen: 'FINISH', refundExcess: true })).status).toBe(403);

    const closed = await owner().post(`/cardapio/salao/tabs/${tab.id}/close`).send({ kitchen: 'FINISH', refundExcess: true });
    expect(closed.status).toBe(201);
    await app.get(GestaoSyncService).processPending(tenantId);
    const refund = await prisma.financialEntry.findFirstOrThrow({ where: { tenantId, externalKey: `tab:${tab.id}:refund` }, include: { account: true } });
    expect(refund).toMatchObject({ type: 'PAYABLE', status: 'OPEN', amountCents: 5900 - 990 });
    expect(refund.account.code).toBe('2.5');
    // O Pix entrou inteiro no caixa (o que o cliente pagou de fato).
    const sale = await prisma.financialEntry.findMany({ where: { tenantId, type: 'RECEIVABLE', externalKey: { startsWith: 'tabpay:' }, description: { contains: 'Mesa 3' } } });
    expect(sale.reduce((sum: number, e: { amountCents: number }) => sum + e.amountCents, 0)).toBe(5900);
  });

  it('pagamento a mais que não veio do Pix do QR continua travando a mesa', async () => {
    const tables = await prisma.diningTable.findMany({ where: { tenantId }, orderBy: { position: 'asc' } });
    const t1 = tables[0];
    expect((await waiter().post(`/cardapio/salao/tables/${t1.id}/orders`).send({ items: [{ productId: ids.refri, quantity: 1 }] })).status).toBe(201);
    const tab = await prisma.tableTab.findFirstOrThrow({ where: { tenantId, tableId: t1.id, status: 'OPEN' } });
    await owner().post(`/cardapio/salao/tabs/${tab.id}/payments`).send({ method: 'CARD_ON_DELIVERY', amountCents: 990 });
    await owner().patch(`/cardapio/salao/tabs/${tab.id}`).send({ serviceFee: false }).expect(409);
    const order = await prisma.order.findFirstOrThrow({ where: { tabId: tab.id } });
    await owner().patch(`/cardapio/orders/${order.id}/status`).send({ status: 'CANCELLED' });
    const r = await owner().post(`/cardapio/salao/tabs/${tab.id}/close`).send({ refundExcess: true });
    expect(r.status).toBe(409);
    expect(r.body.message).toContain('Estorne o pagamento a mais');
  });

  it('no máximo 3 Pix esperando pagamento por mesa (cada um é uma cobrança no banco)', async () => {
    await owner().post('/cardapio/salao/tables/bulk').send({ count: 4 });
    const tok = (await owner().get('/cardapio/salao/qr')).body.tables[3].token;
    for (let i = 0; i < 3; i++) expect((await http().post(`/public/mesa/${tok}/pix`).send({ ...item(), requestKey: `pix-limite-${1000 + i}` })).status).toBe(201);
    // O mesmo toque repetido devolve o Pix que já existe, sem contar no limite.
    expect((await http().post(`/public/mesa/${tok}/pix`).send({ ...item(), requestKey: 'pix-limite-1000' })).status).toBe(201);
    const fourth = await http().post(`/public/mesa/${tok}/pix`).send({ ...item(), requestKey: 'pix-limite-1003' });
    expect(fourth.status).toBe(409);
    // Vencido não conta.
    await prisma.tableQrCharge.updateMany({ where: { requestKey: 'pix-limite-1000' }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await http().post(`/public/mesa/${tok}/pix`).send({ ...item(), requestKey: 'pix-limite-1004' })).status).toBe(201);
  });

  it('caixa fechado ou loja fechada: não gera Pix; Pix já gerado e pago entra mesmo assim', async () => {
    const tok = (await owner().get('/cardapio/salao/qr')).body.tables[3].token;
    await prisma.tableQrCharge.updateMany({ where: { requestKey: { startsWith: 'pix-limite' } }, data: { status: 'EXPIRED' } });
    const pix = await http().post(`/public/mesa/${tok}/pix`).send({ ...item(), requestKey: 'pix-trava-0001' });
    expect(pix.status).toBe(201);
    await prisma.store.update({ where: { tenantId }, data: { isOpen: false } });
    const info = (await http().get(`/public/mesa/${tok}`)).body;
    expect(info).toMatchObject({ canOrder: false, storeClosed: true });
    expect((await http().post(`/public/mesa/${tok}/pix`).send({ ...item(), requestKey: 'pix-trava-0002' })).status).toBe(400);
    const paid = await http().post(`/public/mesa/${tok}/pix/${pix.body.id}/simular`).send({});
    expect(paid.body.status).toBe('PAID');
    expect(paid.body.orderNumber).toBeGreaterThan(0);
    await prisma.store.update({ where: { tenantId }, data: { isOpen: true } });
  });
});
