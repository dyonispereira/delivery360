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

describe('Fiado: venda a prazo no balcão (e2e)', () => {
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
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Mercearia do Fiado' })).body.id;
    for (const m of ['cardapio', 'pdv', 'gestao']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    for (const [name, email, role] of [
      ['Dona Rosa', 'dono@fiado.test', 'OWNER'],
      ['Caio Lima', 'caixa@fiado.test', 'STAFF'],
    ]) {
      await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name, email, password: 'senha-forte-1', role });
    }
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@fiado.test', password: 'senha-forte-1' })).body.accessToken;
    waiterToken = (await http().post('/auth/login').send({ email: 'caixa@fiado.test', password: 'senha-forte-1' })).body.accessToken;
    await owner().get('/cardapio/store');
    // Pedido da loja só entra com a loja aberta.
    await prisma.store.update({ where: { tenantId }, data: { isOpen: true } });
    ids.cat = (await owner().post('/cardapio/categories').send({ name: 'Pratos' })).body.id;
    ids.prato = (await owner().post('/cardapio/products').send({ categoryId: ids.cat, name: 'Marmita', priceCents: 3000 })).body.id;
    await owner().put('/gestao/settings').send({ salesTaxBps: 0, pixFeeBps: 100, cardOnDeliveryFeeBps: 250, taxDueDay: 20 });
    await waiter().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 10000 }).expect(201);
  });

  afterAll(async () => {
    await app.close();
  });

  const sync = () => app.get(GestaoSyncService).processPending(tenantId);
  const sale = (body: Record<string, unknown>) =>
    waiter().post('/cardapio/pdv/vendas').send({ items: [{ productId: ids.prato, quantity: 1 }], kitchen: false, receipt: 'NAO_FISCAL', ...body });

  it('vender fiado exige cliente; a dívida fica no nome dele com vencimento e não entra na gaveta', async () => {
    const noCustomer = await sale({ payments: [{ key: 'FIADO', amountCents: 3000 }] });
    expect(noCustomer.status).toBe(400);
    expect(noCustomer.body.message).toMatch(/telefone e o nome/);
    const badDue = await sale({ payments: [{ key: 'FIADO', amountCents: 3000 }], fiado: { phone: '65999990001', name: 'Seu Zé', dueDate: '2020-01-01' } });
    expect(badDue.status).toBe(400);

    const first = await sale({ payments: [{ key: 'FIADO', amountCents: 3000 }], fiado: { phone: '(65) 99999-0001', name: 'Seu Zé', dueDate: '2099-01-10' } });
    expect(first.status).toBe(201);
    ids.sale1 = first.body.orderId;
    // Metade em dinheiro, metade fiado, vencimento padrão (30 dias).
    const second = await sale({ payments: [{ key: 'CASH', amountCents: 1000 }, { key: 'FIADO', amountCents: 2000 }], fiado: { phone: '65999990001', name: 'Seu Zé' } });
    expect(second.status).toBe(201);
    ids.sale2 = second.body.orderId;

    const order = await prisma.order.findUnique({ where: { id: ids.sale1 }, include: { customer: true } });
    expect(order).toMatchObject({ customerName: 'Seu Zé', customerPhone: '65999990001', paymentMethod: 'FIADO' });
    const charges = await prisma.fiadoCharge.findMany({ where: { tenantId }, orderBy: { createdAt: 'asc' } });
    expect(charges.map((c: { amountCents: number; status: string }) => [c.amountCents, c.status])).toEqual([[3000, 'OPEN'], [2000, 'OPEN']]);
    expect(charges[1].dueDate.getTime()).toBeGreaterThan(Date.now() + 28 * 86_400_000);

    const caixa = await waiter().get('/cardapio/pdv/caixa');
    expect(caixa.body.session.summary).toMatchObject({ cashSalesCents: 1000, expectedCashCents: 11000, fiadoSoldCents: 5000, salesCents: 6000 });
    expect(caixa.body.session.summary.byMethod).toContainEqual({ label: 'Fiado (a receber)', pdvCents: 5000, salaoCents: 0, totalCents: 5000 });

    const list = await waiter().get('/cardapio/pdv/fiado');
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({ name: 'Seu Zé', openCents: 5000, overdueCents: 0, nextDue: charges[1].dueDate.toISOString().slice(0, 10) });
    ids.customer = list.body[0].customerId;

    // Financeiro: a venda fiada fica em aberto em 1.8, sem taxa; o dinheiro da segunda entra pago.
    await sync();
    const open = await prisma.financialEntry.findMany({ where: { tenantId, externalKey: { startsWith: 'pdvpay:' } }, include: { account: true } });
    expect(open.filter((e: { status: string }) => e.status === 'OPEN').map((e: { amountCents: number; paymentMethod: string; account: { code: string } }) => [e.account.code, e.amountCents, e.paymentMethod]).sort()).toEqual([['1.8', 2000, 'FIADO'], ['1.8', 3000, 'FIADO']]);
    expect(open.filter((e: { externalKey: string }) => e.externalKey.endsWith(':fee'))).toHaveLength(0);
  });

  it('limite do fiado: só dono/gerente define; passou do limite, não vende', async () => {
    expect((await waiter().put(`/cardapio/pdv/fiado/${ids.customer}/limite`).send({ creditLimitCents: 6000 })).status).toBe(403);
    expect((await owner().put(`/cardapio/pdv/fiado/${ids.customer}/limite`).send({ creditLimitCents: 6000 })).status).toBe(200);
    const over = await sale({ payments: [{ key: 'FIADO', amountCents: 3000 }], fiado: { phone: '65999990001', name: 'Seu Zé' } });
    expect(over.status).toBe(400);
    expect(over.body.message).toMatch(/limite do fiado/);
    await owner().put(`/cardapio/pdv/fiado/${ids.customer}/limite`).send({ creditLimitCents: null }).expect(200);
  });

  it('pagamento parcial abate a dívida que vence antes; o caixa recebe; repetir não grava em dobro', async () => {
    const tooMuch = await waiter().post(`/cardapio/pdv/fiado/${ids.customer}/pagamentos`).send({ amountCents: 9000, key: 'CASH', requestKey: 'fiado-pag-000' });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.message).toMatch(/saldo em aberto/);

    const body = { amountCents: 2500, key: 'CASH', note: 'Pagou parte', requestKey: 'fiado-pag-001' };
    const pay = await waiter().post(`/cardapio/pdv/fiado/${ids.customer}/pagamentos`).send(body);
    expect(pay.status).toBe(201);
    expect(pay.body.detail).toMatchObject({ openCents: 2500 });
    const again = await waiter().post(`/cardapio/pdv/fiado/${ids.customer}/pagamentos`).send(body);
    expect(again.body).toMatchObject({ paymentId: pay.body.paymentId, repeated: true });
    expect(await prisma.fiadoPayment.count({ where: { tenantId } })).toBe(1);

    // A segunda venda (vence em 30 dias) vem antes da primeira (2099): é ela que quita.
    const detail = (await waiter().get(`/cardapio/pdv/fiado/${ids.customer}`)).body;
    const bySale = Object.fromEntries(detail.charges.map((c: { orderId: string; paidCents: number; status: string }) => [c.orderId, [c.paidCents, c.status]]));
    expect(bySale[ids.sale2]).toEqual([2000, 'PAID']);
    expect(bySale[ids.sale1]).toEqual([500, 'OPEN']);
    expect(detail.payments[0]).toMatchObject({ amountCents: 2500, methodLabel: 'Dinheiro', userName: 'Caio Lima', note: 'Pagou parte' });

    const caixa = await waiter().get('/cardapio/pdv/caixa');
    expect(caixa.body.session.summary).toMatchObject({ cashSalesCents: 3500, expectedCashCents: 13500, fiadoReceivedCents: 2500 });

    // Financeiro: o pedaço pago entra em 1.8 pago; o aberto diminui; o quitado sai.
    await sync();
    type E = { externalKey: string; amountCents: number; status: string; paymentMethod: string; account: { code: string } };
    const entries: E[] = await prisma.financialEntry.findMany({ where: { tenantId, account: { code: '1.8' } }, include: { account: true } });
    const pieces = entries.filter((e) => e.externalKey.startsWith('fiado:'));
    expect(pieces.map((e) => [e.amountCents, e.status, e.paymentMethod]).sort()).toEqual([[2000, 'PAID', 'CASH_ON_DELIVERY'], [500, 'PAID', 'CASH_ON_DELIVERY']].sort());
    const fiadoOpen = entries.filter((e) => e.paymentMethod === 'FIADO');
    expect(fiadoOpen.map((e) => [e.amountCents, e.status]).sort()).toEqual([[2000, 'CANCELLED'], [2500, 'OPEN']].sort());
    // A venda continua inteira no DRE: aberto + recebido = 5000.
    expect(entries.filter((e) => e.status !== 'CANCELLED' && (e.paymentMethod === 'FIADO' || e.externalKey.startsWith('fiado:'))).reduce((s, e) => s + e.amountCents, 0)).toBe(5000);
  });

  it('cancelar venda fiada: sem pagamento cancela a dívida; com pagamento recebido não deixa', async () => {
    expect((await owner().post(`/cardapio/pdv/vendas/${ids.sale1}/cancelar`).send({ reason: 'Cliente devolveu tudo hoje' })).status).toBe(409);
    const other = await sale({ payments: [{ key: 'FIADO', amountCents: 3000 }], fiado: { phone: '65988887777', name: 'Dona Lúcia' } });
    expect(other.status).toBe(201);
    expect((await owner().post(`/cardapio/pdv/vendas/${other.body.orderId}/cancelar`).send({ reason: 'Cliente desistiu da compra' })).status).toBe(201);
    expect(await prisma.fiadoCharge.findFirst({ where: { orderId: other.body.orderId }, select: { status: true } })).toEqual({ status: 'CANCELLED' });
    const list = await waiter().get('/cardapio/pdv/fiado');
    expect(list.body.map((c: { name: string }) => c.name)).toEqual(['Seu Zé']);
  });

  it('pagamento final quita tudo; cliente sai da lista em aberto', async () => {
    const pay = await waiter().post(`/cardapio/pdv/fiado/${ids.customer}/pagamentos`).send({ amountCents: 2500, key: 'PIX', requestKey: 'fiado-pag-002' });
    expect(pay.status).toBe(201);
    expect(pay.body.detail).toMatchObject({ openCents: 0 });
    expect((await waiter().get('/cardapio/pdv/fiado')).body).toEqual([]);
    expect((await waiter().get('/cardapio/pdv/fiado?todos=1')).body).toHaveLength(1);
    await sync();
    const sale1 = await prisma.financialEntry.findMany({ where: { tenantId, OR: [{ externalKey: { startsWith: 'fiado:' } }, { paymentMethod: 'FIADO' }] } });
    expect(sale1.filter((e: { status: string; paymentMethod: string }) => e.paymentMethod === 'FIADO' && e.status !== 'CANCELLED')).toEqual([]);
    const fee = sale1.find((e: { externalKey: string }) => e.externalKey.endsWith(':fee'));
    expect(fee?.amountCents).toBe(25);
  });
});
