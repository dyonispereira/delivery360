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
const { CommissionBillingService } = require('../src/comissao/commission-billing.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { previousMonth } = require('../src/comissao/billing-rules');

describe('Comissão da Restora360 por venda online (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let adminToken: string;
  let ownerToken: string;
  let tenantId: string;
  let slug: string;
  const ids: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const admin = () => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${adminToken}`),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${adminToken}`),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${adminToken}`),
  });
  const owner = () => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
  });
  const order = (paymentMethod: string) =>
    http()
      .post(`/public/stores/${slug}/orders`)
      .send({ type: 'PICKUP', customer: { name: 'Ana', phone: '(11) 98765-4321' }, items: [{ productId: ids.pizza, quantity: 1 }], paymentMethod });
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const plans = (await admin().get('/admin/plans')).body;
    tenantId = (await http().post('/admin/tenants').set('Authorization', `Bearer ${adminToken}`).send({ name: 'Cantina Comissão', planId: plans.find((p: { name: string }) => p.name === 'Cardápio Digital').id })).body.id;
    await http().put(`/admin/tenants/${tenantId}/modules/cardapio`).set('Authorization', `Bearer ${adminToken}`).send({ active: true });
    await http().post(`/admin/tenants/${tenantId}/users`).set('Authorization', `Bearer ${adminToken}`).send({ name: 'Dono', email: 'dono@comissao.test', password: 'senha-forte-1', role: 'OWNER' });
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@comissao.test', password: 'senha-forte-1' })).body.accessToken;
    slug = (await owner().get('/cardapio/store')).body.slug;
    await owner().put('/cardapio/store').send({ isOpen: true, minOrderCents: 0, paymentMethods: ['PIX', 'CASH_ON_DELIVERY'] });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Massas' })).body.id;
    ids.pizza = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'Lasanha', priceCents: 5000 })).body.id;
  });

  afterAll(async () => {
    delete process.env.ASAAS_PLATFORM_API_KEY;
    delete process.env.ASAAS_PLATFORM_WEBHOOK_TOKEN;
    await prisma.platformSettings.deleteMany();
    await app.close();
  });

  it('padrão começa sem comissão; só o super admin muda', async () => {
    const s = (await admin().get('/admin/commission')).body;
    expect(s.default).toMatchObject({ bps: 0, fixedCents: 0, label: 'sem comissão' });
    expect((await http().get('/admin/commission').set('Authorization', `Bearer ${ownerToken}`)).status).toBe(403);
    expect((await admin().put('/admin/commission').send({ bps: 5000, fixedCents: 0 })).status).toBe(400);
    const set = await admin().put('/admin/commission').send({ bps: 200, fixedCents: 50 });
    expect(set.body.default.label).toBe('2% + R$ 0,50');
  });

  it('Pix pelo site grava a comissão; dinheiro na entrega não', async () => {
    const pix = await order('PIX');
    expect(pix.status).toBe(201);
    const o = await prisma.order.findUniqueOrThrow({ where: { trackingCode: pix.body.trackingCode } });
    expect(o.platformFeeCents).toBe(150); // 2% de R$ 50 + R$ 0,50
    await http().post(`/public/orders/${pix.body.trackingCode}/simulate-payment`).expect(200);

    const cash = await order('CASH_ON_DELIVERY');
    expect((await prisma.order.findUniqueOrThrow({ where: { trackingCode: cash.body.trackingCode } })).platformFeeCents).toBe(0);
    ids.pix = o.id;
  });

  it('financeiro: venda pelo valor pago; comissão como despesa 2.6 já paga', async () => {
    await app.get(GestaoSyncService).processPending(tenantId);
    const sale = await prisma.financialEntry.findFirstOrThrow({ where: { tenantId, externalKey: `order:${ids.pix}:sale` } });
    expect(sale.amountCents).toBe(5000);
    const fee = await prisma.financialEntry.findFirstOrThrow({ where: { tenantId, externalKey: `order:${ids.pix}:platform` }, include: { account: true } });
    expect(fee).toMatchObject({ type: 'PAYABLE', amountCents: 150, status: 'PAID', counterparty: 'Restora360' });
    expect(fee.account.code).toBe('2.6');
  });

  it('restaurante com taxa própria e volta ao padrão', async () => {
    const custom = await admin().put(`/admin/commission/tenants/${tenantId}`).send({ bps: 0, fixedCents: 99 });
    expect(custom.body).toMatchObject({ custom: true, label: 'R$ 0,99' });
    const pix = await order('PIX');
    expect((await prisma.order.findUniqueOrThrow({ where: { trackingCode: pix.body.trackingCode } })).platformFeeCents).toBe(99);
    await http().post(`/public/orders/${pix.body.trackingCode}/simulate-payment`).expect(200);
    expect((await admin().put(`/admin/commission/tenants/${tenantId}`).send({ useDefault: true })).body).toMatchObject({ custom: false, bps: 200 });
  });

  it('relatório: split recebido + comissão prevista da fatura (pedido não pago fica fora)', async () => {
    await order('PIX'); // não pago: fica fora
    const r = (await admin().get(`/admin/commission/report?from=${today}&to=${today}`)).body;
    const row = r.rows.find((x: { tenantId: string }) => x.tenantId === tenantId);
    // 2 Pix pagos (split 150 + 99) e 1 em dinheiro: sem comissão (só venda online paga comissão desde 21/12/2026).
    expect(row).toMatchObject({ orders: 3, onlineCount: 2, onlineCents: 10000, offlineCount: 1, splitCents: 249, toInvoiceCents: 0, commissionCents: 249, label: '2% + R$ 0,50' });
    expect(r.totals.commissionCents).toBeGreaterThanOrEqual(249);
    expect(r.series.length).toBe(1);
    expect(r.series[0]).toMatchObject({ key: today });
    expect((await http().get(`/admin/commission/report?from=${today}&to=${today}`).set('Authorization', `Bearer ${ownerToken}`)).status).toBe(403);
    expect((await admin().get('/admin/commission/report?from=2026-02-01&to=2026-01-01')).status).toBe(400);
  });

  it('o dono vê a comissão na tela de pagamento online', async () => {
    const st = (await owner().get('/cardapio/payments/account')).body;
    expect(st.commission).toMatchObject({ label: '2% + R$ 0,50' });
  });

  describe('fatura mensal das vendas online sem split', () => {
    const month = previousMonth();
    const asaasCalls: { method: string; url: string; body?: Record<string, unknown> }[] = [];
    const lastMonth = new Date(`${month}-15T15:00:00Z`);

    beforeAll(async () => {
      process.env.ASAAS_PLATFORM_API_KEY = '$aact_gestorpec_teste';
      process.env.ASAAS_PLATFORM_WEBHOOK_TOKEN = 'w'.repeat(40);
      app.get(CommissionBillingService).fetchImpl = async (url: string, init: { method: string; body?: string }) => {
        const body = init.body ? JSON.parse(init.body) : undefined;
        asaasCalls.push({ method: init.method, url, body });
        const json = url.includes('/customers?') ? { data: [] } : url.endsWith('/customers') ? { id: 'cus_rest' } : init.method === 'DELETE' ? { deleted: true } : { id: `pay_comissao_${asaasCalls.length}`, status: 'PENDING', invoiceUrl: 'https://sandbox.asaas.com/i/fatura' };
        return { ok: true, status: 200, text: async () => JSON.stringify(json) };
      };
      // Vendas do mês passado: dois Pix pagos com a taxa 0 na hora (split não saiu: entram), os Pix com split (fora),
      // dinheiro na entrega (fora: só venda online paga comissão) e uma cancelada (fora).
      await admin().put(`/admin/commission/tenants/${tenantId}`).send({ bps: 0, fixedCents: 0 }).expect(200);
      for (const k of ['semSplit1', 'semSplit2']) {
        const o = await order('PIX');
        await http().post(`/public/orders/${o.body.trackingCode}/simulate-payment`).expect(200);
        ids[k] = o.body.trackingCode;
      }
      await admin().put(`/admin/commission/tenants/${tenantId}`).send({ useDefault: true }).expect(200);
      await order('CASH_ON_DELIVERY');
      const canc = await order('PIX');
      await http().post(`/public/orders/${canc.body.trackingCode}/simulate-payment`).expect(200);
      await prisma.order.updateMany({ where: { trackingCode: canc.body.trackingCode }, data: { status: 'CANCELLED', platformFeeCents: 0 } });
      await prisma.order.updateMany({ where: { tenantId }, data: { createdAt: lastMonth } });
    });

    it('prévia: só as vendas online sem split, com a taxa de hoje', async () => {
      const r = (await admin().get(`/admin/commission/billing/preview?month=${month}`)).body;
      const row = r.rows.find((x: { tenantId: string }) => x.tenantId === tenantId);
      expect(row).toMatchObject({ sales: 2, salesCents: 10000, commissionCents: 300, invoiced: false, hasCnpj: false });
      expect(r.canClose).toBe(true);
    });

    it('não fecha o mês corrente', async () => {
      const now = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date()).slice(0, 7);
      expect((await admin().post('/admin/commission/billing/close').send({ month: now })).status).toBe(400);
    });

    it('sem CNPJ a fatura fica sem cobrança; com CNPJ reenvia ao Asaas da GestorPec', async () => {
      const list = (await admin().post('/admin/commission/billing/close').send({ month })).body;
      const inv = list.find((i: { tenantId: string }) => i.tenantId === tenantId);
      expect(inv).toMatchObject({ salesCount: 2, salesCents: 10000, amountCents: 300, sent: false, status: 'OPEN' });
      expect(inv.billingError).toContain('CNPJ');
      ids.inv = inv.id;
      // Fechar de novo não duplica.
      await admin().post('/admin/commission/billing/close').send({ month });
      expect(await prisma.commissionInvoice.count({ where: { tenantId, month } })).toBe(1);

      await http().patch(`/admin/tenants/${tenantId}`).set('Authorization', `Bearer ${adminToken}`).send({ cnpj: '11222333000181' });
      const sent = (await admin().post(`/admin/commission/invoices/${inv.id}/send`)).body;
      expect(sent).toMatchObject({ sent: true, billingError: null, invoiceUrl: 'https://sandbox.asaas.com/i/fatura' });
      const pay = asaasCalls.find((c) => c.method === 'POST' && c.url.endsWith('/payments') && (c.body as { externalReference?: string }).externalReference === inv.id);
      expect(pay?.url).toContain('api.asaas.com/v3'); // ASAAS_PLATFORM_SANDBOX não ligado = produção
      expect(pay?.body).toMatchObject({ customer: 'cus_rest', billingType: 'UNDEFINED', value: 3, externalReference: inv.id });
    });

    it('relatório da fatura: cada venda com a origem; o dono vê só as dele', async () => {
      const d = (await admin().get(`/admin/commission/invoices/${ids.inv}`)).body;
      expect(d.orders).toHaveLength(2);
      expect(d.orders[0]).toMatchObject({ origin: 'Cardápio Digital', totalCents: 5000, commissionCents: 150 });
      const mine = (await owner().get('/commission-invoices')).body;
      expect(mine.invoices.map((i: { id: string }) => i.id)).toEqual([ids.inv]);
      expect(mine.blocked).toBe(false);
      expect((await owner().get(`/commission-invoices/${ids.inv}`)).body.orders).toHaveLength(2);
    });

    it('financeiro do restaurante: conta a pagar 2.6 em aberto; o webhook da GestorPec dá baixa', async () => {
      const sync = app.get(GestaoSyncService);
      await sync.processPending(tenantId);
      const key = `cominv:${ids.inv}:platform`;
      expect(await prisma.financialEntry.findFirst({ where: { tenantId, externalKey: key } })).toMatchObject({ status: 'OPEN', amountCents: 300 });
      const ext = (await prisma.commissionInvoice.findUniqueOrThrow({ where: { id: ids.inv } })).externalId;
      expect((await http().post('/public/webhooks/asaas-platform').set('asaas-access-token', 'errado').send({ event: 'PAYMENT_RECEIVED', payment: { id: ext } })).status).toBe(401);
      await http().post('/public/webhooks/asaas-platform').set('asaas-access-token', 'w'.repeat(40)).send({ event: 'PAYMENT_RECEIVED', payment: { id: ext } }).expect(200);
      expect((await admin().get(`/admin/commission/invoices/${ids.inv}`)).body.invoice.status).toBe('PAID');
      await sync.processPending(tenantId);
      expect(await prisma.financialEntry.findFirst({ where: { tenantId, externalKey: key } })).toMatchObject({ status: 'PAID' });
    });

    it('atraso: aviso para o dono e bloqueio só se ligado', async () => {
      // Nova fatura vencida há 20 dias.
      await prisma.commissionInvoice.update({ where: { id: ids.inv }, data: { status: 'OPEN', dueDate: new Date(Date.now() - 20 * 86_400_000) } });
      let mine = (await owner().get('/commission-invoices')).body;
      expect(mine).toMatchObject({ overdue: true, blocked: false });
      expect((await order('PIX')).status).toBe(201);
      await admin().put('/admin/commission/billing/settings').send({ invoiceDueDays: 5, blockOnOverdue: true, blockAfterDays: 10 }).expect(200);
      mine = (await owner().get('/commission-invoices')).body;
      expect(mine.blocked).toBe(true);
      const blocked = await order('PIX');
      expect(blocked.status).toBe(400);
      expect(blocked.body.message).toContain('não está recebendo pedidos');
      await admin().put('/admin/commission/billing/settings').send({ invoiceDueDays: 5, blockOnOverdue: false, blockAfterDays: 10 });
    });

    it('cancelar libera as vendas para uma nova fatura', async () => {
      const c = (await admin().post(`/admin/commission/invoices/${ids.inv}/cancel`)).body;
      expect(c.status).toBe('CANCELLED');
      expect(await prisma.order.count({ where: { commissionInvoiceId: ids.inv } })).toBe(0);
      const list = (await admin().post('/admin/commission/billing/close').send({ month })).body;
      expect(list.find((i: { tenantId: string }) => i.tenantId === tenantId)).toMatchObject({ amountCents: 300, status: 'OPEN', sent: true });
    });
    it('mensalidade do plano entra na fatura (depois do teste grátis) e vai para o financeiro em 8.2', async () => {
      const plans = (await admin().get('/admin/plans')).body;
      const g360 = plans.find((p: { name: string }) => p.name === 'Gestão 360');
      const other = (await admin().post('/admin/tenants').send({ name: 'Bistrô Mensalidade', cnpj: '11444777000161', planId: g360.id })).body.id;
      ids.other = other;
      // Recém-cadastrado: ainda em teste no mês passado, sem mensalidade.
      let row = (await admin().get(`/admin/commission/billing/preview?month=${month}`)).body.rows.find((x: { tenantId: string }) => x.tenantId === other);
      expect(row).toMatchObject({ planName: 'Gestão 360', planFeeCents: 0 });
      // Cadastrado há dois meses: mês passado cheio.
      await prisma.tenant.update({ where: { id: other }, data: { createdAt: new Date(Date.now() - 70 * 86_400_000) } });
      row = (await admin().get(`/admin/commission/billing/preview?month=${month}`)).body.rows.find((x: { tenantId: string }) => x.tenantId === other);
      expect(row).toMatchObject({ sales: 0, commissionCents: 0, planFeeCents: 48900 });
      const list = (await admin().post('/admin/commission/billing/close').send({ month })).body;
      const inv = list.find((i: { tenantId: string }) => i.tenantId === other);
      expect(inv).toMatchObject({ salesCount: 0, amountCents: 48900, planFeeCents: 48900, planName: 'Gestão 360', sent: true });
      const pay = asaasCalls.filter((c) => c.method === 'POST' && c.url.endsWith('/payments')).at(-1);
      expect(pay?.body).toMatchObject({ value: 489, externalReference: inv.id });
      expect(String(pay?.body?.description)).toContain('mensalidade Gestão 360');
      await app.get(GestaoSyncService).processPending(other);
      expect(await prisma.financialEntry.findFirst({ where: { tenantId: other, externalKey: `cominv:${inv.id}:plan` }, include: { account: true } })).toMatchObject({
        amountCents: 48900,
        status: 'OPEN',
        account: { code: '8.2' },
      });
      expect(await prisma.financialEntry.count({ where: { tenantId: other, externalKey: `cominv:${inv.id}:platform` } })).toBe(0);
    });

    it('módulo avulso fora do plano soma na mensalidade; início da cobrança gravado no fechamento da venda', async () => {
      await admin().put(`/admin/tenants/${ids.other}/modules/redes`).send({ active: true }).expect(200);
      // Ligado hoje: o mês passado não muda.
      let row = (await admin().get(`/admin/commission/billing/preview?month=${month}`)).body.rows.find((x: { tenantId: string }) => x.tenantId === ids.other);
      expect(row.planFeeCents).toBe(48900);
      // Ligado há mais de um mês, e começou a pagar no dia 16: cobra só os dias restantes.
      await prisma.tenantModule.updateMany({ where: { tenantId: ids.other }, data: { startsAt: new Date(Date.now() - 70 * 86_400_000) } });
      await prisma.tenantBillingSnapshot.deleteMany({ where: { tenantId: ids.other } });
      await prisma.tenant.update({ where: { id: ids.other }, data: { billingStartsAt: new Date(`${month}-16T12:00:00Z`) } });
      row = (await admin().get(`/admin/commission/billing/preview?month=${month}`)).body.rows.find((x: { tenantId: string }) => x.tenantId === ids.other);
      const days = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
      expect(row.planName).toBe('Gestão 360 + Redes sociais');
      expect(row.planFeeCents).toBe(Math.round(((48900 + 149000) * (days - 15)) / days));
    });

    it('comissão do plano vale para quem não tem taxa própria', async () => {
      const plans = (await admin().get('/admin/plans')).body;
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { id, tenants, ...g360 } = plans.find((p: { name: string }) => p.name === 'Gestão 360');
      await admin().put(`/admin/plans/${id}`).send({ ...g360, commissionBps: 199, commissionFixedCents: 0 }).expect(200);
      const rows = (await admin().get(`/admin/commission/report?from=${today}&to=${today}`)).body.rows;
      expect(rows.find((r: { name: string }) => r.name === 'Bistrô Mensalidade')).toMatchObject({ bps: 199, planRate: 'Gestão 360', custom: false });
      await admin().put(`/admin/plans/${id}`).send({ ...g360, commissionBps: null, commissionFixedCents: null }).expect(200);
    });
  });
});
