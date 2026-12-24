import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import ExcelJS from 'exceljs';
import { testCnpj } from './cnpj';

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';
process.env.PAYMENTS_FAKE_ENABLED = 'true';
process.env.SALES_FAKE_SIGNATURE = 'true';
delete process.env.RESEND_API_KEY;
/* eslint-disable @typescript-eslint/no-require-imports */
const { AppModule } = require('../src/app.module');
const { setupApp } = require('../src/setup-app');
const { PrismaService } = require('../src/prisma/prisma.service');
const { CommissionBillingService } = require('../src/comissao/commission-billing.service');
const { VendasService } = require('../src/vendas/vendas.service');
const { GestaoSyncService } = require('../src/gestao/gestao-sync.service');
const { previousMonth } = require('../src/comissao/billing-rules');

describe('Painel ADM: acesso, faturas e fechamento da venda (e2e)', () => {
  let app: INestApplication; let prisma: any; let admin: string; let seller: string; let plans: any[];
  const month = previousMonth();
  const http = () => request(app.getHttpServer());
  const as = (t: string, tenant?: string) => {
    const w = (r: request.Test) => { r.set('Authorization', `Bearer ${t}`); if (tenant) r.set('x-tenant-id', tenant); return r; };
    return { get: (u: string) => w(http().get(u)), post: (u: string) => w(http().post(u)), put: (u: string) => w(http().put(u)), patch: (u: string) => w(http().patch(u)), del: (u: string) => w(http().delete(u)) };
  };
  const login = async (email: string, password: string) => http().post('/auth/login').send({ email, password });
  const pays = new Map<string, any>(); let customers = 0; const customerDocs: string[] = []; let down = false; let slow = 0;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const fake = async (url: string, init: { method: string; body?: string }) => {
    const body = init.body ? JSON.parse(init.body) : undefined; const u = new URL(url);
    if (down) return { ok: false, status: 503, text: async () => '{"errors":[{"description":"fora do ar"}]}' };
    const path = u.pathname.replace(/^\/(api\/)?v3/, ''); let json: any;
    if (path === '/customers' && init.method === 'GET') json = { data: [] };
    else if (path === '/customers') { customerDocs.push(body.cpfCnpj); json = { id: `cus_${++customers}` }; }
    else if (path === '/payments' && init.method === 'GET') json = { data: [...pays.values()].filter((x) => x.externalReference === u.searchParams.get('externalReference')) };
    else if (path === '/payments') { await wait(slow); json = { id: `pay_adm_${pays.size + 1}`, value: body.value, customer: body.customer, status: 'PENDING', externalReference: body.externalReference, invoiceUrl: 'https://x/i' }; pays.set(json.id, json); }
    else if (path.endsWith('/pixQrCode')) json = { encodedImage: 'aW1n', payload: '000201pix' };
    else if (init.method === 'DELETE') { pays.get(path.split('/')[2]).deleted = true; json = { deleted: true }; }
    else json = pays.get(path.split('/')[2]);
    return { ok: true, status: 200, text: async () => JSON.stringify(json) };
  };
  const hook = (event: string, id: string) => http().post('/public/webhooks/asaas-platform').set('asaas-access-token', 'w'.repeat(40)).send({ event, payment: { id } });
  let seq = 0; const cnpj = () => testCnpj(Date.now() + 3_000_000 + seq++);
  const old = () => new Date(Date.now() - 100 * 86_400_000);
  const store = async (name: string, planName = 'Gestão 360') => {
    const t = (await as(admin).post('/admin/tenants').send({ name, cnpj: cnpj(), planId: plans.find((p) => p.name === planName).id })).body;
    await prisma.tenant.update({ where: { id: t.id }, data: { createdAt: old() } });
    await prisma.tenantModule.updateMany({ where: { tenantId: t.id }, data: { startsAt: old() } });
    return t.id as string;
  };
  const row = async (id: string) => (await as(admin).get(`/admin/commission/billing/preview?month=${month}`)).body.rows.find((r: any) => r.tenantId === id);
  const close = async (id: string) => { await as(admin).post('/admin/commission/billing/close').send({ month }).expect(201); return prisma.commissionInvoice.findFirstOrThrow({ where: { tenantId: id, month, status: { not: 'CANCELLED' } } }); };
  const signedSale = async (name: string, over: any = {}, doc = cnpj()) => {
    const phone = `659${String(70000000 + seq++)}`;
    const lead = (await as(seller).post('/sales/leads').send({ restaurantName: name, contactName: 'Zé', phone })).body;
    const plan = plans.find((p) => p.name === (over.planName ?? 'Gestão 360'));
    const { planName: _x, ...rest } = over;
    const p = (await as(admin).post(`/sales/leads/${lead.id}/proposals`).send({ planId: plan.id, moduleCodes: [], discountMonthlyCents: 0, discountSetupCents: 0, ...rest }));
    if (p.status !== 201) throw new Error(JSON.stringify(p.body));
    const data = { legalName: `${name} LTDA`, cnpj: doc, responsibleName: 'Zé Souza', responsibleCpf: '12345678909', responsibleEmail: `d${seq++}-${Date.now()}@t.test`, responsiblePhone: '65999991234', address: 'Rua A, 10, Cuiabá-MT', password: 'senha-do-ze-1' };
    const base = `/sales/proposals/${p.body.id}/contract`;
    const rev = await as(admin).post(`${base}/review`).send(data); if (rev.status !== 201) throw new Error(JSON.stringify(rev.body));
    const s = await as(admin).post(`${base}/sign`).send({ ...data, accepted: true, reviewHash: rev.body.reviewHash, signature: [[[0.1, 0.4], [0.5, 0.2], [0.8, 0.7]]] });
    if (s.status !== 201) throw new Error(JSON.stringify(s.body));
    const token = p.body.link.split('/proposta/')[1]; await http().get(`/public/sales/proposals/${token}/pix`);
    const charge = await prisma.salesCharge.findFirstOrThrow({ where: { proposalId: p.body.id } });
    return { p: p.body, charge, data, plan };
  };
  const pay = async (id: string) => { pays.get(id).status = 'RECEIVED'; return hook('PAYMENT_RECEIVED', id); };

  beforeAll(async () => {
    process.env.ASAAS_PLATFORM_API_KEY = '$aact_teste'; process.env.ASAAS_PLATFORM_WEBHOOK_TOKEN = 'w'.repeat(40);
    const m = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = m.createNestApplication(); setupApp(app); await app.init(); prisma = app.get(PrismaService);
    app.get(CommissionBillingService).fetchImpl = fake; app.get(VendasService).fetchImpl = fake;
    admin = (await login('admin@delivery360.local', 'admin123')).body.accessToken;
    plans = (await as(admin).get('/admin/plans')).body;
    await as(admin).post('/admin/staff').send({ name: 'Vend', email: 'vend@adm.test', password: 'vende-muito-1', staffRole: 'SELLER' });
    await prisma.commissionInvoice.updateMany({ where: { status: 'OPEN' }, data: { status: 'CANCELLED' } }); await prisma.tenant.updateMany({ data: { status: 'CANCELLED' } }); // tira as lojas do seed do fechamento
    seller = (await login('vend@adm.test', 'vende-muito-1')).body.accessToken;
  });
  afterAll(async () => { delete process.env.ASAAS_PLATFORM_API_KEY; delete process.env.ASAAS_PLATFORM_WEBHOOK_TOKEN; /* fora do fechamento dos outros testes */ await prisma.tenantBillingSnapshot.deleteMany(); await prisma.salesSettings.deleteMany(); await prisma.commissionInvoice.updateMany({ where: { status: 'OPEN' }, data: { status: 'CANCELLED' } }); await prisma.tenant.updateMany({ data: { status: 'CANCELLED' } }); await app.close(); });

  describe('acesso', () => {
    let mgr: string; let mgrId: string; let loja: string; let owner: any;
    const newUser = (email: string, role: string) => ({ name: 'Pessoa', email, password: 'senha-antiga-1', role });
    beforeAll(async () => {
      mgrId = (await as(admin).post('/admin/staff').send({ name: 'Gestor', email: 'gestor@adm.test', password: 'gestor-1234', staffRole: 'ACCOUNT_MANAGER' })).body.id;
      mgr = (await login('gestor@adm.test', 'gestor-1234')).body.accessToken; loja = await store('Loja da carteira');
      await as(admin).put(`/admin/tenants/${loja}/account-managers`).send({ userIds: [mgrId] }).expect(200);
      await as(admin).post(`/admin/tenants/${loja}/users`).send(newUser('dono@adm.test', 'OWNER')).expect(201);
      owner = await prisma.user.findUnique({ where: { email: 'dono@adm.test' } });
    });

    it('gestor de conta não cria nem remove dono e gerente; cuida só dos outros', async () => {
      expect((await as(mgr).post(`/admin/tenants/${loja}/users`).send(newUser('porta@adm.test', 'OWNER'))).status).toBe(403);
      expect((await as(mgr).post(`/admin/tenants/${loja}/users`).send(newUser('porta@adm.test', 'MANAGER'))).status).toBe(403);
      expect((await as(mgr).del(`/admin/tenants/${loja}/users/${owner.id}`)).status).toBe(403);
      await as(mgr).post(`/admin/tenants/${loja}/users`).send(newUser('garcom@adm.test', 'WAITER')).expect(201);
      const w = await prisma.user.findUnique({ where: { email: 'garcom@adm.test' } });
      await as(mgr).del(`/admin/tenants/${loja}/users/${w.id}`).expect(200);
      expect((await as(mgr).patch(`/admin/tenants/${loja}`).send({ monthlyDiscountCents: 100 })).status).toBe(403);
    });

    it('senha trocada pela equipe derruba a sessão aberta', async () => {
      const t = (await login('dono@adm.test', 'senha-antiga-1')).body.accessToken;
      await as(t).get('/auth/me').expect(200);
      await as(admin).patch(`/admin/tenants/${loja}/users/${owner.id}`).send({ name: 'Dono', email: 'dono@adm.test', role: 'OWNER', password: 'senha-nova-123' }).expect(200);
      expect((await as(t).get('/auth/me')).status).toBe(401);
    });

    it('cada pessoa troca a própria senha: as outras sessões caem e esta continua', async () => {
      const other = (await login('dono@adm.test', 'senha-nova-123')).body.accessToken;
      const t = (await login('dono@adm.test', 'senha-nova-123')).body.accessToken;
      expect((await as(t).post('/auth/password').send({ password: 'errada', newPassword: 'outra-senha-1' })).status).toBe(400);
      expect((await as(t).post('/auth/password').send({ password: 'senha-nova-123', newPassword: 'curta' })).status).toBe(400);
      const r = await as(t).post('/auth/password').send({ password: 'senha-nova-123', newPassword: 'outra-senha-1' }).expect(200);
      expect((await as(other).get('/auth/me')).status).toBe(401);
      await as(r.body.accessToken).get('/auth/me').expect(200);
      expect((await login('dono@adm.test', 'outra-senha-1')).status).toBe(200);
    });

    it('equipe: muda nome, função e senha, e desativar tira o acesso na hora', async () => {
      expect((await as(mgr).patch(`/admin/staff/${mgrId}`).send({ staffRole: 'SUPER_ADMIN' })).status).toBe(403);
      expect((await as(admin).patch(`/admin/staff/${owner.id}`).send({ staffRole: 'SUPER_ADMIN' })).status).toBe(404); // cliente não vira equipe
      expect((await as(admin).patch(`/admin/staff/${mgrId}`).send({ active: null })).status).toBe(400);
      await as(admin).patch(`/admin/staff/${mgrId}`).send({ name: 'Gestor Novo', password: 'gestor-novo-1' }).expect(200);
      expect((await as(mgr).get('/admin/tenants')).status).toBe(401);
      const t = (await login('gestor@adm.test', 'gestor-novo-1')).body.accessToken;
      const off = await as(admin).patch(`/admin/staff/${mgrId}`).send({ active: false }).expect(200);
      expect(off.body).toMatchObject({ name: 'Gestor Novo', active: false });
      expect((await as(t).get('/admin/tenants')).status).toBe(401);
      expect((await login('gestor@adm.test', 'gestor-novo-1')).status).toBe(401);
      await as(admin).patch(`/admin/staff/${mgrId}`).send({ active: true, staffRole: 'SELLER' }).expect(200);
      expect(await prisma.accountManagerTenant.count({ where: { userId: mgrId } })).toBe(0);
    });

    it('sempre sobra um super admin, mesmo com dois se desativando ao mesmo tempo', async () => {
      const me = (await as(admin).get('/auth/me')).body.id;
      expect((await as(admin).patch(`/admin/staff/${me}`).send({ active: false })).status).toBe(400);
      expect((await as(admin).patch(`/admin/staff/${me}`).send({ staffRole: 'SELLER' })).status).toBe(400);
      const b = (await as(admin).post('/admin/staff').send({ name: 'Outro', email: 'outro@adm.test', password: 'outro-1234', staffRole: 'SUPER_ADMIN' })).body;
      const tb = (await login('outro@adm.test', 'outro-1234')).body.accessToken;
      const r = await Promise.all([as(admin).patch(`/admin/staff/${b.id}`).send({ active: false }), as(tb).patch(`/admin/staff/${me}`).send({ active: false })]);
      expect(r.filter((x) => x.status === 200)).toHaveLength(1);
      const left = await prisma.user.findMany({ where: { id: { in: [me, b.id] }, active: true } });
      expect(left).toHaveLength(1);
      await prisma.user.update({ where: { id: me }, data: { active: true } });
      await prisma.user.update({ where: { id: b.id }, data: { active: false } });
    });

    it('login certo e errado ficam no registro de acessos, fora da lista de mudanças', async () => {
      await login('admin@delivery360.local', 'errada-1234'); await login('admin@delivery360.local', 'admin123'); await login('ninguem@adm.test', 'x');
      const acessos = (await as(admin).get('/admin/audit-logs?tipo=acessos&take=2')).body;
      expect(acessos.map((l: any) => l.action)).toEqual(['auth.login', 'auth.login_failed']);
      expect(acessos[1].after).toMatchObject({ reason: 'senha errada' });
      expect(JSON.stringify(acessos)).not.toContain('errada-1234');
      const outras = (await as(admin).get('/admin/audit-logs?take=500')).body;
      expect(outras.some((l: any) => l.action.startsWith('auth.login'))).toBe(false);
    });

    it('e-mail que já tem conta: avisa que a senha digitada não foi usada', async () => {
      const b = await store('Segunda loja');
      const r = await as(admin).post(`/admin/tenants/${b}/users`).send({ ...newUser('dono@adm.test', 'OWNER'), password: 'segunda-1234' }).expect(201);
      expect(r.body.userNotice).toContain('A senha digitada não foi usada');
      expect((await as(admin).post(`/admin/tenants/${b}/users`).send(newUser('novo@adm.test', 'WAITER')).expect(201)).body.userNotice).toBeNull();
    });
  });

  describe('faturas', () => {
    const inv = (id: string) => prisma.commissionInvoice.findUniqueOrThrow({ where: { id } });
    const alive = (ref: string) => [...pays.values()].filter((p) => p.externalReference === ref && !p.deleted);

    it('cancelar uma fatura já paga no Asaas dá baixa em vez de cancelar', async () => {
      const id = await store('Dupla'); const i = await close(id); pays.get(i.externalId).status = 'RECEIVED';
      const c = await as(admin).post(`/admin/commission/invoices/${i.id}/cancel`);
      expect(c.status).toBe(409); expect(c.body.message).toContain('já foi paga');
      expect((await inv(i.id)).status).toBe('PAID');
      await as(admin).post('/admin/commission/billing/close').send({ month }).expect(201);
      expect(await prisma.commissionInvoice.count({ where: { tenantId: id } })).toBe(1);
    });

    it('Asaas fora do ar: não cancela nem dá baixa; quando volta, cancela e apaga a cobrança', async () => {
      const id = await store('Fora do ar'); const i = await close(id); down = true;
      expect((await as(admin).post(`/admin/commission/invoices/${i.id}/cancel`)).status).toBe(409);
      expect((await as(admin).post(`/admin/commission/invoices/${i.id}/paid`)).status).toBe(409);
      down = false; expect((await inv(i.id)).status).toBe('OPEN');
      await as(admin).post(`/admin/commission/invoices/${i.id}/cancel`).expect(200);
      expect((await inv(i.id)).status).toBe('CANCELLED'); expect(alive(i.id)).toHaveLength(0);
    });

    it('resposta perdida: cancelar acha a cobrança pela referência e apaga', async () => {
      const id = await store('Resposta perdida'); const i = await close(id);
      await prisma.commissionInvoice.update({ where: { id: i.id }, data: { externalId: null, invoiceUrl: null } });
      await as(admin).post(`/admin/commission/invoices/${i.id}/cancel`).expect(200);
      expect(alive(i.id)).toHaveLength(0);
    });

    it('marcar paga apaga a cobrança do Asaas; pago depois de cancelada fica anotado', async () => {
      const id = await store('Manual'); const i = await close(id);
      await as(admin).post(`/admin/commission/invoices/${i.id}/paid`).expect(200);
      expect((await inv(i.id)).status).toBe('PAID'); expect(alive(i.id)).toHaveLength(0);
      const o = await store('Tarde'); const j = await close(o); await as(admin).post(`/admin/commission/invoices/${j.id}/cancel`).expect(200);
      await pay(j.externalId).then((r) => expect(r.status).toBe(200)); await hook('PAYMENT_RECEIVED', j.externalId);
      expect((await inv(j.id)).billingError).toContain('depois de cancelada');
      expect(await prisma.auditLog.count({ where: { action: 'commission.invoice_paid_after_cancel', entityId: j.id } })).toBe(1);
    });

    it('estorno da fatura mensal reabre a conta (e o financeiro); contestação ganha paga de novo', async () => {
      const id = await store('Estorno'); const i = await close(id); await pay(i.externalId); const sync = app.get(GestaoSyncService);
      pays.get(i.externalId).status = 'CHARGEBACK_REQUESTED'; await hook('PAYMENT_CHARGEBACK_REQUESTED', i.externalId).expect(200); await hook('PAYMENT_CHARGEBACK_DISPUTE', i.externalId).expect(200);
      const open = await inv(i.id); expect(open).toMatchObject({ status: 'OPEN', externalId: null, paidAt: null }); expect(+open.dueDate).toBeGreaterThan(Date.now());
      await sync.processPending(id); const entry = () => prisma.financialEntry.findMany({ where: { tenantId: id, externalKey: `cominv:${i.id}:plan` } });
      expect(await entry()).toMatchObject([{ status: 'OPEN', amountCents: 48900 }]);
      const sent = (await as(admin).post(`/admin/commission/invoices/${i.id}/send`)).body; expect(sent.sent).toBe(true); const nova = (await inv(i.id)).externalId; expect(nova).not.toBe(i.externalId);
      await pay(i.externalId); // a contestação foi ganha: o pagamento antigo volta a valer
      expect(await inv(i.id)).toMatchObject({ status: 'PAID', externalId: i.externalId }); expect(pays.get(nova).deleted).toBe(true);
      await sync.processPending(id); expect(await entry()).toMatchObject([{ status: 'PAID' }]);
    });

    it('dois cliques em enviar criam uma cobrança só; fechar o mês em dobro não dá erro', async () => {
      const id = await store('Dois cliques'); const i = await close(id); pays.get(i.externalId).deleted = true;
      await prisma.commissionInvoice.update({ where: { id: i.id }, data: { externalId: null, billingError: 'rede' } }); slow = 60;
      await Promise.all([1, 2].map(() => as(admin).post(`/admin/commission/invoices/${i.id}/send`))); expect(alive(i.id)).toHaveLength(1);
      const a = await store('Fechar 2x a'); const b = await store('Fechar 2x b');
      const r = await Promise.all([1, 2, 3].map(() => as(admin).post('/admin/commission/billing/close').send({ month }))); slow = 0;
      expect(r.map((x) => x.status)).toEqual([201, 201, 201]);
      const all = await prisma.commissionInvoice.findMany({ where: { tenantId: { in: [a, b] } } }); expect(all).toHaveLength(2);
      for (const x of all) { expect(x.externalId).toBeTruthy(); expect(alive(x.id)).toHaveLength(1); }
    });

    it('fatura criada e não enviada (queda no meio) sai no próximo fechamento', async () => {
      const id = await store('Queda'); const i = await close(id); pays.get(i.externalId).deleted = true;
      await prisma.commissionInvoice.update({ where: { id: i.id }, data: { externalId: null } });
      expect((await close(id)).externalId).toBeTruthy();
    });

    it('trocou o CNPJ: a próxima cobrança sai no cadastro novo', async () => {
      const id = await store('Mudou CNPJ'); const i = await close(id); const novo = cnpj();
      await as(admin).patch(`/admin/tenants/${id}`).send({ cnpj: novo }).expect(200);
      await as(admin).post(`/admin/commission/invoices/${i.id}/cancel`).expect(200); const n = await close(id);
      expect(pays.get(n.externalId).customer).not.toBe(pays.get(i.externalId).customer); expect(customerDocs).toContain(novo);
    });
  });

  describe('mensalidade', () => {
    const paid = () => plans.filter((p) => p.monthlyCents > 0).sort((a, b) => a.monthlyCents - b.monthlyCents);

    it('módulo em teste grátis não é cobrado; contratado depois, conta a partir do dia', async () => {
      const id = await store('Teste gratis');
      await as(admin).put(`/admin/tenants/${id}/modules/redes`).send({ active: true, endsAt: new Date(Date.now() + 10 * 86_400_000).toISOString() }).expect(200);
      await prisma.tenantBillingSnapshot.deleteMany({ where: { tenantId: id } }); await prisma.tenantModule.updateMany({ where: { tenantId: id }, data: { startsAt: old() } });
      expect((await row(id)).planFeeCents).toBe(48900);
      await prisma.tenantModule.updateMany({ where: { tenantId: id, moduleCode: 'redes' }, data: { endsAt: new Date(Date.now() - 86_400_000) } }); // teste venceu
      const r = (await as(admin).put(`/admin/tenants/${id}/modules/redes`).send({ active: true }).expect(200)).body.modules.find((m: any) => m.code === 'redes');
      expect(r).toMatchObject({ active: true, endsAt: null }); expect(+new Date(r.startsAt)).toBeGreaterThan(Date.now() - 60_000);
      await prisma.tenantBillingSnapshot.deleteMany({ where: { tenantId: id } }); expect((await row(id)).planFeeCents).toBe(48900);
    });

    it('trocar o plano, o preço ou suspender hoje não muda o mês passado; dá para recalcular', async () => {
      const id = await store('Troca'); const other = paid().find((p) => p.monthlyCents !== 48900);
      await as(admin).put(`/admin/tenants/${id}/plan`).send({ planId: other.id }).expect(200); expect(await row(id)).toMatchObject({ planFeeCents: 48900, planName: 'Gestão 360', frozen: true });
      await as(admin).patch(`/admin/tenants/${id}`).send({ status: 'SUSPENDED' }).expect(200); expect((await row(id)).planFeeCents).toBe(48900);
      await as(admin).patch(`/admin/tenants/${id}`).send({ status: 'ACTIVE' }).expect(200);
      const r = await as(admin).post('/admin/commission/billing/recalculate').send({ tenantId: id, month }).expect(200);
      expect(r.body.rows.find((x: any) => x.tenantId === id)).toMatchObject({ planFeeCents: other.monthlyCents, frozen: false });
      const p = await store('Preço'); const { id: planId, tenants: _t, ...g } = plans.find((x) => x.name === 'Gestão 360');
      await as(admin).put(`/admin/plans/${planId}`).send({ ...g, monthlyCents: 59900 }).expect(200); expect((await row(p)).planFeeCents).toBe(48900);
      await as(admin).put(`/admin/plans/${planId}`).send(g).expect(200);
    });

    it('desconto mensal do contrato sai da fatura', async () => {
      await as(admin).put('/admin/sales/settings').send({ maxDiscountBps: 1000, sellerCommissionBps: 500, proposalValidDays: 7 });
      const s = await signedSale('Desconto', { discountMonthlyCents: 4000 }); expect((await pay(s.charge.asaasPaymentId)).status).toBe(200);
      const t = await prisma.tenant.findUniqueOrThrow({ where: { cnpj: s.data.cnpj } }); expect(t.monthlyDiscountCents).toBe(4000);
      await prisma.tenant.update({ where: { id: t.id }, data: { status: 'ACTIVE', billingStartsAt: old(), createdAt: old() } });
      expect((await row(t.id)).planFeeCents).toBe(s.plan.monthlyCents - 4000);
    });

    it('anual à vista: subir para um plano mais caro cobra a diferença desde a troca', async () => {
      const [cheap] = paid(); const top = paid().at(-1); const until = new Date(Date.now() + 200 * 86_400_000);
      const id = await store('Anual', cheap.name); await prisma.tenant.update({ where: { id }, data: { prepaidUntil: until, billingStartsAt: until, prepaidModuleCodes: cheap.modules, prepaidPlanId: cheap.id } });
      expect((await row(id)).planFeeCents).toBe(0);
      await as(admin).put(`/admin/tenants/${id}/plan`).send({ planId: top.id }).expect(200); expect((await row(id)).planFeeCents).toBe(0); // trocou hoje
      await prisma.tenantBillingSnapshot.deleteMany({ where: { tenantId: id } }); await prisma.tenant.update({ where: { id }, data: { planChangedAt: old() } });
      expect((await row(id)).planFeeCents).toBe(top.monthlyCents - cheap.monthlyCents);
    });
  });

  describe('fechamento da venda', () => {
    const issues = async () => (await as(admin).get('/admin/sales/payment-issues')).body as any[];
    const resolve = (id: string, action: string) => as(admin).post(`/admin/sales/payment-issues/${id}/resolve`).send({ action });

    it('CNPJ cadastrado no admin depois da assinatura: pagamento registrado e contrato ligado ao restaurante', async () => {
      const doc = cnpj(); const s = await signedSale('Colisao', { discountMonthlyCents: 1000 }, doc); const t = (await as(admin).post('/admin/tenants').send({ name: 'Mesma loja no admin', cnpj: doc }).expect(201)).body;
      expect([(await pay(s.charge.asaasPaymentId)).status, (await hook('PAYMENT_RECEIVED', s.charge.asaasPaymentId)).status]).toEqual([200, 200]);
      expect((await prisma.salesCharge.findUnique({ where: { id: s.charge.id } })).status).toBe('PAID');
      const mine = (await issues()).filter((x) => x.id === s.charge.id); expect(mine).toMatchObject([{ issue: 'CNPJ_EXISTS', tenant: { id: t.id } }]);
      expect((await as(seller).get('/admin/sales/payment-issues')).status).toBe(403);
      expect((await resolve(s.charge.id, 'END_COVERAGE')).status).toBe(400);
      const r = await Promise.all([resolve(s.charge.id, 'LINK'), resolve(s.charge.id, 'LINK')]); expect(r.map((x) => x.status).sort()[0]).toBe(200); expect(r.filter((x) => x.status === 200)).toHaveLength(1);
      const after = await prisma.tenant.findUnique({ where: { id: t.id }, include: { memberships: true, modules: true } });
      expect(after).toMatchObject({ planId: s.plan.id, monthlyDiscountCents: 1000, memberships: [{ role: 'OWNER' }] }); expect(+after.billingStartsAt).toBeGreaterThan(Date.now());
      expect(after.modules.filter((m: any) => m.active).map((m: any) => m.moduleCode).sort()).toEqual([...s.plan.modules].sort());
      expect((await prisma.proposal.findUnique({ where: { id: s.p.id } })).status).toBe('PAID'); expect((await login(s.data.responsibleEmail, 'senha-do-ze-1')).status).toBe(200);
    });

    it('CNPJ repetido e o dinheiro devolvido: o aviso some sozinho', async () => {
      const doc = cnpj(); const s = await signedSale('Colisao 2', {}, doc); await as(admin).post('/admin/tenants').send({ name: 'Outra', cnpj: doc }).expect(201); await pay(s.charge.asaasPaymentId);
      pays.get(s.charge.asaasPaymentId).status = 'REFUNDED'; await hook('PAYMENT_REFUNDED', s.charge.asaasPaymentId).expect(200);
      expect((await issues()).some((x) => x.id === s.charge.id)).toBe(false);
    });

    it('estorno do fechamento avisa a equipe uma vez; dá para acabar com o período pago', async () => {
      const s = await signedSale('Fechou e estornou'); await pay(s.charge.asaasPaymentId); const t = await prisma.tenant.findUniqueOrThrow({ where: { cnpj: s.data.cnpj } });
      expect(+t.billingStartsAt).toBeGreaterThan(Date.now());
      pays.get(s.charge.asaasPaymentId).status = 'REFUNDED'; await hook('PAYMENT_REFUNDED', s.charge.asaasPaymentId).expect(200); await hook('PAYMENT_REFUNDED', s.charge.asaasPaymentId).expect(200);
      expect(await prisma.auditLog.count({ where: { action: 'sales.payment_reversed', entityId: s.charge.id } })).toBe(1);
      expect((await issues()).find((x) => x.id === s.charge.id)).toMatchObject({ issue: 'REVERSED', openedTenantId: t.id });
      await resolve(s.charge.id, 'END_COVERAGE').expect(200); expect(+(await prisma.tenant.findUnique({ where: { id: t.id } })).billingStartsAt).toBeLessThanOrEqual(Date.now());
      await hook('PAYMENT_REFUNDED', s.charge.asaasPaymentId).expect(200); expect((await issues()).some((x) => x.id === s.charge.id)).toBe(false);
    });
  });

  describe('entradas e cadastro', () => {
    it('valor inválido responde 400, nunca 500', async () => {
      const t = await store('Entradas'); const bad = '2026-99-99';
      const c = (await as(admin).post(`/admin/trafego/${t}/campanhas`).send({ name: 'Teste', platform: 'META', utmCampaign: 'teste' })).body;
      const calls: [string, request.Test][] = [
        ['relatorio', as(admin).get(`/admin/commission/report?from=${bad}&to=${bad}`)], ['performance', as(admin).get('/sales/performance?sellerId=abc')],
        ['leads status', as(admin).get('/sales/leads?status=XYZ')], ['leads vendedor', as(admin).get('/sales/leads?sellerId=abc')], ['visitas', as(admin).get('/sales/visits?result=XYZ')],
        ['status null', as(admin).patch(`/admin/tenants/${t}`).send({ status: null })], ['nome null', as(admin).patch(`/admin/tenants/${t}`).send({ name: null })],
        ['informe', as(admin).get(`/admin/informe-diario/${t}/previa.png?data=${bad}`)], ['trafego', as(admin).get(`/admin/trafego/${t}/resultados?from=${bad}&to=${bad}`)],
        ['retroativo', as(admin).post('/admin/sales/commissions/retroactive').send({ from: bad, to: bad })], ['métrica', as(admin).del(`/admin/trafego/campanhas/${c.id}/metricas/${bad}`)],
        ['prévia', as(admin).get('/admin/commission/billing/preview?month=2026-99')],
      ];
      const r: Record<string, number> = {}; for (const [k, q] of calls) r[k] = (await q).status;
      expect(r).toEqual(Object.fromEntries(calls.map(([k]) => [k, 400])));
      expect((await as(admin).get('/sales/visits?from=2026-99-99')).status).toBe(200);
      expect((await as(admin).get('/sales/leads?status=&sellerId=&q=')).status).toBe(200); // filtro vazio da tela
    });

    it('CNPJ: aceita com letras e com pontuação, recusa dígito errado, e a busca acha', async () => {
      const a = await as(admin).post('/admin/tenants').send({ name: 'Alfa', cnpj: '12.ABC.345/01DE-35' }); expect(a.status).toBe(201); expect(a.body.cnpj).toBe('12ABC34501DE35');
      expect((await as(admin).post('/admin/tenants').send({ name: 'Errado', cnpj: '11222333000199' })).status).toBe(400);
      expect((await as(admin).get('/admin/tenants?q=12.ABC.345/01DE-35')).body.map((t: any) => t.name)).toEqual(['Alfa']);
      expect((await as(admin).patch(`/admin/tenants/${a.body.id}`).send({ cnpj: null, legalName: null, email: null, phone: null })).body).toMatchObject({ cnpj: null, legalName: null });
    });

    it('apagar um dia dos números do anúncio fica na auditoria', async () => {
      const t = await store('Anuncio'); const c = (await as(admin).post(`/admin/trafego/${t}/campanhas`).send({ name: 'Teste', platform: 'META', utmCampaign: 'teste' })).body;
      await prisma.adMetric.create({ data: { campaignId: c.id, date: new Date('2026-12-01'), spendCents: 1000, impressions: 1, reach: 1, clicks: 1 } });
      await as(admin).del(`/admin/trafego/campanhas/${c.id}/metricas/2026-12-01`).expect(200);
      expect((await prisma.auditLog.findFirst({ where: { action: 'adCampaign.metric_delete', entityId: c.id } })).before).toMatchObject({ spendCents: 1000 });
    });

    it('planilha do iFood que explode ao abrir é recusada', async () => {
      const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('a'); const txt = 'A'.repeat(30_000);
      for (let i = 0; i < 1500; i++) ws.addRow([`${i}${txt}`]);
      const dataBase64 = Buffer.from(await wb.xlsx.writeBuffer()).toString('base64'); expect(dataBase64.length).toBeLessThan(4_800_000);
      const r = await as(admin).post('/sales/diagnostico/planilha').send({ fileName: 'a.xlsx', dataBase64 }); expect(r.status).toBe(400); expect(r.body.message).toContain('grande demais');
    });
  });
});
