import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { testCnpj } from './cnpj';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';
process.env.PAYMENTS_FAKE_ENABLED = 'true';
delete process.env.RESEND_API_KEY;
delete process.env.ASAAS_PLATFORM_API_KEY;

/* eslint-disable @typescript-eslint/no-require-imports */
const { AppModule } = require('../src/app.module');
const { setupApp } = require('../src/setup-app');
const { PrismaService } = require('../src/prisma/prisma.service');
const { CommissionBillingService } = require('../src/comissao/commission-billing.service');
const { FreePlanService } = require('../src/comissao/free-plan.service');
const { GestaoSyncService } = require('../src/gestao/gestao-sync.service');
/* eslint-enable @typescript-eslint/no-require-imports */

type Pay = { id: string; value: number; status: string; billingType: string; externalReference: string; deleted?: boolean };

/** Plano grátis: venda sem cobrança, contagem, cobrança automática no limite, bloqueio, Pix, cartão, 12 meses e volta ao grátis. */
describe('Plano grátis até N pedidos por mês (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let adminToken: string;
  let ownerToken: string;
  let tenantId: string;
  let slug: string;
  let productId: string;
  let plan: { id: string; name: string; modules: string[] };
  const pays = new Map<string, Pay>();
  const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
  let down = false;
  let phone = 0;
  const http = () => request(app.getHttpServer());
  const as = (token: string, tenant?: string) => {
    const h = { Authorization: `Bearer ${token}`, ...(tenant ? { 'x-tenant-id': tenant } : {}) };
    return { get: (u: string) => http().get(u).set(h), put: (u: string) => http().put(u).set(h), patch: (u: string) => http().patch(u).set(h), post: (u: string) => http().post(u).set(h) };
  };
  const owner = () => as(ownerToken, tenantId);
  const order = (extra: object = {}) =>
    http().post(`/public/stores/${slug}/orders`).send({
      type: 'PICKUP', customer: { name: 'Ana', phone: `659${String(80000000 + phone++)}` }, items: [{ productId, quantity: 1 }], paymentMethod: 'CASH_ON_DELIVERY', ...extra,
    });
  const limit = async () => (await owner().get('/commission-invoices/limite').expect(200)).body.limit;
  const free = () => app.get(FreePlanService);
  const live = () => [...pays.values()].filter((p) => !p.deleted);
  const hook = (event: string, id: string) => http().post('/public/webhooks/asaas-platform').set('asaas-access-token', 'w'.repeat(40)).send({ event, payment: { id } });
  const setPlan = (body: object) =>
    as(adminToken).put(`/admin/plans/${plan.id}`).send({ name: plan.name, monthlyCents: 0, freeOrdersPerMonth: 3, overLimitCents: 9990, modules: plan.modules, ...body });
  /** Recomeça: apaga cobranças e pedidos da loja. */
  const reset = async () => {
    await prisma.commissionInvoice.deleteMany({ where: { tenantId } });
    await prisma.order.updateMany({ where: { tenantId }, data: { status: 'CANCELLED' } });
    pays.clear();
    calls.length = 0;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    plan = (await as(adminToken).get('/admin/plans')).body.find((p: { name: string }) => p.name === 'Cardápio Digital Grátis');
    process.env.ASAAS_PLATFORM_API_KEY = '$aact_gestorpec_teste';
    process.env.ASAAS_PLATFORM_WEBHOOK_TOKEN = 'w'.repeat(40);
    app.get(CommissionBillingService).fetchImpl = async (url: string, init: { method: string; body?: string }) => {
      const path = new URL(url).pathname.replace(/^\/(api\/)?v3/, '');
      const body = init.body ? JSON.parse(init.body) : undefined;
      calls.push({ method: init.method, path, body });
      const reply = (json: unknown, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(json) });
      if (down) return reply({ errors: [{ description: 'Asaas fora do ar.' }] }, 500);
      if (path === '/customers') return reply(init.method === 'GET' ? { data: [] } : { id: 'cus_1' });
      if (path === '/payments' && init.method === 'GET') {
        const ref = new URL(url).searchParams.get('externalReference');
        return reply({ data: [...pays.values()].filter((p) => p.externalReference === ref) });
      }
      if (path === '/payments') {
        const p = { ...body, id: `pay_${pays.size + 1}_${Date.now()}`, status: 'PENDING' } as Pay;
        pays.set(p.id, p);
        return reply(p);
      }
      const pay = pays.get(path.split('/')[2]);
      if (!pay) return reply({}, 404);
      if (path.endsWith('/pixQrCode')) return reply({ encodedImage: 'aW1n', payload: `pix-${pay.value}` });
      if (path.endsWith('/payWithCreditCard')) {
        if (body.creditCard.number.endsWith('0002')) return reply({ errors: [{ description: 'Transação não autorizada.' }] }, 400);
        pay.status = 'CONFIRMED';
      }
      if (init.method === 'DELETE') {
        if (pay.status !== 'PENDING') return reply({ errors: [{ description: 'Cobrança já paga.' }] }, 400);
        pay.deleted = true;
        return reply({ deleted: true });
      }
      return reply(pay);
    };
  });

  afterAll(async () => {
    delete process.env.ASAAS_PLATFORM_API_KEY;
    delete process.env.ASAAS_PLATFORM_WEBHOOK_TOKEN;
    await setPlan({ freeOrdersPerMonth: 30 });
    await app.close();
  });

  it('portal de vendas: fecha na assinatura, sem cobrança, e cria o restaurante uma vez só', async () => {
    const mine = as(adminToken);
    const create = (body: object) =>
      mine.post('/sales/proposals').send({ planId: plan.id, moduleCodes: [], discountMonthlyCents: 0, discountSetupCents: 0, lead: { restaurantName: 'Doce Grátis', contactName: 'Lia', phone: '65999990077' }, ...body });
    expect((await create({ billingMode: 'ANNUAL' })).status).toBe(400);
    const p = (await create({ expectedClosingCents: 0 }).expect(201)).body;
    expect(p).toMatchObject({ closingCents: 0, monthlyCents: 0 });
    const customer = {
      legalName: 'Doce Grátis LTDA', cnpj: testCnpj(Date.now()), responsibleName: 'Lia Reis', responsibleCpf: '12345678909',
      responsibleEmail: 'lia@docegratis.test', responsiblePhone: '65999990077', address: 'Rua A, 1, Cuiabá-MT', password: 'senha-da-lia-1',
    };
    expect((await mine.post(`/sales/proposals/${p.id}/charge`)).status).toBe(400); // antes de assinar
    const review = (await mine.post(`/sales/proposals/${p.id}/contract/review`).send(customer).expect(201)).body;
    expect(review.body).toContain('Grátis até 30 pedidos por mês');
    expect(review.body).toContain('Só Pix ou cartão');
    const sign = () => mine.post(`/sales/proposals/${p.id}/contract/sign`).send({ ...customer, accepted: true, reviewHash: review.reviewHash, signature: [[[0.1, 0.4], [0.5, 0.2], [0.8, 0.7]]] });
    await sign().expect(201);
    await sign().expect(201);
    expect(await prisma.salesCharge.count({ where: { proposalId: p.id } })).toBe(0);
    const tenants = await prisma.tenant.findMany({ where: { cnpj: customer.cnpj }, include: { modules: true } });
    expect(tenants).toHaveLength(1);
    expect(tenants[0]).toMatchObject({ status: 'ONBOARDING', planId: plan.id, prepaidUntil: null, modules: [{ moduleCode: 'cardapio', active: true }] });
    expect((await http().get(`/public/sales/proposals/${p.link.split('/proposta/')[1]}`)).body).toMatchObject({ status: 'PAID', closingCents: 0, charge: null });
    expect((await mine.post(`/sales/proposals/${p.id}/charge`)).body.message).toContain('não há nada a pagar');

    tenantId = tenants[0].id;
    await mine.patch(`/admin/tenants/${tenantId}`).send({ status: 'ACTIVE' }).expect(200);
    ownerToken = (await http().post('/auth/login').send({ email: customer.responsibleEmail, password: customer.password })).body.accessToken;
    slug = (await owner().get('/cardapio/store')).body.slug;
    await owner().put('/cardapio/store').send({ isOpen: true, minOrderCents: 0, paymentMethods: ['PIX', 'CASH_ON_DELIVERY'] }).expect(200);
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Doces' })).body.id;
    productId = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'Bolo', priceCents: 5000 })).body.id;
  });

  it('admin: plano grátis não tem mensalidade e precisa do preço depois do limite', async () => {
    expect((await setPlan({ monthlyCents: 100 })).status).toBe(400);
    expect((await setPlan({ overLimitCents: 0 })).status).toBe(400);
    expect((await setPlan({}).expect(200)).body).toMatchObject({ freeOrdersPerMonth: 3, overLimitCents: 9990 });
  });

  it('conta só pedido válido do cardápio digital e avisa perto do limite', async () => {
    expect(await limit()).toMatchObject({ used: 0, limit: 3, state: 'OK', blocked: false, charge: null, monthCents: 9990, annual: { totalCents: 77922 } });
    await order().expect(201);
    await order({ paymentMethod: 'PIX' }).expect(201); // aguardando pagamento: não conta
    const canc = await order().expect(201);
    await prisma.order.updateMany({ where: { trackingCode: canc.body.trackingCode }, data: { status: 'CANCELLED' } });
    const other = await order().expect(201);
    for (const data of [{ channel: 'IFOOD' }, { channel: 'LOJA', viaPhone: true }, { viaPhone: false, type: 'COUNTER' }, { type: 'PICKUP', createdAt: new Date(Date.now() - 40 * 86_400_000) }]) {
      await prisma.order.updateMany({ where: { trackingCode: other.body.trackingCode }, data });
      expect((await limit()).used).toBe(1);
    }
    await order().expect(201);
    expect(await limit()).toMatchObject({ used: 2, remaining: 1, state: 'WARN', blocked: false });
    expect((await owner().get('/dono/resumo').expect(200)).body.alerts.find((a: { key: string }) => a.key === 'plano-gratis')).toMatchObject({ level: 'ATENCAO' });
    await free().tickAll();
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/payments')).toHaveLength(0);
  });

  it('no limite: cobra sozinho no Pix, recusa pedido novo, devolve o repetido e não mexe nos já feitos', async () => {
    const last = { requestKey: 'pedido-do-limite', customer: { name: 'Ana', phone: '65981112222' } };
    const done = await order(last).expect(201);
    expect(await limit()).toMatchObject({ used: 3, state: 'LIMIT' });
    // Vários clientes ao mesmo tempo: ninguém passa e sai uma cobrança só.
    const many = await Promise.all([order(), order(), order()]);
    expect(many.map((r) => r.status)).toEqual([400, 400, 400]);
    await free().tickAll();
    expect(live()).toHaveLength(1);
    expect(live()[0]).toMatchObject({ billingType: 'PIX', value: 99.9 });
    const refused = await order();
    expect(refused.status).toBe(400);
    expect(refused.body.message).toContain('fechada para pedidos pelo cardápio digital');
    expect((await order(last)).body.trackingCode).toBe(done.body.trackingCode);
    expect((await http().get(`/public/stores/${slug}`)).body.store.digitalMenuPaused).toBe(true);
    expect((await owner().get('/cardapio/store/digital-menu')).body).toMatchObject({ state: 'FREE_LIMIT', open: false, paused: false });
    expect(await limit()).toMatchObject({ blocked: true, charge: { months: 1, method: 'PIX', amountCents: 9990, issued: true } });
    // Não conta como fatura em atraso.
    await prisma.commissionInvoice.updateMany({ where: { tenantId }, data: { dueDate: new Date(Date.now() - 20 * 86_400_000) } });
    expect((await owner().get('/commission-invoices')).body).toMatchObject({ overdue: false, blocked: false });
  });

  it('dono troca para 12 meses à vista: a cobrança antiga sai, o Pix novo libera na hora por 12 meses', async () => {
    const old = live()[0].id;
    expect((await owner().post('/commission-invoices/limite/pix').send({ months: 3 })).status).toBe(400);
    const r = (await owner().post('/commission-invoices/limite/pix').send({ months: 12 }).expect(200)).body;
    expect(r.pix).toMatchObject({ amountCents: 77922, months: 12, copyPaste: 'pix-779.22' });
    expect(pays.get(old)!.deleted).toBe(true);
    await owner().post('/commission-invoices/limite/pix').send({ months: 12 }).expect(200);
    expect(live()).toHaveLength(1);
    const pay = live()[0];
    pay.status = 'RECEIVED';
    await hook('PAYMENT_RECEIVED', pay.id).expect(200);
    await hook('PAYMENT_RECEIVED', pay.id).expect(200);
    const s = await limit();
    expect(s).toMatchObject({ state: 'COVERED', blocked: false, charge: null });
    expect(new Date(s.coveredUntil).getTime()).toBeGreaterThan(Date.now() + 360 * 86_400_000);
    await order().expect(201);
    expect((await owner().post('/commission-invoices/limite/pix').send({ months: 1 })).status).toBe(400);
    // Financeiro: a conta de R$ 99,90 saiu e ficou só a dos 12 meses, paga.
    await app.get(GestaoSyncService).processPending(tenantId);
    const invoice = await prisma.commissionInvoice.findFirstOrThrow({ where: { tenantId, status: 'PAID' } });
    const entries = await prisma.financialEntry.findMany({ where: { tenantId, externalKey: { startsWith: `cominv:${invoice.id}` } } });
    expect(entries).toMatchObject([{ amountCents: 77922, status: 'PAID' }]);
    // Estorno: volta ao grátis.
    await hook('PAYMENT_REFUNDED', pay.id).expect(200);
    expect((await limit()).state).not.toBe('COVERED');
  });

  it('cartão: recusado continua parado; aprovado libera por 1 mês e depois volta a contar do zero', async () => {
    await reset();
    for (let i = 0; i < 3; i++) await order().expect(201);
    await free().tickAll();
    const card = (number: string) => ({
      months: 1, card: { holderName: 'LIA REIS', number, expiryMonth: '12', expiryYear: '2030', ccv: '123' }, email: 'lia@docegratis.test', postalCode: '78000000', addressNumber: '10',
    });
    const no = await owner().post('/commission-invoices/limite/cartao').send(card('4000000000000002'));
    expect(no.status).toBe(400);
    expect(no.body.message).toContain('não autorizada');
    expect((await order()).status).toBe(400);
    const ok = (await owner().post('/commission-invoices/limite/cartao').send(card('4111111111111111')).expect(200)).body;
    expect(ok.status).toMatchObject({ state: 'COVERED' });
    expect(live()).toHaveLength(1);
    expect(live()[0]).toMatchObject({ billingType: 'CREDIT_CARD', value: 99.9 });
    expect(calls.filter((c) => c.path === '/payments' && c.method === 'POST').every((c) => ['PIX', 'CREDIT_CARD'].includes(String(c.body!.billingType)))).toBe(true);
    await order().expect(201);
    // Um mês depois do pagamento, os pedidos de antes não contam mais.
    await prisma.commissionInvoice.updateMany({ where: { tenantId, status: 'PAID' }, data: { paidAt: new Date(Date.now() - 32 * 86_400_000) } });
    await prisma.order.updateMany({ where: { tenantId }, data: { createdAt: new Date(Date.now() - 33 * 86_400_000) } });
    expect(await limit()).toMatchObject({ state: 'OK', used: 0, coveredUntil: null });
  });

  it('Pix antigo pago enquanto o dono troca de opção: dá baixa e não cobra de novo', async () => {
    await reset();
    for (let i = 0; i < 3; i++) await order().expect(201);
    await free().tickAll();
    live()[0].status = 'RECEIVED';
    const r = (await owner().post('/commission-invoices/limite/pix').send({ months: 12 }).expect(200)).body;
    expect(r).toMatchObject({ pix: null, status: { state: 'COVERED' } });
    expect(pays.size).toBe(1);
  });

  it('sem conseguir emitir a cobrança, não trava a loja; volta a emitir depois', async () => {
    await reset();
    for (let i = 0; i < 3; i++) await order().expect(201);
    down = true;
    await order().expect(201);
    expect(await limit()).toMatchObject({ state: 'LIMIT', blocked: false, charge: { issued: false, error: 'Asaas fora do ar.' } });
    down = false;
    await free().tickAll();
    expect((await order()).status).toBe(400);
  });

  it('virou o mês sem pagar: a cobrança antiga é cancelada e a contagem recomeça', async () => {
    const pay = live()[0];
    await prisma.commissionInvoice.updateMany({ where: { tenantId, status: 'OPEN' }, data: { month: '2020-01' } });
    await prisma.order.updateMany({ where: { tenantId }, data: { createdAt: new Date(Date.now() - 40 * 86_400_000) } });
    await free().tickAll();
    expect(pays.get(pay.id)!.deleted).toBe(true);
    expect(await limit()).toMatchObject({ state: 'OK', used: 0, charge: null });
    await order().expect(201);
  });

  it('a fatura mensal do mesmo mês continua saindo separada', async () => {
    const month = new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 7);
    await prisma.commissionInvoice.create({ data: { tenantId, month, kind: 'FREE_LIMIT', salesCount: 0, salesCents: 0, amountCents: 9990, planFeeCents: 9990, bps: 0, fixedCents: 0, status: 'PAID', paidAt: new Date(), coverMonths: 1, dueDate: new Date() } });
    const row = (await as(adminToken).get(`/admin/commission/billing/preview?month=${month}`)).body.rows.find((r: { tenantId: string }) => r.tenantId === tenantId);
    expect(row).toMatchObject({ invoiced: false, planFeeCents: 0 });
  });
});
