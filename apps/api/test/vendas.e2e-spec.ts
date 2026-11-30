import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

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
    legalName: 'Cantina Boa LTDA', cnpj: `9${String(Date.now()).slice(-13)}`, responsibleName: 'Rita Souza', responsibleCpf: '12345678909',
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
    const lead = (await as(sellerToken).post('/sales/leads').send({ restaurantName: 'Cantina Boa', contactName: 'Rita', phone: '(65) 99999-1234', city: 'Cuiabá', source: 'Indicação' })).body;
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

    const prop = await as(sellerToken).post(`/sales/leads/${lead.id}/proposals`).send({ planId: plan.id, moduleCodes: [extra.code], discountMonthlyCents: 100, discountSetupCents: 0 });
    expect(prop.status).toBe(201);
    const p = prop.body;
    expect(p.monthlyCents).toBe(plan.monthlyCents + extra.monthlyCents);
    expect(p.closingCents).toBe(p.setupCents + p.monthlyCents - 100);
    expect(p.publicToken).toBeUndefined();
    const token = p.link.split('/proposta/')[1];

    // Cliente vê a proposta. O vendedor revisa os dados e coleta a assinatura.
    const view = (await http().get(`/public/sales/proposals/${token}`)).body;
    expect(view).toMatchObject({ restaurantName: 'Cantina Boa', status: 'SENT', closingCents: p.closingCents });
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
    expect(tenants[0]).toMatchObject({ status: 'ONBOARDING', planId: plan.id, name: 'Cantina Boa' });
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
    expect(bia).toMatchObject({ closed: 1, salesCents: p.closingCents, commissionCents: Math.floor(p.closingCents * 0.05) });
    expect(ov.onboarding.map((t: { id: string }) => t.id)).toContain(tenants[0].id);
    expect((await as(adminToken).patch(`/admin/tenants/${tenants[0].id}`).send({ status: 'ACTIVE' })).status).toBe(200);
    expect((await as(login.body.accessToken).get('/cardapio/store').set('x-tenant-id', tenants[0].id)).status).toBe(200);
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
});
