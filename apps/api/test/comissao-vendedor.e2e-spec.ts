import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { testCnpj } from './cnpj';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';
process.env.SALES_FAKE_SIGNATURE = 'true';
delete process.env.RESEND_API_KEY;
delete process.env.ASAAS_PLATFORM_API_KEY;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaService } = require('../src/prisma/prisma.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { SellerCommissionService } = require('../src/vendas/seller-commission.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { monthOf } = require('@delivery360/shared');

describe('Comissões e metas do vendedor (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let adminToken: string;
  let ana: { id: string; token: string };
  let beto: { id: string; token: string };
  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${token}`),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${token}`),
  });
  const month = monthOf(new Date());
  let plan: { id: string; monthlyCents: number; setupCents: number; modules: string[] };
  let otherPlan: { id: string };
  let seq = 0;

  /** Lead → proposta → assinatura (fechamento). Devolve a proposta e o token público. */
  const close = async (who: { token: string }, opts: { discountMonthlyCents?: number; billingMode?: 'MONTHLY' | 'ANNUAL'; planId?: string } = {}) => {
    seq++;
    const lead = (await as(who.token).post('/sales/leads').send({ restaurantName: `Restaurante ${seq}`, contactName: 'Contato', phone: `6598888${String(seq).padStart(4, '0')}` })).body;
    const p = (await as(who.token).post(`/sales/leads/${lead.id}/proposals`).send({
      planId: opts.planId ?? plan.id, moduleCodes: [], discountMonthlyCents: opts.discountMonthlyCents ?? 0, discountSetupCents: 0, billingMode: opts.billingMode ?? 'MONTHLY',
    }));
    expect(p.status).toBe(201);
    const data = {
      legalName: `Restaurante ${seq} LTDA`, cnpj: testCnpj(Date.now() * 100 + seq), responsibleName: 'Dona Maria', responsibleCpf: '12345678909',
      responsibleEmail: `dono${seq}.${Date.now()}@comissao.test`, responsiblePhone: '65999990000', address: 'Rua A, 1, Cuiabá-MT', password: 'senha-forte-1',
    };
    const review = await as(who.token).post(`/sales/proposals/${p.body.id}/contract/review`).send(data);
    const s = await as(who.token).post(`/sales/proposals/${p.body.id}/contract/sign`).send({ ...data, accepted: true, reviewHash: review.body.reviewHash, signature: [[[0.1, 0.4], [0.5, 0.2], [0.8, 0.7]]] });
    expect(s.status).toBe(201);
    return { id: p.body.id as string, token: p.body.link.split('/proposta/')[1] as string, leadId: lead.id as string, body: p.body };
  };
  const commissionOf = (proposalId: string) => prisma.sellerCommission.findUniqueOrThrow({ where: { proposalId }, include: { entries: true } });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const mk = async (email: string) => {
      const r = await as(adminToken).post('/admin/staff').send({ name: email.split('@')[0], email, password: 'vende-muito-1', staffRole: 'SELLER' });
      expect(r.status).toBe(201);
      const token = (await http().post('/auth/login').send({ email, password: 'vende-muito-1' })).body.accessToken;
      return { id: r.body.id as string, token };
    };
    ana = await mk('ana@comissao.test');
    beto = await mk('beto@comissao.test');
    const catalog = (await as(adminToken).get('/sales/catalog')).body;
    const paid = catalog.plans.filter((p: { active: boolean; monthlyCents: number }) => p.active && p.monthlyCents > 0);
    plan = paid.find((p: { setupCents: number }) => p.setupCents > 0) ?? paid[0];
    otherPlan = paid.find((p: { id: string }) => p.id !== plan.id);
  });

  afterAll(async () => {
    await prisma.salesSettings.deleteMany();
    await app.close();
  });

  it('padrão comercial: sem regra = revisão; 0% é regra; precedência vendedor → plano → geral', async () => {
    let cfg = (await as(adminToken).get('/admin/sales/commission-config')).body;
    expect(cfg).toMatchObject({ defaultBps: null, ruleApproved: false, timezone: 'America/Cuiaba' });
    expect(cfg.plans.length).toBeGreaterThan(1);
    expect((await as(ana.token).get('/admin/sales/commission-config')).status).toBe(403);
    expect((await as(adminToken).put('/admin/sales/commission-config').send({ defaultBps: 10_001, ruleApproved: false, plans: [] })).status).toBe(400);

    // Sem regra nenhuma: o fechamento fica para revisão.
    const r = await close(ana);
    expect(await commissionOf(r.id)).toMatchObject({ rateBps: null, rateSource: 'NONE' });

    cfg = (await as(adminToken).put('/admin/sales/commission-config').send({ defaultBps: 500, ruleApproved: false, plans: [{ planId: otherPlan.id, bps: 0 }] })).body;
    expect(cfg.defaultBps).toBe(500);
    const rates = (await as(adminToken).put(`/admin/sales/sellers/${ana.id}/rates`).send({ rates: [{ planId: plan.id, bps: 1000 }] })).body;
    const row = rates.plans.find((p: { id: string }) => p.id === plan.id);
    expect(row).toMatchObject({ customBps: 1000, effectiveBps: 1000, source: 'SELLER_PLAN', planDefaultBps: 500, planDefaultSource: 'COMMERCIAL_DEFAULT' });
    expect(rates.plans.find((p: { id: string }) => p.id === otherPlan.id)).toMatchObject({ effectiveBps: 0, source: 'COMMERCIAL_PLAN' });
    // Beto herda o geral.
    expect((await as(adminToken).get(`/admin/sales/sellers/${beto.id}/rates`)).body.plans.find((p: { id: string }) => p.id === plan.id)).toMatchObject({ effectiveBps: 500, source: 'COMMERCIAL_DEFAULT' });
  });

  it('mensal com desconto: base = 1ª mensalidade líquida; taxa congelada no fechamento', async () => {
    const r = await close(ana, { discountMonthlyCents: 0 });
    const c = await commissionOf(r.id);
    expect(c).toMatchObject({ sellerId: ana.id, planId: plan.id, billingMode: 'MONTHLY', rateBps: 1000, rateSource: 'SELLER_PLAN', baseCents: plan.monthlyCents });
    expect(c.chargeTotalCents).toBe(plan.monthlyCents + plan.setupCents);
    // Mudar a taxa depois não muda o contrato fechado.
    await as(adminToken).put(`/admin/sales/sellers/${ana.id}/rates`).send({ rates: [{ planId: plan.id, bps: 2000 }] });
    expect((await commissionOf(r.id)).rateBps).toBe(1000);
    await as(adminToken).put(`/admin/sales/sellers/${ana.id}/rates`).send({ rates: [{ planId: plan.id, bps: 1000 }] });

    // Pagou: lança só a parte elegível (sem implantação). Pagar de novo não duplica.
    await http().post(`/public/sales/proposals/${r.token}/fake-pay`);
    await http().post(`/public/sales/proposals/${r.token}/fake-pay`);
    const paid = await commissionOf(r.id);
    expect(paid.entries).toHaveLength(1);
    expect(paid.entries[0]).toMatchObject({ kind: 'ACCRUAL', status: 'PENDING_RELEASE', amountCents: Math.round(plan.monthlyCents * 0.1), eligibleDeltaCents: plan.monthlyCents });
    // Evento repetido direto no serviço (webhook duplicado) também não lança.
    const svc = app.get(SellerCommissionService);
    const charge = await prisma.salesCharge.findFirstOrThrow({ where: { proposalId: r.id } });
    expect(await prisma.$transaction((tx: never) => svc.onChargeReceived(tx, r.id, charge.valueCents, `charge:${charge.id}:paid`, new Date()))).toBeNull();
  });

  it('anual à vista: base = total anual após desconto', async () => {
    const r = await close(beto, { billingMode: 'ANNUAL' });
    const c = await commissionOf(r.id);
    expect(c).toMatchObject({ billingMode: 'ANNUAL', baseCents: r.body.annualTotalCents, rateBps: 500 });
    await http().post(`/public/sales/proposals/${r.token}/fake-pay`);
    expect((await commissionOf(r.id)).entries[0].amountCents).toBe(Math.round(r.body.annualTotalCents * 0.05));
  });

  it('pagamento parcial: lança só o incremento e o total fecha', async () => {
    const r = await close(ana);
    const svc = app.get(SellerCommissionService);
    const c = await commissionOf(r.id);
    const half = Math.floor(c.chargeTotalCents / 2);
    await prisma.$transaction((tx: never) => svc.onChargeReceived(tx, r.id, half, 'parcial:1', new Date()));
    await prisma.$transaction((tx: never) => svc.onChargeReceived(tx, r.id, c.chargeTotalCents - half, 'parcial:2', new Date()));
    const after = await commissionOf(r.id);
    expect(after.receivedEligibleCents).toBe(c.baseCents);
    expect(after.entries.reduce((s: number, e: { amountCents: number }) => s + e.amountCents, 0)).toBe(Math.round(c.baseCents * 0.1));
  });

  it('aprovação só com a regra aprovada; contrato sem regra não libera até a revisão', async () => {
    const entries = await prisma.sellerCommissionEntry.findMany({ where: { sellerId: ana.id, status: 'PENDING_RELEASE' } });
    expect((await as(adminToken).post('/admin/sales/commission-entries/approve').send({ entryIds: entries.map((e: { id: string }) => e.id) })).status).toBe(400);
    const cfg = (await as(adminToken).get('/admin/sales/commission-config')).body;
    await as(adminToken).put('/admin/sales/commission-config').send({ defaultBps: cfg.defaultBps, ruleApproved: true, plans: [] });

    // O primeiro contrato (sem regra) foi pago: registra o recebido sem valor e espera a revisão.
    const none = await prisma.sellerCommission.findFirstOrThrow({ where: { sellerId: ana.id, rateSource: 'NONE' }, include: { proposal: true } });
    await http().post(`/public/sales/proposals/${none.proposal.publicToken}/fake-pay`);
    const noneEntries = await prisma.sellerCommissionEntry.findMany({ where: { commissionId: none.id } });
    expect(noneEntries).toHaveLength(1);
    expect(noneEntries[0].amountCents).toBe(0);
    expect((await as(adminToken).post('/admin/sales/commission-entries/approve').send({ entryIds: noneEntries.map((e: { id: string }) => e.id) })).status).toBe(400);
    expect((await as(adminToken).post(`/admin/sales/commissions/${none.id}/rate`).send({ bps: 300 })).status).toBe(200);
    const reviewed = await commissionOf(none.proposalId);
    expect(reviewed).toMatchObject({ rateBps: 300, rateSource: 'ADMIN_REVIEW' });
    expect(reviewed.entries.reduce((s: number, e: { amountCents: number }) => s + e.amountCents, 0)).toBe(Math.round(none.baseCents * 0.03));

    const pending = await prisma.sellerCommissionEntry.findMany({ where: { sellerId: ana.id, status: 'PENDING_RELEASE' } });
    const ok = await as(adminToken).post('/admin/sales/commission-entries/approve').send({ entryIds: pending.map((e: { id: string }) => e.id) });
    expect(ok.body.approved).toBe(pending.length);
  });

  it('baixa com data e referência; estorno depois do repasse vira ajuste negativo a aprovar', async () => {
    expect((await as(adminToken).post(`/admin/sales/sellers/${ana.id}/payouts`).send({ paidOn: '2026-12-20', reference: '' })).status).toBe(400);
    const available = await prisma.sellerCommissionEntry.aggregate({ where: { sellerId: ana.id, status: 'AVAILABLE' }, _sum: { amountCents: true } });
    const pay = await as(adminToken).post(`/admin/sales/sellers/${ana.id}/payouts`).send({ paidOn: '2026-12-20', reference: 'Pix E123' });
    expect(pay.status).toBe(201);
    expect(pay.body.totalCents).toBe(available._sum.amountCents);
    // Pagar de novo: não há saldo.
    expect((await as(adminToken).post(`/admin/sales/sellers/${ana.id}/payouts`).send({ paidOn: '2026-12-20', reference: 'Pix E123' })).status).toBe(400);

    const c = await prisma.sellerCommission.findFirstOrThrow({ where: { sellerId: ana.id, rateSource: 'SELLER_PLAN', receivedEligibleCents: { gt: 0 } }, include: { entries: true } });
    const half = Math.floor(c.chargeTotalCents / 2);
    const body = { refundedCents: half, reason: 'Cliente desistiu', requestKey: 'estorno-1' };
    expect((await as(adminToken).post(`/admin/sales/commissions/${c.id}/reversal`).send(body)).status).toBe(200);
    expect((await as(adminToken).post(`/admin/sales/commissions/${c.id}/reversal`).send(body)).status).toBe(200); // repetido
    const after = await commissionOf(c.proposalId);
    const neg = after.entries.filter((e: { amountCents: number }) => e.amountCents < 0);
    expect(neg).toHaveLength(1);
    expect(neg[0]).toMatchObject({ kind: 'REVERSAL', status: 'PENDING_RELEASE' });
    expect(neg[0].refEntryId).toBeTruthy();
    expect(neg[0].note).toContain('ajuste após repasse');
    const expected = Math.round(Math.round((half * c.baseCents) / c.chargeTotalCents) * 0.1);
    expect(Math.abs(Math.abs(neg[0].amountCents) - expected)).toBeLessThanOrEqual(1);
  });

  it('vendedor vê só o próprio desempenho; o admin vê qualquer um', async () => {
    const mine = (await as(ana.token).get(`/sales/performance?month=${month}&sellerId=${beto.id}`)).body;
    expect(mine.seller.id).toBe(ana.id);
    expect(mine.statement.length).toBeGreaterThan(0);
    expect(mine.statement.every((s: { restaurantName: string }) => s.restaurantName.startsWith('Restaurante'))).toBe(true);
    expect(mine.commission.paidCents).toBeGreaterThan(0);
    expect(mine.commission.reversedCents).toBeGreaterThan(0);
    expect(mine.goals.contracts.goal).toBeNull();
    const betoView = (await as(beto.token).get(`/sales/performance?month=${month}`)).body;
    expect(betoView.seller.id).toBe(beto.id);
    expect(betoView.statement).toHaveLength(1);
    expect((await as(ana.token).get(`/admin/sales/sellers/${beto.id}/performance`)).status).toBe(403);
    expect((await as(adminToken).get(`/admin/sales/sellers/${beto.id}/performance?month=${month}`)).body.seller.id).toBe(beto.id);
  });

  it('transferir o lead depois do fechamento não muda a autoria', async () => {
    const r = await close(beto);
    await prisma.lead.update({ where: { id: r.leadId }, data: { sellerId: ana.id } });
    await prisma.proposal.update({ where: { id: r.id }, data: { sellerId: ana.id } });
    expect((await commissionOf(r.id)).sellerId).toBe(beto.id);
    const view = (await as(beto.token).get(`/sales/performance?month=${month}`)).body;
    expect(view.contracts.total).toBe(2);
  });

  it('metas: cria, edita com histórico, copia do mês anterior e sugere', async () => {
    const url = `/admin/sales/sellers/${ana.id}/goals/${month}`;
    expect((await as(ana.token).put(url).send({ qualifiedVisits: 1, contracts: 1, revenueCents: 1 })).status).toBe(403);
    expect((await as(adminToken).put(url).send({ qualifiedVisits: 40, contracts: 8, revenueCents: 480_000 })).status).toBe(200);
    const g = (await as(adminToken).put(url).send({ qualifiedVisits: 30, contracts: 6, revenueCents: 360_000 })).body;
    expect(g.goal).toMatchObject({ qualifiedVisits: 30, contracts: 6, version: 2 });
    expect(g.history).toHaveLength(2);
    expect(g.history[0].before).toMatchObject({ qualifiedVisits: 40, contracts: 8 });
    const next = (await as(adminToken).get(`/admin/sales/sellers/${ana.id}/goals/${(() => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7); })()}`)).body;
    expect(next.goal).toBeNull();
    expect(next.previous).toMatchObject({ qualifiedVisits: 30, contracts: 6 });
    expect((await as(adminToken).put(`/admin/sales/sellers/${ana.id}/goals/2026-13`).send({ qualifiedVisits: 1, contracts: 1, revenueCents: 1 })).status).toBe(400);

    const s = (await as(adminToken).post(`${url}/suggest`).send({ fullContracts: 8, conversionBps: 2000, avgTicketCents: 60_000, ramp: [100] })).body;
    expect(s.suggestion).toEqual({ contracts: 8, qualifiedVisits: 40, revenueCents: 480_000 });
    // Vendedor novo: primeiro mês na rampa de 50%.
    const ramp = (await as(adminToken).post(`${url}/suggest`).send({ fullContracts: 8, conversionBps: 2000, avgTicketCents: 60_000 })).body;
    expect(ramp.premises.rampPct).toBe(50);
    expect(ramp.suggestion.contracts).toBe(4);

    const perf = (await as(ana.token).get(`/sales/performance?month=${month}`)).body;
    expect(perf.goals.contracts).toMatchObject({ goal: 6, done: perf.contracts.total });
    expect(perf.goals.defined).toBe(true);
  });

  it('visitas qualificadas: exclui agendada e ausente, uma por lead por dia', async () => {
    const lead = (await as(beto.token).post('/sales/leads').send({ restaurantName: 'Visitado', contactName: 'Zé', phone: '65911112222' })).body;
    const at = new Date(Date.now() - 60_000).toISOString();
    const base = { restaurantName: 'Visitado', contactName: 'Zé', phone: '65911112222', leadId: lead.id, visitedAt: at };
    for (const result of ['DEMO_DONE', 'NEGOTIATING', 'OWNER_ABSENT']) {
      const v = await as(beto.token).post('/sales/visits').send({ ...base, result, sellerId: beto.id });
      expect(v.status).toBe(201);
    }
    const perf = (await as(beto.token).get(`/sales/performance?month=${month}`)).body;
    expect(perf.visits).toMatchObject({ qualified: 1, total: 3, uniqueLeads: 1 });
  });

  it('lista de vendedores no admin e retroativo com prévia', async () => {
    const list = (await as(adminToken).get(`/admin/sales/sellers?month=${month}`)).body;
    expect(list.find((s: { id: string }) => s.id === ana.id)).toMatchObject({ goal: { contracts: 6 } });
    const today = new Date().toISOString().slice(0, 10);
    const prev = (await as(adminToken).post('/admin/sales/commissions/retroactive').send({ from: '2026-01-01', to: today })).body;
    expect(Array.isArray(prev.preview)).toBe(true);
  });
});
