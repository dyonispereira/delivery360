import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { fakePoint } from './fake-point';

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
const { PaymentAccountsService } = require('../src/payments/payment-accounts.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { seal } = require('../src/payments/secret-box');

/** Maquininha Point no caixa: cadastro pelo painel, cobrança, aviso, cancelamento e devolução. */
describe('Maquininha Point no PDV (e2e)', () => {
  let app: INestApplication;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let prisma: any;
  let tenantId: string;
  let otherId: string;
  let ownerToken: string;
  let staffToken: string;
  let productId: string;
  let machineId: string;
  const mp = fakePoint();
  const http = () => request(app.getHttpServer());
  const as = (token: string, tenant = () => tenantId) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenant()),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenant()),
  });
  const owner = () => as(ownerToken);
  const staff = () => as(staffToken);
  const M = '/cardapio/pdv/maquininhas';
  const C = '/cardapio/pdv/maquininha/cobrancas';
  const charge = (amountCents = 2600, kind = 'CREDIT') => staff().post(C).send({ machineId, amountCents, kind });
  const notify = (id: string, reference?: string) => http().post(`/public/webhooks/mercadopago?data.id=${id}&type=order`).send({ type: 'order', data: { id, external_reference: reference } });
  const sell = (body: object) => staff().post('/cardapio/pdv/vendas').send({ items: [{ productId, quantity: 1 }], kitchen: false, receipt: 'NAO_FISCAL', ...body });
  const address = { name: 'Caixa 1', street: 'Rua das Flores', number: '10', city: 'Cuiabá', uf: 'MT', location: '-15.601, -56.097' };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    app.get(PaymentAccountsService).fetchImpl = mp.fetchImpl;
    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Lanchonete da Point' })).body.id;
    otherId = (await admin(http().post('/admin/tenants')).send({ name: 'Outra Loja' })).body.id;
    for (const id of [tenantId, otherId]) for (const m of ['cardapio', 'pdv', 'gestao']) await admin(http().put(`/admin/tenants/${id}/modules/${m}`)).send({ active: true });
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Dona', email: 'dono@point.test', password: 'senha-forte-1', role: 'OWNER' });
    await admin(http().post(`/admin/tenants/${otherId}/users`)).send({ name: 'Dona', email: 'dono@point.test', password: 'senha-forte-1', role: 'OWNER' });
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Caixa', email: 'caixa@point.test', password: 'senha-forte-1', role: 'STAFF' });
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@point.test', password: 'senha-forte-1' })).body.accessToken;
    staffToken = (await http().post('/auth/login').send({ email: 'caixa@point.test', password: 'senha-forte-1' })).body.accessToken;
    await owner().get('/cardapio/store');
    // Pedido da loja só entra com a loja aberta.
    await prisma.store.update({ where: { tenantId }, data: { isOpen: true } });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
    productId = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'X-Tudo', priceCents: 2600 })).body.id;
    await staff().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 0 }).expect(201);
  });
  afterAll(() => app.close());

  it('sem Mercado Pago conectado, avisa o que falta e o PDV segue como antes', async () => {
    expect((await owner().get(M)).body).toMatchObject({ connected: false, machines: [] });
    expect((await staff().get('/cardapio/pdv/caixa')).body.machines).toEqual([]);
    expect((await owner().post(`${M}/caixa`).send(address)).status).toBe(409);
    await prisma.paymentAccount.create({
      data: { tenantId, provider: 'mercadopago', sandbox: true, apiKeyEncrypted: seal('APP_USR-loja'), apiKeyLast4: 'loja', accountName: 'CONTA DA LOJA', webhookToken: 'x', gatewayUserId: '555' },
    });
  });

  it('cria loja e caixa pela API; se o caixa falhar, tentar de novo não cria outra loja', async () => {
    expect((await staff().post(`${M}/caixa`).send(address)).status).toBe(403);
    expect((await owner().post(`${M}/caixa`).send({ name: 'Caixa 1' })).status).toBe(400);
    mp.state.failPos = true;
    expect((await owner().post(`${M}/caixa`).send(address)).status).toBe(400);
    mp.state.failPos = false;
    const r = await owner().post(`${M}/caixa`).send({ name: 'Caixa 1' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ connected: true, needsAddress: false, machines: [{ name: 'Caixa 1', linked: false, ready: true }] });
    expect(mp.stores).toHaveLength(1);
    expect(mp.stores[0]).toMatchObject({ location: { city_name: 'Cuiabá', state_name: 'Mato Grosso', latitude: -15.601, longitude: -56.097 } });
    expect(mp.pos).toHaveLength(1);
    expect((await owner().post(`${M}/caixa`).send({ name: 'Caixa 2' })).status).toBe(409);
  });

  it('acha a máquina depois do QR e liga no modo PDV', async () => {
    expect((await owner().post(`${M}/procurar`).send({})).body).toEqual([]);
    mp.state.terminal = { pos: 8001, mode: 'STANDALONE' };
    expect((await owner().post(`${M}/procurar`).send({})).body).toEqual([{ terminalId: mp.TERMINAL, model: 'NEWLAND N950', serial: 'SBX0000001', linked: false, pdv: false, registerName: 'Caixa 1' }]);
    const r = await owner().post(`${M}/ligar`).send({ terminalId: mp.TERMINAL });
    expect(r.body.machines).toMatchObject([{ name: 'Caixa 1', linked: true, serial: 'SBX0000001' }]);
    expect(mp.state.terminal.mode).toBe('PDV');
    const machines = (await staff().get('/cardapio/pdv/caixa')).body.machines;
    expect(machines).toMatchObject([{ name: 'Caixa 1' }]);
    machineId = machines[0].id;
  });

  it('aprovado: o aviso confirma pela consulta e a cobrança entra em uma venda só', async () => {
    const c = await charge();
    expect(c.status).toBe(201);
    expect(c.body.status).toBe('PENDING');
    expect(mp.last()).toMatchObject({ type: 'point', external_reference: c.body.id, transactions: { payments: [{ amount: '26.00' }] }, config: { point: { terminal_id: mp.TERMINAL }, payment_method: { default_type: 'credit_card' } } });
    // Máquina ocupada: não manda outra cobrança por cima.
    expect((await charge()).body.message).toContain('outra cobrança');
    // Aviso falso (antes de pagar) não aprova nada, nem deixa fechar a venda.
    await notify(mp.last().id).expect(200);
    const sale = { payments: [{ key: 'CREDIT', amountCents: 2600 }], pointChargeIds: [c.body.id] };
    expect((await sell(sale)).status).toBe(409);
    mp.set(mp.last().id, 'processed', { payment_method: { id: 'visa', type: 'credit_card', installments: 2 } });
    await notify(mp.last().id).expect(200);
    await notify(mp.last().id).expect(200);
    expect((await staff().get(`${C}/${c.body.id}`)).body).toMatchObject({ status: 'PAID', kind: 'CREDIT', cardBrand: 'visa', installments: 2, machineName: 'Caixa 1' });
    // Pagou no crédito: não pode virar débito nem valer mais do que a venda registrou.
    expect((await sell({ ...sale, payments: [{ key: 'DEBIT', amountCents: 2600 }] })).status).toBe(400);
    const sold = await sell(sale);
    expect(sold.status).toBe(201);
    expect((await sell(sale)).body.message).toContain('já foi usada');
    // Venda presencial: sem comissão da Restora360.
    expect((await prisma.order.findUnique({ where: { id: sold.body.orderId } })).platformFeeCents ?? 0).toBe(0);
  });

  it('cancelar a venda devolve no cartão; se o Mercado Pago falhar, a venda continua', async () => {
    const [row] = (await staff().get('/cardapio/pdv/vendas')).body;
    expect(row.machineCents).toBe(2600);
    const cancel = () => owner().post(`/cardapio/pdv/vendas/${row.id}/cancelar`).send({ reason: 'cliente desistiu da compra', refundCard: true });
    mp.state.refundDown = true;
    expect((await cancel()).status).toBe(400);
    expect((await prisma.order.findUnique({ where: { id: row.id } })).status).not.toBe('CANCELLED');
    mp.state.refundDown = false;
    expect((await cancel()).status).toBe(201);
    expect(mp.last().status).toBe('refunded');
    expect(mp.refunds.size).toBe(1);
    expect(await prisma.pointCharge.findFirst({ where: { orderId: row.id } })).toMatchObject({ status: 'REFUNDED' });
  });

  it('recusado explica o motivo e libera a máquina; o cliente que trocou para débito fica como débito', async () => {
    const a = await charge();
    mp.set(mp.last().id, 'failed', { status_detail: 'insufficient_amount' });
    await notify(mp.last().id);
    expect((await staff().get(`${C}/${a.body.id}`)).body).toMatchObject({ status: 'FAILED', message: expect.stringContaining('sem limite') });
    const b = await charge();
    mp.set(mp.last().id, 'processed', { payment_method: { id: 'debvisa', type: 'debit_card' } });
    expect((await staff().get(`${C}/${b.body.id}`)).body).toMatchObject({ status: 'PAID', kind: 'DEBIT' });
    expect((await sell({ payments: [{ key: 'DEBIT', amountCents: 2600 }], pointChargeIds: [b.body.id] })).status).toBe(201);
  });

  it('resposta perdida: repete com a mesma chave e não cobra duas vezes', async () => {
    const before = mp.orders.size;
    mp.state.dropNextOrder = true;
    const c = await charge();
    expect(c.status).toBe(201);
    expect(mp.orders.size).toBe(before + 1);
    const cancelled = await staff().post(`${C}/${c.body.id}/cancelar`).send({});
    expect(cancelled.body.status).toBe('CANCELLED');
  });

  it('cancelar com a cobrança já na tela da máquina espera a confirmação', async () => {
    const c = await charge();
    mp.set(mp.last().id, 'at_terminal');
    // Com cartão na máquina, a conta não sai: o pagamento ficaria sem confirmação.
    expect((await http().delete('/cardapio/payments/account').set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId)).status).toBe(409);
    expect((await staff().post(`${C}/${c.body.id}/cancelar`).send({})).body.status).toBe('PENDING');
    mp.set(mp.last().id, 'canceled');
    await notify(mp.last().id);
    expect((await staff().get(`${C}/${c.body.id}`)).body.status).toBe('CANCELLED');
  });

  it('pagou e a tela fechou: aparece como sem venda e só o gerente devolve', async () => {
    const c = await charge();
    mp.set(mp.last().id, 'processed', { payment_method: { id: 'master', type: 'credit_card' } });
    await notify(mp.last().id);
    expect((await staff().get(C)).body).toMatchObject([{ id: c.body.id, status: 'PAID', amountCents: 2600 }]);
    expect((await staff().post(`${C}/${c.body.id}/devolver`).send({})).status).toBe(403);
    expect((await owner().post(`${C}/${c.body.id}/devolver`).send({})).body.status).toBe('REFUNDED');
    expect((await owner().post(`${C}/${c.body.id}/devolver`).send({})).status).toBe(409);
    expect((await staff().get(C)).body).toEqual([]);
  });

  it('outra loja não vê nem usa a cobrança, e a assinatura do aviso é conferida', async () => {
    const c = await charge();
    const other = as(ownerToken, () => otherId);
    expect((await other.get(`${C}/${c.body.id}`)).status).toBe(404);
    expect((await other.post(`${C}/${c.body.id}/cancelar`).send({})).status).toBe(404);
    process.env.MERCADOPAGO_WEBHOOK_SECRET = 'chave';
    try {
      expect((await notify(mp.last().id)).status).toBe(401);
    } finally {
      delete process.env.MERCADOPAGO_WEBHOOK_SECRET;
    }
    expect((await owner().post(`${M}/${machineId}/desligar`).send({})).status).toBe(409);
    await staff().post(`${C}/${c.body.id}/cancelar`).send({});
    expect((await owner().post(`${M}/${machineId}/desligar`).send({})).body.machines).toMatchObject([{ linked: false, ready: true }]);
    expect(mp.state.terminal!.mode).toBe('STANDALONE');
    expect((await charge()).status).toBe(404);
  });
});
