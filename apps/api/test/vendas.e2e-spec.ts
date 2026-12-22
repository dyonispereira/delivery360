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
const { CompanyLookupService } = require('../src/vendas/company-lookup.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { VendasService } = require('../src/vendas/vendas.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { annualQuote } = require('@delivery360/shared');

describe('Portal de vendas (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let adminToken: string;
  let sellerToken: string;
  let otherToken: string;
  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${token}`),
    patch: (url: string) => http().patch(url).set('Authorization', `Bearer ${token}`),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${token}`),
  });
  const customer = {
    legalName: 'Cantina Boa LTDA', cnpj: testCnpj(Date.now()), responsibleName: 'Rita Souza', responsibleCpf: '12345678909',
    responsibleEmail: 'rita@cantinaboa.test', responsiblePhone: '65999991234', address: 'Rua das Flores, 10, Cuiabá-MT', password: 'senha-da-rita-1',
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    for (const email of ['bia@vendas.test', 'caio@vendas.test']) {
      const r = await as(adminToken).post('/admin/staff').send({ name: email.split('@')[0], email, password: 'vende-muito-1', staffRole: 'SELLER' });
      expect(r.status).toBe(201);
    }
    sellerToken = (await http().post('/auth/login').send({ email: 'bia@vendas.test', password: 'vende-muito-1' })).body.accessToken;
    otherToken = (await http().post('/auth/login').send({ email: 'caio@vendas.test', password: 'vende-muito-1' })).body.accessToken;
  });

  afterAll(async () => {
    await prisma.salesSettings.deleteMany();
    await app.close();
  });

  it('vendedor não entra no painel admin; admin entra no portal', async () => {
    expect((await as(sellerToken).get('/admin/tenants')).status).toBe(403);
    expect((await as(sellerToken).get('/admin/sales/overview')).status).toBe(403);
    expect((await as(adminToken).get('/sales/leads')).status).toBe(200);
  });

  it('lead → proposta → assinatura → pagamento → restaurante aguardando implantação', async () => {
    const lead = (await as(sellerToken).post('/sales/leads').send({ restaurantName: 'Cantina Boa', contactName: 'Rita', phone: '(65) 99999-1234', city: 'Cuiabá', segment: 'cantina ITALIANA', source: 'Indicação' })).body;
    expect(lead.status).toBe('NEW');
    // Outro vendedor não vê.
    expect((await as(otherToken).get(`/sales/leads/${lead.id}`)).status).toBe(404);
    expect((await as(otherToken).get('/sales/leads')).body).toHaveLength(0);

    const catalog = (await as(sellerToken).get('/sales/catalog')).body;
    const plan = catalog.plans.find((p: { active: boolean; monthlyCents: number }) => p.active && p.monthlyCents > 0);
    const extra = catalog.modules.find((m: { code: string; active: boolean; monthlyCents: number }) => m.active && m.monthlyCents > 0 && !plan.modules.includes(m.code));

    // Sem limite de desconto configurado, vendedor não dá desconto.
    const denied = await as(sellerToken).post(`/sales/leads/${lead.id}/proposals`).send({ planId: plan.id, moduleCodes: [extra.code], discountMonthlyCents: 100, discountSetupCents: 0 });
    expect(denied.status).toBe(400);
    await as(adminToken).put('/admin/sales/settings').send({ maxDiscountBps: 1000, sellerCommissionBps: 500, proposalValidDays: 7 });

    const prop = await as(sellerToken).post(`/sales/leads/${lead.id}/proposals`).send({ planId: plan.id, moduleCodes: [extra.code], discountMonthlyCents: 100, discountSetupCents: 0, paymentProvider: 'mercadopago' });
    expect(prop.body.paymentProvider).toBe('mercadopago');
    expect(prop.status).toBe(201);
    const p = prop.body;
    expect(p.monthlyCents).toBe(plan.monthlyCents + extra.monthlyCents);
    expect(p.closingCents).toBe(p.setupCents + p.monthlyCents - 100);
    expect(p.publicToken).toBeUndefined();
    const token = p.link.split('/proposta/')[1];

    // Cliente vê a proposta. O vendedor revisa os dados e coleta a assinatura.
    const view = (await http().get(`/public/sales/proposals/${token}`)).body;
    expect(view).toMatchObject({ restaurantName: 'Cantina Boa', status: 'SENT', closingCents: p.closingCents });
    // A comissão (só no pago online) aparece para o cliente e para o vendedor com a mesma taxa.
    expect(view.commission).toEqual(plan.commission);
    expect(catalog.defaultCommission).toMatchObject({ bps: expect.any(Number), fixedCents: expect.any(Number) });
    expect((await http().post(`/public/sales/proposals/${token}/fake-pay`)).status).toBe(400); // antes de assinar
    const path = `/sales/proposals/${p.id}/contract`;
    const review = await as(sellerToken).post(`${path}/review`).send(customer);
    expect(review.status).toBe(201);
    const signed = await as(sellerToken).post(`${path}/sign`).send({
      ...customer, accepted: true, reviewHash: review.body.reviewHash, signature: [[[0.1, 0.4], [0.5, 0.2], [0.8, 0.7]]],
    });
    expect(signed.status).toBe(201);
    const contract = await prisma.salesContract.findFirstOrThrow({ where: { proposalId: p.id } });
    expect(contract.body).toContain('Cantina Boa LTDA');
    expect(contract.status).toBe('SIGNED');
    expect(contract.provider).toBe('in_person');
    expect(Buffer.from(contract.signedPdf!).subarray(0, 4).toString()).toBe('%PDF');
    expect((await as(sellerToken).get(`/sales/proposals/${p.id}/contract.pdf`)).headers['content-type']).toContain('application/pdf');
    const afterSign = (await http().get(`/public/sales/proposals/${token}`)).body;
    expect(afterSign).toMatchObject({ status: 'SIGNED', charge: null });

    const paid = (await http().post(`/public/sales/proposals/${token}/fake-pay`)).body;
    expect(paid).toMatchObject({ status: 'PAID', charge: { status: 'PAID' } });
    // Pagar de novo não cria outro restaurante.
    await http().post(`/public/sales/proposals/${token}/fake-pay`);

    const tenants = await prisma.tenant.findMany({ where: { cnpj: customer.cnpj }, include: { modules: true } });
    expect(tenants).toHaveLength(1);
    expect(tenants[0]).toMatchObject({ status: 'ONBOARDING', segment: 'Cantina italiana', planId: plan.id, preferredPaymentProvider: 'mercadopago', name: 'Cantina Boa' });
    expect(tenants[0].billingStartsAt!.getTime()).toBeGreaterThan(Date.now() + 27 * 86_400_000);
    expect(tenants[0].modules.map((m: { moduleCode: string }) => m.moduleCode).sort()).toEqual([...new Set([...plan.modules, extra.code])].sort());
    expect((await as(sellerToken).get(`/sales/leads/${lead.id}`)).body).toMatchObject({ status: 'WON', tenant: { status: 'ONBOARDING' } });

    // Dono entra com a senha que escolheu e vê "aguardando implantação"; os módulos só abrem quando a equipe liberar.
    const login = await http().post('/auth/login').send({ email: customer.responsibleEmail, password: customer.password });
    expect(login.status).toBe(200);
    const me = (await as(login.body.accessToken).get('/auth/me')).body;
    expect(me.tenants[0]).toMatchObject({ status: 'ONBOARDING', role: 'OWNER' });
    expect((await as(login.body.accessToken).get('/cardapio/store').set('x-tenant-id', tenants[0].id)).status).toBe(403);
    expect((await prisma.proposal.findUniqueOrThrow({ where: { id: p.id } })).ownerPasswordHash).toBeNull();

    // Admin vê a venda, a comissão do vendedor e a fila de implantação; depois libera.
    const ov = (await as(adminToken).get('/admin/sales/overview')).body;
    const bia = ov.sellers.find((s: { email: string }) => s.email === 'bia@vendas.test');
    // Comissão do vendedor agora vem dos lançamentos (sem regra configurada = 0 até a revisão).
    expect(bia).toMatchObject({ closed: 1, salesCents: p.closingCents, commissionCents: 0 });
    expect(ov.onboarding.map((t: { id: string }) => t.id)).toContain(tenants[0].id);
    expect((await as(adminToken).patch(`/admin/tenants/${tenants[0].id}`).send({ status: 'ACTIVE' })).status).toBe(200);
    expect((await as(login.body.accessToken).get('/cardapio/store').set('x-tenant-id', tenants[0].id)).status).toBe(200);
  });

  it('ramo: lista na busca, ramo novo fica disponível, nome parecido não duplica e vai para o restaurante', async () => {
    const list = (await as(sellerToken).get('/sales/segments')).body;
    expect(list).toEqual(expect.arrayContaining(['Açaiteria', 'Hamburgueria', 'Pizzaria', 'Marmitaria', 'Restaurante', 'Comida japonesa']));
    // Restaurante sem ramo continua valendo; dá para informar e tirar depois.
    const created = await as(adminToken).post('/admin/tenants').send({ name: 'Sem Ramo' });
    expect(created.status).toBe(201);
    expect(created.body.segment).toBeNull();
    const url = `/admin/tenants/${created.body.id}`;
    expect((await as(adminToken).patch(url).send({ segment: 'ACAITERIA' })).body.segment).toBe('Açaiteria');
    expect((await as(adminToken).patch(url).send({ phone: '65999990000' })).body.segment).toBe('Açaiteria');
    expect((await as(adminToken).patch(url).send({ segment: '' })).body.segment).toBeNull();

    // Ramo novo, cadastrado pelo vendedor, aparece para todos e não duplica.
    const lead = (await as(sellerToken).post('/sales/leads').send({ restaurantName: 'Fondue da Serra', contactName: 'Eva', phone: '65988885555', segment: 'Casa de fondue' })).body;
    expect(lead.segment).toBe('Casa de fondue');
    expect((await as(otherToken).get('/sales/segments')).body).toContain('Casa de fondue');
    const store = (await as(adminToken).post('/admin/tenants').send({ name: 'Outro Fondue', segment: 'casa de FONDUE' })).body;
    expect(store.segment).toBe('Casa de fondue');
    expect((await as(adminToken).get('/admin/tenants?q=fondue')).body.map((t: { name: string }) => t.name)).toContain('Outro Fondue');
    // Mudar a etapa sem mandar o ramo não apaga.
    const put = await as(sellerToken).put(`/sales/leads/${lead.id}`).send({ restaurantName: 'Fondue da Serra', contactName: 'Eva', phone: '65988885555', status: 'CONTACT' });
    expect(put.body.segment).toBe('Casa de fondue');
    expect((await as(sellerToken).post('/sales/leads').send({ restaurantName: 'X1', contactName: 'Eva', phone: '65988885556', segment: 'a'.repeat(61) })).status).toBe(400);
  });

  it('não fecha com CNPJ que já existe; lead ganho não volta ao funil', async () => {
    const lead = (await as(sellerToken).post('/sales/leads').send({ restaurantName: 'Outra', contactName: 'Zé', phone: '65988887777' })).body;
    const p = (await as(sellerToken).post(`/sales/leads/${lead.id}/proposals`).send({ moduleCodes: ['cardapio'], discountMonthlyCents: 0, discountSetupCents: 0 })).body;
    const token = p.link.split('/proposta/')[1];
    const r = await as(sellerToken).post(`/sales/proposals/${p.id}/contract/review`).send(customer);
    expect(r.status).toBe(409);
    expect((await as(sellerToken).put(`/sales/leads/${lead.id}`).send({ restaurantName: 'Outra', contactName: 'Zé', phone: '65988887777', status: 'WON' })).status).toBe(400);
    expect((await as(sellerToken).post(`/sales/proposals/${p.id}/cancel`)).status).toBe(200);
    expect((await http().get(`/public/sales/proposals/${token}`)).status).toBe(404);
  });

  it('contrato só com CPF e CNPJ válidos, da mesma pessoa, e com e-mail e telefone', async () => {
    const lead = (await as(sellerToken).post('/sales/leads').send({ restaurantName: 'Documentos', contactName: 'Zé', phone: '65988886666' })).body;
    const p = (await as(sellerToken).post(`/sales/leads/${lead.id}/proposals`).send({ moduleCodes: ['cardapio'], discountMonthlyCents: 0, discountSetupCents: 0 })).body;
    const data = { ...customer, cnpj: testCnpj(Date.now() + 5_000_000), responsibleEmail: 'ze@documentos.test' };
    const path = `/sales/proposals/${p.id}/contract`;
    const review = (over: object) => as(sellerToken).post(`${path}/review`).send({ ...data, ...over });
    for (const bad of [{ cnpj: '11222333000180' }, { responsibleCpf: '12345678900' }, { responsibleEmail: '' }, { responsiblePhone: '' }, { responsiblePhone: '6512345' }]) {
      expect((await review(bad)).status).toBe(400);
    }

    const lookup = app.get(CompanyLookupService);
    const urls: string[] = [];
    let qsa = [{ nome_socio: 'OUTRA PESSOA', cnpj_cpf_do_socio: '***111111**', cpf_representante_legal: '***000000**' }];
    lookup.fetchImpl = async (url: string) => {
      urls.push(url);
      return { ok: true, status: 200, json: async () => ({ razao_social: 'DOCUMENTOS LTDA', qsa }) };
    };
    try {
      const live = await as(sellerToken).post('/sales/owner-check').send({ cnpj: data.cnpj, cpf: data.responsibleCpf, name: 'Rita' });
      expect(live.body).toMatchObject({ status: 'MISMATCH' });
      expect((await http().post('/sales/owner-check').send({ cnpj: data.cnpj, cpf: data.responsibleCpf, name: 'Rita' })).status).toBe(401);
      const refused = await review({});
      expect(refused.status).toBe(400);
      expect(refused.body.message).toContain('OUTRA PESSOA');
      // Assinar direto, sem passar pela revisão, também trava.
      const sign = (reviewHash: string, over: object = {}) => as(sellerToken).post(`${path}/sign`).send({ ...data, ...over, accepted: true, reviewHash, signature: [[[0.1, 0.4], [0.5, 0.2], [0.8, 0.7]]] });
      expect((await sign('a'.repeat(64))).status).toBe(400);
      // Uma consulta só (as outras saem da memória) e o CPF nunca vai para fora.
      expect(urls).toHaveLength(1);
      expect(urls[0]).not.toContain(data.responsibleCpf);

      qsa = [{ ...qsa[0], cnpj_cpf_do_socio: '***456789**' }];
      const other = { cnpj: testCnpj(Date.now() + 6_000_000) };
      const good = await review(other);
      expect(good.status).toBe(201);
      expect((await sign(good.body.reviewHash, other)).status).toBe(201);
      const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'sales.contract_signed_in_person', entityId: p.id } });
      expect(log.after).toEqual({ ownerCheck: 'MATCH' });

      // Consulta fora do ar não trava a venda.
      lookup.fetchImpl = async () => { throw new Error('fora do ar'); };
      expect((await as(sellerToken).post('/sales/owner-check').send({ cnpj: testCnpj(Date.now() + 7_000_000), cpf: data.responsibleCpf, name: 'Rita' })).body.status).toBe('UNKNOWN');
    } finally {
      lookup.fetchImpl = null;
    }
  });

  describe('anual à vista', () => {
    const asaas: { method: string; url: string; body?: Record<string, unknown> }[] = [];
    const payments = new Map<string, { id: string; value: number; status: string; externalReference: string; invoiceUrl: string; deleted?: boolean }>();
    let deleteFails = false;
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let n = 0;
    const person = (k: string) => ({
      ...customer, legalName: `Anual ${k} LTDA`, cnpj: testCnpj(Date.now() + 1_000_000 + n++), responsibleEmail: `anual-${k}-${Date.now()}@teste.test`,
    });

    beforeAll(() => {
      process.env.ASAAS_PLATFORM_API_KEY = '$aact_gestorpec_teste';
      process.env.ASAAS_PLATFORM_WEBHOOK_TOKEN = 'w'.repeat(40);
      // Asaas falso: nada sai do container; serve para contar quantas cobranças seriam criadas.
      app.get(VendasService).fetchImpl = async (url: string, init: { method: string; body?: string }) => {
        const body = init.body ? JSON.parse(init.body) : undefined;
        asaas.push({ method: init.method, url, body });
        const path = new URL(url).pathname.replace(/^\/(api\/)?v3/, '');
        const q = new URL(url).searchParams;
        let json: unknown;
        if (path === '/customers' && init.method === 'GET') json = { data: [] };
        else if (path === '/customers') json = { id: 'cus_venda' };
        else if (path === '/payments' && init.method === 'GET') json = { data: [...payments.values()].filter((x) => x.externalReference === q.get('externalReference')) };
        else if (path === '/payments') {
          await wait(80); // deixa os pedidos simultâneos se cruzarem
          const pay = { id: `pay_${payments.size + 1}`, value: body.value, status: 'PENDING', externalReference: body.externalReference, invoiceUrl: 'https://sandbox.asaas.com/i/x' };
          payments.set(pay.id, pay);
          json = pay;
        } else if (path.endsWith('/pixQrCode')) json = { encodedImage: 'aW1n', payload: '000201pix' };
        else if (path.endsWith('/payWithCreditCard')) {
          await wait(80);
          const pay = payments.get(path.split('/')[2])!;
          pay.status = 'CONFIRMED';
          json = pay;
        } else if (init.method === 'DELETE') {
          const pay = payments.get(path.split('/')[2])!;
          if (deleteFails) return { ok: false, status: 503, text: async () => '{}' };
          pay.deleted = true;
          json = { deleted: true };
        } else if (path.startsWith('/payments/')) json = payments.get(path.split('/')[2]);
        return { ok: true, status: 200, text: async () => JSON.stringify(json) };
      };
    });

    afterAll(() => {
      delete process.env.ASAAS_PLATFORM_API_KEY;
      delete process.env.ASAAS_PLATFORM_WEBHOOK_TOKEN;
      app.get(VendasService).fetchImpl = undefined;
    });

    const catalogPick = async () => {
      const catalog = (await as(sellerToken).get('/sales/catalog')).body;
      const plan = catalog.plans.find((p: { active: boolean; monthlyCents: number; setupCents: number }) => p.active && p.monthlyCents > 0 && p.setupCents > 0)
        ?? catalog.plans.find((p: { active: boolean; monthlyCents: number }) => p.active && p.monthlyCents > 0);
      const extra = catalog.modules.find((m: { code: string; active: boolean; monthlyCents: number }) => m.active && m.monthlyCents > 0 && !plan.modules.includes(m.code));
      return { plan, extra };
    };

    const sign = async (proposalId: string, data: typeof customer) => {
      const review = await as(sellerToken).post(`/sales/proposals/${proposalId}/contract/review`).send(data);
      expect(review.status).toBe(201);
      const s = await as(sellerToken).post(`/sales/proposals/${proposalId}/contract/sign`).send({
        ...data, accepted: true, reviewHash: review.body.reviewHash, signature: [[[0.1, 0.4], [0.5, 0.2], [0.8, 0.7]]],
      });
      expect(s.status).toBe(201);
      return prisma.salesContract.findFirstOrThrow({ where: { proposalId } });
    };

    it('admin configura 35/40/45% e o servidor confere a ordem dos limites', async () => {
      const base = { maxDiscountBps: 1000, sellerCommissionBps: 500, proposalValidDays: 7 };
      expect((await as(adminToken).put('/admin/sales/settings').send({ ...base, annualDefaultBps: 4200, annualSellerMaxBps: 4000, annualAdminMaxBps: 4500 })).status).toBe(400);
      expect((await as(adminToken).put('/admin/sales/settings').send({ ...base, annualDefaultBps: 3500, annualSellerMaxBps: 4600, annualAdminMaxBps: 4500 })).status).toBe(400);
      expect((await as(sellerToken).put('/admin/sales/settings').send({ ...base, annualDefaultBps: 3500 })).status).toBe(403);
      const ok = await as(adminToken).put('/admin/sales/settings').send({ ...base, annualDefaultBps: 3500, annualSellerMaxBps: 4000, annualAdminMaxBps: 4500 });
      expect(ok.status).toBe(200);
      expect((await as(sellerToken).get('/sales/settings')).body).toMatchObject({ annualDefaultBps: 3500, annualMaxBps: 4000 });
      expect((await as(adminToken).get('/sales/settings')).body).toMatchObject({ annualDefaultBps: 3500, annualMaxBps: 4500 });
    });

    it('vendedor começa em 35%, negocia até 40%; acima só o super admin, até 45%', async () => {
      const { plan, extra } = await catalogPick();
      const lead = (await as(sellerToken).post('/sales/leads').send({ restaurantName: 'Limites', contactName: 'Lu', phone: '65977776666' })).body;
      const url = `/sales/leads/${lead.id}/proposals`;
      const body = { planId: plan.id, moduleCodes: [extra.code], discountMonthlyCents: 0, discountSetupCents: 0, billingMode: 'ANNUAL' };
      const def = (await as(sellerToken).post(url).send(body)).body;
      const monthly = plan.monthlyCents + extra.monthlyCents;
      expect(def).toMatchObject({ billingMode: 'ANNUAL', annual: { discountBps: 3500, listCents: monthly * 12, totalCents: annualQuote(monthly, 3500).totalCents, months: 12 } });
      expect(def.closingCents).toBe(annualQuote(monthly, 3500, def.setupCents).dueTodayCents);
      expect((await as(sellerToken).post(url).send({ ...body, annualDiscountBps: 4000 })).status).toBe(201);
      const over = await as(sellerToken).post(url).send({ ...body, annualDiscountBps: 4001 });
      expect(over.status).toBe(400);
      expect(over.body.message).toContain('super admin');
      // Desconto mensal não soma com o anual na mesma base.
      expect((await as(sellerToken).post(url).send({ ...body, discountMonthlyCents: 100 })).status).toBe(400);
      expect((await as(adminToken).post(url).send({ ...body, annualDiscountBps: 4500 })).status).toBe(201);
      expect((await as(adminToken).post(url).send({ ...body, annualDiscountBps: 4501 })).status).toBe(400);
    });

    it('Pix: mesma condição na proposta, no contrato e no Asaas; uma cobrança e um restaurante mesmo com cliques e webhooks repetidos', async () => {
      const { plan, extra } = await catalogPick();
      const data = person('pix');
      const lead = (await as(sellerToken).post('/sales/leads').send({ restaurantName: 'Sabor Anual', contactName: 'Rita', phone: '65999990000' })).body;
      const p = (await as(sellerToken).post(`/sales/leads/${lead.id}/proposals`).send({
        planId: plan.id, moduleCodes: [extra.code], discountMonthlyCents: 0, discountSetupCents: 0, billingMode: 'ANNUAL', annualDiscountBps: 4000,
      })).body;
      const q = annualQuote(plan.monthlyCents + extra.monthlyCents, 4000, p.setupCents);
      const token = p.link.split('/proposta/')[1];

      // Mudar o desconto padrão depois não mexe na proposta congelada.
      await as(adminToken).put('/admin/sales/settings').send({ maxDiscountBps: 1000, sellerCommissionBps: 500, proposalValidDays: 7, annualDefaultBps: 3000, annualSellerMaxBps: 4000, annualAdminMaxBps: 4500 });
      const view = (await http().get(`/public/sales/proposals/${token}`)).body;
      expect(view).toMatchObject({ billingMode: 'ANNUAL', closingCents: q.dueTodayCents, annual: { discountBps: 4000, totalCents: q.totalCents, savingsCents: q.savingsCents, perMonthCents: q.perMonthCents, months: 12 } });
      expect((await http().get(`/public/sales/proposals/${token}/pix`)).status).toBe(400); // antes de assinar

      const contract = await sign(p.id, data);
      const text = contract.body.replace(/ /g, ' ');
      expect(text).toContain('anual à vista');
      expect(text).toContain('Desconto anual: 40%');
      expect(text).toContain('cobre 12 meses');
      expect(text).toContain(`Total a pagar na assinatura: R$ ${(q.dueTodayCents / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 })}`);
      expect(Buffer.from(contract.signedPdf!).subarray(0, 4).toString()).toBe('%PDF');

      // Cinco aberturas do Pix ao mesmo tempo: uma cobrança só no Asaas, no valor congelado.
      const opened = await Promise.all(Array.from({ length: 5 }, () => http().get(`/public/sales/proposals/${token}/pix`)));
      expect(opened.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
      opened.forEach((r) => expect([200, 409]).toContain(r.status));
      const again = (await http().get(`/public/sales/proposals/${token}/pix`)).body;
      expect(again).toMatchObject({ copyPaste: '000201pix', valueCents: q.dueTodayCents });
      const created = asaas.filter((c) => c.method === 'POST' && c.url.endsWith('/payments') && c.body?.externalReference === `venda:${p.id}`);
      expect(created).toHaveLength(1);
      expect(created[0].body).toMatchObject({ value: q.dueTodayCents / 100, billingType: 'UNDEFINED' });
      expect(created[0].body!.description).toContain('anual à vista (12 meses)');
      expect(await prisma.salesCharge.count({ where: { proposalId: p.id } })).toBe(1);

      // Cliente paga; o webhook chega três vezes ao mesmo tempo, mais a conferência da página.
      const charge = await prisma.salesCharge.findFirstOrThrow({ where: { proposalId: p.id } });
      payments.get(charge.asaasPaymentId!)!.status = 'RECEIVED';
      const hook = () => http().post('/public/webhooks/asaas-platform').set('asaas-access-token', 'w'.repeat(40)).send({ event: 'PAYMENT_RECEIVED', payment: { id: charge.asaasPaymentId } });
      await Promise.all([hook(), hook(), hook(), http().post(`/public/sales/proposals/${token}/check`)]);

      const tenants = await prisma.tenant.findMany({ where: { cnpj: data.cnpj }, include: { modules: true } });
      expect(tenants).toHaveLength(1);
      const t = tenants[0];
      expect(t.status).toBe('ONBOARDING');
      const days = (t.billingStartsAt!.getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(364);
      expect(days).toBeLessThan(367);
      expect(t.prepaidUntil!.getTime()).toBe(t.billingStartsAt!.getTime());
      expect([...t.prepaidModuleCodes].sort()).toEqual([...new Set([...plan.modules, extra.code])].sort());
      expect(await prisma.salesCharge.count({ where: { proposalId: p.id } })).toBe(1);
      expect((await http().get(`/public/sales/proposals/${token}`)).body).toMatchObject({ status: 'PAID', charge: { status: 'PAID' } });
      // Depois de pago, abrir o Pix de novo não gera outra cobrança.
      expect((await http().get(`/public/sales/proposals/${token}/pix`)).body).toEqual({ paid: true });
      expect(asaas.filter((c) => c.method === 'POST' && c.url.endsWith('/payments') && c.body?.externalReference === `venda:${p.id}`)).toHaveLength(1);

      // Painel: venda anual com o valor que entrou e mensalidade equivalente.
      const ov = (await as(adminToken).get('/admin/sales/overview')).body;
      const sale = ov.closed.find((s: { tenantId: string }) => s.tenantId === t.id);
      expect(sale).toMatchObject({ billingMode: 'ANNUAL', valueCents: q.dueTodayCents, monthlyNetCents: Math.round(q.totalCents / 12) });
    });

    it('cartão em uma vez: cliques repetidos cobram uma vez só', async () => {
      const { plan } = await catalogPick();
      const data = person('cartao');
      const lead = (await as(sellerToken).post('/sales/leads').send({ restaurantName: 'Cartão Anual', contactName: 'Rui', phone: '65999998888' })).body;
      const p = (await as(sellerToken).post(`/sales/leads/${lead.id}/proposals`).send({ planId: plan.id, moduleCodes: [], discountMonthlyCents: 0, discountSetupCents: 0, billingMode: 'ANNUAL' })).body;
      const token = p.link.split('/proposta/')[1];
      await sign(p.id, data);
      await http().get(`/public/sales/proposals/${token}/pix`); // cria a cobrança única
      const card = { card: { holderName: 'RUI TESTE', number: '4444444444444444', expiryMonth: '12', expiryYear: '2030', ccv: '123' }, postalCode: '78000000', addressNumber: '10' };
      const tries = await Promise.all([1, 2, 3].map(() => http().post(`/public/sales/proposals/${token}/pay-card`).send(card)));
      tries.forEach((r) => expect([200, 409]).toContain(r.status));
      expect((await http().post(`/public/sales/proposals/${token}/pay-card`).send(card)).body).toMatchObject({ status: 'PAID' });
      expect(asaas.filter((c) => c.url.endsWith('/payWithCreditCard') && c.body).length).toBe(1);
      expect(asaas.filter((c) => c.method === 'POST' && c.url.endsWith('/payments') && c.body?.externalReference === `venda:${p.id}`)).toHaveLength(1);
      expect(await prisma.tenant.count({ where: { cnpj: data.cnpj } })).toBe(1);
    });

    it('proposta antiga (sem modalidade) segue mensal', async () => {
      const lead = (await as(sellerToken).post('/sales/leads').send({ restaurantName: 'Antiga', contactName: 'Ana', phone: '65911112222' })).body;
      const p = (await as(sellerToken).post(`/sales/leads/${lead.id}/proposals`).send({ moduleCodes: ['cardapio'], discountMonthlyCents: 0, discountSetupCents: 0 })).body;
      expect(p.billingMode).toBe('MONTHLY');
      expect(p.closingCents).toBe(p.monthlyCents + p.setupCents);
    });

    describe('cobrança vencida e duas propostas do mesmo cliente', () => {
      const newLead = async (restaurantName: string, phone: string) => (await as(sellerToken).post('/sales/leads').send({ restaurantName, contactName: 'Rita', phone })).body.id as string;
      const signedWithPix = async (leadId: string, data: typeof customer) => {
        const { plan } = await catalogPick();
        const p = (await as(sellerToken).post(`/sales/leads/${leadId}/proposals`).send({ planId: plan.id, moduleCodes: [], discountMonthlyCents: 0, discountSetupCents: 0 })).body;
        await sign(p.id, data);
        const token = p.link.split('/proposta/')[1] as string;
        const pix = await http().get(`/public/sales/proposals/${token}/pix`);
        const charge = await prisma.salesCharge.findFirst({ where: { proposalId: p.id } });
        return { id: p.id as string, token, pix, charge };
      };
      const cancel = (id: string) => as(sellerToken).post(`/sales/proposals/${id}/cancel`);
      const paid = async (paymentId: string) => {
        payments.get(paymentId)!.status = 'RECEIVED';
        await app.get(VendasService).onAsaasPayment(paymentId);
      };
      const unmatched = (id: string) => prisma.auditLog.count({ where: { action: 'sales.payment_unmatched', entityId: id } });

      it('cancelar proposta vencida apaga a cobrança no Asaas; se não der, a proposta fica; se já pagou, vira venda', async () => {
        const a = await signedWithPix(await newLead('Vencida', '65999990011'), person('venc'));
        const pay = payments.get(a.charge!.asaasPaymentId!)!;
        pay.status = 'OVERDUE';
        await app.get(VendasService).onAsaasPayment(pay.id);
        deleteFails = true;
        expect((await cancel(a.id)).status).toBe(400);
        expect((await prisma.proposal.findUniqueOrThrow({ where: { id: a.id } })).status).toBe('SIGNED');
        deleteFails = false;
        expect((await cancel(a.id)).status).toBe(200);
        expect(pay.deleted).toBe(true);
        // Pagamento que mesmo assim entrar numa cobrança cancelada fica registrado uma vez.
        await paid(pay.id);
        await paid(pay.id);
        expect(await unmatched(a.charge!.id)).toBe(1);

        const leadId = await newLead('Pagou antes', '65999990013');
        const b = await signedWithPix(leadId, person('pagou'));
        payments.get(b.charge!.asaasPaymentId!)!.status = 'RECEIVED';
        expect((await cancel(b.id)).status).toBe(409);
        expect((await prisma.proposal.findUniqueOrThrow({ where: { id: b.id } })).status).toBe('PAID');
        expect((await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).tenantId).toBeTruthy();
      });

      it('pagou uma proposta: a cobrança da outra é apagada e não dá para pagar de novo', async () => {
        const leadId = await newLead('Dupla', '65999990012');
        const data = person('dupla');
        const a = await signedWithPix(leadId, data);
        const b = await signedWithPix(leadId, data);
        await paid(a.charge!.asaasPaymentId!);
        expect(payments.get(b.charge!.asaasPaymentId!)!.deleted).toBe(true);
        expect((await prisma.salesCharge.findUniqueOrThrow({ where: { id: b.charge!.id } })).status).toBe('CANCELLED');
        expect((await http().get(`/public/sales/proposals/${b.token}/pix`)).status).toBe(409);
        expect(await prisma.tenant.count({ where: { cnpj: data.cnpj } })).toBe(1);
      });

      it('as duas pagas ao mesmo tempo: um restaurante só e o segundo pagamento fica para devolver', async () => {
        const leadId = await newLead('Juntas', '65999990014');
        const data = person('juntas');
        const both = [await signedWithPix(leadId, data), await signedWithPix(leadId, data)];
        for (const x of both) payments.get(x.charge!.asaasPaymentId!)!.status = 'RECEIVED';
        await Promise.all(both.map((x) => app.get(VendasService).onAsaasPayment(x.charge!.asaasPaymentId!)));
        expect(await prisma.tenant.count({ where: { cnpj: data.cnpj } })).toBe(1);
        expect((await unmatched(both[0].charge!.id)) + (await unmatched(both[1].charge!.id))).toBe(1);
      });
    });

    describe('visitas e montador central', () => {
      const visit = (over: Record<string, unknown> = {}) => ({
        restaurantName: 'Bar do Visitado', contactName: 'Lia', phone: '(65) 98877-6655', city: 'Cuiabá',
        visitedAt: '2026-12-09T15:00:00-03:00', result: 'DEMO_DONE', notes: 'Gostou do cardápio digital.', ...over,
      });

      it('registra visita com regras de resultado; outro vendedor não vê; edição fica no histórico', async () => {
        expect((await as(sellerToken).post('/sales/visits').send(visit({ result: 'RETURN_SCHEDULED' }))).status).toBe(400);
        expect((await as(sellerToken).post('/sales/visits').send(visit({ result: 'REFUSED', notes: '' }))).status).toBe(400);
        const v = await as(sellerToken).post('/sales/visits').send(visit({ result: 'RETURN_SCHEDULED', returnAt: '2026-12-12T10:00:00-03:00' }));
        expect(v.status).toBe(201);
        expect(v.body).toMatchObject({ result: 'RETURN_SCHEDULED', leadId: null, commercial: null, next: { action: 'GENERATE' } });
        expect((await as(otherToken).get(`/sales/visits/${v.body.id}`)).status).toBe(404);
        expect((await as(otherToken).put(`/sales/visits/${v.body.id}`).send(visit())).status).toBe(404);
        expect((await as(otherToken).get('/sales/visits')).body.find((x: { id: string }) => x.id === v.body.id)).toBeUndefined();
        const edited = await as(sellerToken).put(`/sales/visits/${v.body.id}`).send(visit({ result: 'NEGOTIATING', notes: 'Quer o anual.' }));
        expect(edited.status).toBe(200);
        expect(edited.body.history.map((h: { action: string }) => h.action)).toEqual(['sales.visit_create', 'sales.visit_update']);
        expect(edited.body.history[1]).toMatchObject({ by: 'bia', before: { result: 'RETURN_SCHEDULED' }, after: { result: 'NEGOTIATING' } });
        // Busca e filtros.
        expect((await as(sellerToken).get('/sales/visits?q=visitado&result=NEGOTIATING&from=2026-12-09&to=2026-12-09')).body).toHaveLength(1);
        expect((await as(sellerToken).get('/sales/visits?q=visitado&from=2026-12-10')).body).toHaveLength(0);
        // Outra visita ao mesmo lugar fica separada e aparece no histórico do cliente.
        const second = (await as(sellerToken).post('/sales/visits').send(visit({ result: 'FIRST_CONTACT', visitedAt: '2026-12-02T10:00:00-03:00' }))).body;
        expect((await as(sellerToken).get(`/sales/visits/${v.body.id}`)).body.otherVisits.map((o: { id: string }) => o.id)).toContain(second.id);
      });

      it('visita sem lead → proposta (cadastro na hora) → aceite → cobrança → pagamento confirmado; repetições não duplicam', async () => {
        const { plan } = await catalogPick();
        const v = (await as(sellerToken).post('/sales/visits').send(visit({ restaurantName: 'Pastel da Visita', phone: '65912340001' }))).body;
        // Antes de cadastrar, o vendedor procura o cliente.
        expect((await as(sellerToken).get('/sales/leads/match?phone=65912340001&name=Pastel')).body).toHaveLength(0);
        const catalog = (await as(sellerToken).get('/sales/catalog')).body;
        const expected = plan.setupCents + plan.monthlyCents;
        expect(catalog.plans.find((p: { id: string }) => p.id === plan.id).monthlyCents).toBe(plan.monthlyCents);
        const body = {
          planId: plan.id, moduleCodes: [], discountMonthlyCents: 0, discountSetupCents: 0, billingMode: 'MONTHLY', visitId: v.id, requestKey: `conv-${v.id}`,
          lead: { restaurantName: 'Pastel da Visita', contactName: 'Lia', phone: '65912340001', city: 'Cuiabá' },
        };
        // Preço diferente do que a tela mostrou: pede nova confirmação, nada é criado.
        const stale = await as(sellerToken).post('/sales/proposals').send({ ...body, expectedClosingCents: expected + 100 });
        expect(stale.status).toBe(409);
        expect(stale.body).toMatchObject({ code: 'PRICE_CHANGED', closingCents: expected });
        expect(await prisma.lead.count({ where: { restaurantName: 'Pastel da Visita' } })).toBe(0);
        // Três cliques ao mesmo tempo: uma proposta e um lead.
        const tries = await Promise.all([1, 2, 3].map(() => as(sellerToken).post('/sales/proposals').send({ ...body, expectedClosingCents: expected })));
        tries.forEach((r) => expect(r.status).toBe(201));
        expect(new Set(tries.map((r) => r.body.id)).size).toBe(1);
        const p = tries[0].body;
        expect(p).toMatchObject({ origin: 'VISIT', visitId: v.id, closingCents: expected });
        expect(await prisma.lead.count({ where: { restaurantName: 'Pastel da Visita' } })).toBe(1);
        const lead = await prisma.lead.findFirstOrThrow({ where: { restaurantName: 'Pastel da Visita' } });
        expect(lead).toMatchObject({ source: 'Visita', status: 'PROPOSAL' });
        expect((await as(sellerToken).get(`/sales/visits/${v.id}`)).body).toMatchObject({ leadId: lead.id, next: { action: 'CONTINUE', proposalId: p.id } });
        // Outro vendedor não usa a visita nem a proposta.
        expect((await as(otherToken).post('/sales/proposals').send({ ...body, requestKey: undefined, leadId: lead.id, lead: undefined })).status).toBe(404);
        expect((await as(otherToken).get(`/sales/proposals/${p.id}`)).status).toBe(404);
        expect((await as(otherToken).post(`/sales/proposals/${p.id}/charge`)).status).toBe(404);

        // Cliente aceitou: registra o aceite (observação obrigatória). Ainda sem pagamento.
        expect((await as(sellerToken).put(`/sales/visits/${v.id}`).send(visit({ restaurantName: 'Pastel da Visita', phone: '65912340001', result: 'ACCEPTED', notes: '' }))).status).toBe(400);
        const acc = (await as(sellerToken).put(`/sales/visits/${v.id}`).send(visit({ restaurantName: 'Pastel da Visita', phone: '65912340001', result: 'ACCEPTED', notes: 'Fechou mensal; implantação na segunda.' }))).body;
        expect(acc.acceptedAt).toBeTruthy();
        expect(acc.commercial.code).toBe('PROPOSAL');

        // Cobrança antes de assinar: não pode.
        expect((await as(sellerToken).post(`/sales/proposals/${p.id}/charge`)).status).toBe(400);
        await sign(p.id, person('visita'));
        expect((await as(sellerToken).get(`/sales/visits/${v.id}`)).body.next.action).toBe('PAY');
        // Vendedor gera a cobrança (cliques repetidos = uma no Asaas).
        const charges = await Promise.all([1, 2, 3].map(() => as(sellerToken).post(`/sales/proposals/${p.id}/charge`)));
        charges.forEach((r) => expect([200, 409]).toContain(r.status));
        const ok = (await as(sellerToken).post(`/sales/proposals/${p.id}/charge`)).body;
        expect(ok.charges[0]).toMatchObject({ status: 'PENDING', valueCents: expected, invoiceUrl: 'https://sandbox.asaas.com/i/x' });
        expect(asaas.filter((c) => c.method === 'POST' && c.url.endsWith('/payments') && c.body?.externalReference === `venda:${p.id}`)).toHaveLength(1);
        const waiting = (await as(sellerToken).get(`/sales/visits/${v.id}`)).body;
        expect(waiting).toMatchObject({ result: 'ACCEPTED', commercial: { label: 'Aguardando pagamento' }, next: { action: 'TRACK' } });

        // Asaas confirma (webhook repetido).
        const charge = await prisma.salesCharge.findFirstOrThrow({ where: { proposalId: p.id } });
        payments.get(charge.asaasPaymentId!)!.status = 'RECEIVED';
        const hook = () => http().post('/public/webhooks/asaas-platform').set('asaas-access-token', 'w'.repeat(40)).send({ event: 'PAYMENT_RECEIVED', payment: { id: charge.asaasPaymentId } });
        await Promise.all([hook(), hook()]);
        const done = (await as(sellerToken).get(`/sales/visits/${v.id}`)).body;
        expect(done).toMatchObject({ result: 'ACCEPTED', commercial: { code: 'PAID' }, next: { action: 'DONE' }, lead: { status: 'WON' } });
        expect(await prisma.salesCharge.count({ where: { proposalId: p.id } })).toBe(1);
        expect((await prisma.proposal.findUniqueOrThrow({ where: { id: p.id } })).origin).toBe('VISIT');
        // Repetir a conversão depois de pago não cria nada novo.
        expect((await as(sellerToken).post('/sales/proposals').send({ ...body, expectedClosingCents: expected })).body.id).toBe(p.id);
        const ov = (await as(adminToken).get('/admin/sales/overview')).body;
        expect(ov.closed.find((s: { restaurantName: string }) => s.restaurantName === 'Pastel da Visita')).toMatchObject({ origin: 'VISIT' });
      });

      it('visita com lead existente reaproveita o cliente; fluxo direto sem lead', async () => {
        const lead = (await as(sellerToken).post('/sales/leads').send({ restaurantName: 'Lanche Existente', contactName: 'Edu', phone: '65912340002' })).body;
        expect((await as(sellerToken).get('/sales/leads/match?phone=+55 65 91234-0002')).body.map((l: { id: string }) => l.id)).toEqual([lead.id]);
        expect((await as(otherToken).get('/sales/leads/match?phone=65912340002')).body).toHaveLength(0);
        // Lead de outro vendedor não pode ser vinculado.
        expect((await as(otherToken).post('/sales/visits').send(visit({ leadId: lead.id }))).status).toBe(404);
        const v = (await as(sellerToken).post('/sales/visits').send(visit({ restaurantName: 'Lanche Existente', phone: '65912340002', leadId: lead.id, result: 'QUOTE_REQUESTED' }))).body;
        const p = (await as(sellerToken).post('/sales/proposals').send({ moduleCodes: ['cardapio'], discountMonthlyCents: 0, discountSetupCents: 0, visitId: v.id, leadId: lead.id })).body;
        expect(p).toMatchObject({ leadId: lead.id, origin: 'VISIT', visitId: v.id });
        expect(await prisma.lead.count({ where: { restaurantName: 'Lanche Existente' } })).toBe(1);
        // Retomar: a proposta volta com a seleção.
        const again = (await as(sellerToken).get(`/sales/proposals/${p.id}`)).body;
        expect(again).toMatchObject({ moduleCodes: ['cardapio'], lead: { id: lead.id }, status: 'SENT' });

        const direct = (await as(sellerToken).post('/sales/proposals').send({
          moduleCodes: ['cardapio'], discountMonthlyCents: 0, discountSetupCents: 0, lead: { restaurantName: 'Direto da Silva', contactName: 'Ana', phone: '65912340003' },
        })).body;
        expect(direct).toMatchObject({ origin: 'DIRECT', visitId: null });
        expect((await as(sellerToken).post('/sales/proposals').send({ moduleCodes: ['cardapio'], discountMonthlyCents: 0, discountSetupCents: 0 })).status).toBe(400);
      });
    });
  });

  it('argumento de venda: padrão no catálogo, admin edita, vazio volta ao padrão', async () => {
    const cat = (await as(sellerToken).get('/sales/catalog')).body;
    const plan = cat.plans.find((p: { name: string }) => p.name === 'Gestão 360');
    expect(plan.pitch).toMatchObject({ custom: false });
    expect(plan.pitch.results.length).toBeGreaterThan(2);
    expect(cat.modules.find((m: { code: string }) => m.code === 'gestao').pitch.pitch).toBeTruthy();

    const body = { pitch: 'Texto novo do admin.', results: ['Resultado A', ' ', 'Resultado B'], hook: '' };
    expect((await as(sellerToken).put(`/admin/sales/pitches/plan/${plan.id}`).send(body)).status).toBe(403);
    const saved = await as(adminToken).put(`/admin/sales/pitches/plan/${plan.id}`).send(body);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ pitch: 'Texto novo do admin.', results: ['Resultado A', 'Resultado B'], custom: true });
    expect(saved.body.hook).toBeTruthy(); // pergunta vazia usa a padrão
    const again = (await as(sellerToken).get('/sales/catalog')).body.plans.find((p: { id: string }) => p.id === plan.id);
    expect(again.pitch.pitch).toBe('Texto novo do admin.');
    expect((await as(adminToken).put('/admin/sales/pitches/module/gestao').send({ results: Array(9).fill('x') })).status).toBe(400);

    await as(adminToken).put(`/admin/sales/pitches/plan/${plan.id}`).send({ pitch: '', results: [], hook: '' });
    const list = (await as(adminToken).get('/admin/sales/pitches')).body;
    expect(list.plans.find((p: { key: string }) => p.key === plan.id)).toMatchObject({ custom: false, pitch: plan.pitch.pitch });
  });
});
