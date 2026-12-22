import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';

// Importados depois das variáveis de ambiente.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');

describe('Núcleo: login, admin e chaves de módulo (e2e)', () => {
  let app: INestApplication;
  let adminToken: string;
  let tenantId: string;
  let ownerToken: string;
  let plans: { id: string; name: string; modules: string[]; monthlyCents: number }[];

  const http = () => request(app.getHttpServer());
  const asAdmin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
  const asOwner = (r: request.Test) => r.set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('recusa senha errada com mensagem genérica', async () => {
    const res = await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'errada' });
    expect(res.status).toBe(401);
    expect(res.body.message).toBe('E-mail ou senha incorretos.');
  });

  it('super admin faz login', async () => {
    const res = await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' });
    expect(res.status).toBe(200);
    expect(res.body.user.staffRole).toBe('SUPER_ADMIN');
    adminToken = res.body.accessToken;
  });

  it('responde com cabeçalhos de segurança e sem revelar o servidor', async () => {
    const res = await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'errada' });
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('rotas privadas exigem login', async () => {
    expect((await http().get('/auth/me')).status).toBe(401);
    expect((await http().get('/admin/tenants')).status).toBe(401);
  });

  it('lista os planos do seed', async () => {
    const res = await asAdmin(http().get('/admin/plans'));
    expect(res.status).toBe(200);
    plans = res.body;
    expect(plans.map((p) => p.name)).toEqual(['Cardápio Digital Grátis', 'Cardápio Digital', 'Essencial', 'Gestão 360', 'Crescimento', 'Marketing 360', 'Resultado 360']);
    expect(plans.map((p) => p.monthlyCents)).toEqual([0, 9990, 28900, 48900, 149000, 299000, 429000]);
    expect(plans[0]).toMatchObject({ freeOrdersPerMonth: 30, overLimitCents: 9990, modules: ['cardapio'] });
    expect(plans.find((p) => p.name === 'Gestão 360')).toMatchObject({ highlight: true, modules: ['cardapio', 'entregas', 'gestao', 'pdv', 'salao'] });
  });

  it('catálogo público: planos e módulos à venda com preço e economia', async () => {
    const res = await http().get('/public/catalog');
    expect(res.status).toBe(200);
    expect(res.body.modules.map((m: { code: string }) => m.code)).toEqual(['cardapio', 'pdv', 'salao', 'entregas', 'gestao', 'trafego', 'redes', 'consultoria']);
    expect(res.body.modules.find((m: { code: string }) => m.code === 'redes')).toMatchObject({ monthlyCents: 149000, service: true });
    // Gestão 360: avulsos somam 99,90 + 79 + 69 + 59 + 249 = 555,90; plano 489 → economia 66,90.
    expect(res.body.plans.find((p: { name: string }) => p.name === 'Gestão 360')).toMatchObject({ monthlyCents: 48900, savingsCents: 6690 });
  });

  it('preço avulso do módulo: só o super admin muda', async () => {
    const res = await asAdmin(http().put('/admin/modules/entregas')).send({ monthlyCents: 6900 });
    expect(res.body).toMatchObject({ code: 'entregas', monthlyCents: 6900 });
    await asAdmin(http().put('/admin/modules/entregas')).send({ monthlyCents: 5900 }).expect(200);
    expect((await asAdmin(http().put('/admin/modules/nao-existe')).send({ monthlyCents: 1 })).status).toBe(404);
  });

  it('super admin cria e edita plano (preço, comissão e módulos)', async () => {
    const body = { name: 'Plano Teste', monthlyCents: 9990, commissionBps: 199, modules: ['cardapio', 'gestao'] };
    const res = await asAdmin(http().post('/admin/plans')).send(body);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: 'Plano Teste', monthlyCents: 9990, commissionBps: 199, commissionFixedCents: null, active: true });
    expect((await asAdmin(http().post('/admin/plans')).send(body)).status).toBe(409);
    expect((await asAdmin(http().post('/admin/plans')).send({ ...body, name: 'Sem módulo', modules: [] })).status).toBe(400);
    const upd = await asAdmin(http().put(`/admin/plans/${res.body.id}`)).send({ ...body, monthlyCents: 10990, commissionBps: null });
    expect(upd.body).toMatchObject({ monthlyCents: 10990, commissionBps: null });
    plans = (await asAdmin(http().get('/admin/plans'))).body;
  });

  it('cria restaurante num plano com gestão e cardápio ligados', async () => {
    const essencial = plans.find((p) => p.name === 'Plano Teste')!;
    const res = await asAdmin(http().post('/admin/tenants')).send({
      name: 'Pizzaria Teste',
      cnpj: '12345678000190',
      planId: essencial.id,
    });
    expect(res.status).toBe(201);
    tenantId = res.body.id;
    expect(res.body.activeModules).toEqual(['cardapio', 'gestao']);
  });

  it('não aceita CNPJ repetido', async () => {
    const res = await asAdmin(http().post('/admin/tenants')).send({ name: 'Outra', cnpj: '12345678000190' });
    expect(res.status).toBe(409);
  });

  it('cria o dono do restaurante, que faz login e vê seus módulos', async () => {
    const add = await asAdmin(http().post(`/admin/tenants/${tenantId}/users`)).send({
      name: 'Dono Teste',
      email: 'dono@pizzaria.test',
      password: 'senha-forte-1',
      role: 'OWNER',
    });
    expect(add.status).toBe(201);

    const login = await http().post('/auth/login').send({ email: 'dono@pizzaria.test', password: 'senha-forte-1' });
    expect(login.status).toBe(200);
    ownerToken = login.body.accessToken;
    expect(login.body.user.tenants).toEqual([
      expect.objectContaining({ id: tenantId, role: 'OWNER', activeModules: ['cardapio', 'gestao'] }),
    ]);
  });

  it('o dono não acessa o painel admin', async () => {
    const res = await http().get('/admin/tenants').set('Authorization', `Bearer ${ownerToken}`);
    expect(res.status).toBe(403);
  });

  it('módulo ligado responde; módulo desligado é bloqueado', async () => {
    expect((await asOwner(http().get('/gestao/status'))).status).toBe(200);
    const blocked = await asOwner(http().get('/trafego/status'));
    expect(blocked.status).toBe(403);
    expect(blocked.body.message).toContain('trafego');
  });

  it('rota de módulo exige o restaurante no cabeçalho', async () => {
    const res = await http().get('/gestao/status').set('Authorization', `Bearer ${ownerToken}`);
    expect(res.status).toBe(400);
  });

  it('admin liga o tráfego e o dono passa a acessar; desligar bloqueia de novo', async () => {
    const on = await asAdmin(http().put(`/admin/tenants/${tenantId}/modules/trafego`)).send({ active: true });
    expect(on.status).toBe(200);
    expect((await asOwner(http().get('/trafego/status'))).status).toBe(200);

    await asAdmin(http().put(`/admin/tenants/${tenantId}/modules/trafego`)).send({ active: false });
    expect((await asOwner(http().get('/trafego/status'))).status).toBe(403);
  });

  it('trocar de plano sincroniza as chaves', async () => {
    const cardapio = plans.find((p) => p.name === 'Cardápio Digital')!;
    const res = await asAdmin(http().put(`/admin/tenants/${tenantId}/plan`)).send({ planId: cardapio.id });
    expect(res.status).toBe(200);
    expect(res.body.activeModules).toEqual(['cardapio']);
    expect((await asOwner(http().get('/gestao/status'))).status).toBe(403);
    const ctx = await asOwner(http().get('/tenant/context'));
    expect(ctx.body.activeModules).toEqual(['cardapio']);
  });

  it('usuário de outro restaurante não entra neste', async () => {
    const other = await asAdmin(http().post('/admin/tenants')).send({ name: 'Hamburgueria Teste' });
    const res = await http()
      .get('/tenant/context')
      .set('Authorization', `Bearer ${ownerToken}`)
      .set('x-tenant-id', other.body.id);
    expect(res.status).toBe(403);
  });

  it('suspender o restaurante bloqueia o dono, mas não o admin', async () => {
    await asAdmin(http().patch(`/admin/tenants/${tenantId}`)).send({ status: 'SUSPENDED' });
    expect((await asOwner(http().get('/tenant/context'))).status).toBe(403);
    const adminCtx = await asAdmin(http().get('/tenant/context')).set('x-tenant-id', tenantId);
    expect(adminCtx.status).toBe(200);
  });

  it('gestor de conta só vê a carteira e não mexe em módulos', async () => {
    const staff = await asAdmin(http().post('/admin/staff')).send({
      name: 'Gestora',
      email: 'gestora@delivery360.local',
      password: 'senha-forte-2',
      staffRole: 'ACCOUNT_MANAGER',
    });
    expect(staff.status).toBe(201);
    const login = await http().post('/auth/login').send({ email: 'gestora@delivery360.local', password: 'senha-forte-2' });
    const amToken = login.body.accessToken;

    expect((await http().get('/admin/tenants').set('Authorization', `Bearer ${amToken}`)).body).toEqual([]);

    // Sem a loja na carteira: nada do informe diário dela.
    const am = (r: request.Test) => r.set('Authorization', `Bearer ${amToken}`);
    expect((await am(http().get(`/admin/informe-diario/${tenantId}`))).status).toBe(404);
    expect((await am(http().get(`/admin/informe-diario/${tenantId}/previa.png`))).status).toBe(404);
    expect((await am(http().post(`/admin/informe-diario/${tenantId}/enviar`)).send({})).status).toBe(404);

    // Campanhas da rede valem para todas as lojas: só o super admin.
    expect((await am(http().get('/admin/campaigns'))).status).toBe(403);
    expect((await am(http().post('/admin/campaigns')).send({ title: 'Tudo grátis', imageUrl: 'https://x.test/a.png', couponCode: 'GRATIS', type: 'PERCENT', value: 100 })).status).toBe(403);

    await asAdmin(http().put(`/admin/tenants/${tenantId}/account-managers`)).send({ userIds: [staff.body.id] });
    const list = await http().get('/admin/tenants').set('Authorization', `Bearer ${amToken}`);
    expect(list.body.map((t: { id: string }) => t.id)).toEqual([tenantId]);
    expect((await am(http().get(`/admin/informe-diario/${tenantId}`))).status).toBe(200);

    const toggle = await http()
      .put(`/admin/tenants/${tenantId}/modules/gestao`)
      .set('Authorization', `Bearer ${amToken}`)
      .send({ active: true });
    expect(toggle.status).toBe(403);
  });

  it('financeiro travado: evento com erro guarda o motivo e aparece só para o super admin', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { PrismaService } = require('../src/prisma/prisma.service');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { GestaoSyncService } = require('../src/gestao/gestao-sync.service');
    const prisma = app.get(PrismaService);
    const ev = await prisma.domainEvent.create({ data: { tenantId, type: 'pedido.recebido', payload: { orderId: 'nao-e-um-id' } } });
    const later = await prisma.domainEvent.create({ data: { tenantId, type: 'pedido.status', payload: {} } });
    try {
      expect((await asAdmin(http().get('/admin/financeiro-travado'))).body).toEqual([]);
      await app.get(GestaoSyncService).processPending(tenantId);
      await app.get(GestaoSyncService).processPending(tenantId);
      const saved = await prisma.domainEvent.findUniqueOrThrow({ where: { id: ev.id } });
      expect(saved).toMatchObject({ processedAt: null, attempts: 2 });
      expect(saved.lastError).toBeTruthy();

      const res = await asAdmin(http().get('/admin/financeiro-travado'));
      expect(res.status).toBe(200);
      expect(res.body).toEqual([
        expect.objectContaining({ tenantId, pendingEvents: 2, event: expect.objectContaining({ id: ev.id, type: 'pedido.recebido', attempts: 2 }) }),
      ]);

      const am = await http().post('/auth/login').send({ email: 'gestora@delivery360.local', password: 'senha-forte-2' });
      expect((await http().get('/admin/financeiro-travado').set('Authorization', `Bearer ${am.body.accessToken}`)).status).toBe(403);
      expect((await asOwner(http().get('/admin/financeiro-travado'))).status).toBe(403);
    } finally {
      await prisma.domainEvent.deleteMany({ where: { id: { in: [ev.id, later.id] } } });
    }
  });

  it('registra tudo no log de auditoria', async () => {
    const res = await asAdmin(http().get(`/admin/audit-logs?tenantId=${tenantId}`));
    const actions = res.body.map((l: { action: string }) => l.action);
    expect(actions).toEqual(
      expect.arrayContaining(['tenant.create', 'membership.create', 'tenant.set_module', 'tenant.set_plan', 'tenant.update']),
    );
  });

  it('endereço com caractere inválido dá 400, não erro interno', async () => {
    for (const url of ['/public/orders/%00', '/public/stores/abc%00d', '/public/stores/abc/fidelidade?telefone=%00']) {
      const res = await request(app.getHttpServer()).get(url);
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Endereço inválido.');
    }
    expect((await request(app.getHttpServer()).get('/public/orders/nao-existe')).status).toBe(404);
  });
});
