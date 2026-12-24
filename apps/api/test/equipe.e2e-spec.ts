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

describe('Equipe: o dono cria os acessos da loja (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  const tenants: Record<string, string> = {};
  const tokens: Record<string, string> = {};
  const PASS = 'senha-forte-1';

  const http = () => request(app.getHttpServer());
  type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
  const call = (who: string, method: Method, url: string, tenant = 'a') =>
    http()[method](url).set('Authorization', `Bearer ${tokens[who]}`).set('x-tenant-id', tenants[tenant]);
  const login = (email: string, password = PASS) => http().post('/auth/login').send({ email, password });
  const member = async (email: string, tenant = 'a') =>
    (await call(tenant === 'z' ? 'outro' : 'dono', 'get', '/equipe', tenant)).body.find((m: { email: string }) => m.email === email);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    tokens.admin = (await login('admin@delivery360.local', 'admin123')).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${tokens.admin}`);
    for (const [k, name] of [['a', 'Equipe A'], ['b', 'Equipe B'], ['z', 'Equipe Z']]) {
      tenants[k] = (await admin(http().post('/admin/tenants')).send({ name })).body.id;
      for (const m of ['cardapio', 'pdv', 'salao', 'gestao', 'entregas']) await admin(http().put(`/admin/tenants/${tenants[k]}/modules/${m}`)).send({ active: true });
    }
    const add = (t: string, name: string, email: string) => admin(http().post(`/admin/tenants/${tenants[t]}/users`)).send({ name, email, password: PASS, role: 'OWNER' }).expect(201);
    await add('a', 'Dona Ana', 'ana@equipe.test');
    await add('b', 'Dona Ana', 'ana@equipe.test');
    await add('z', 'Seu Zeca', 'zeca@equipe.test');
    tokens.dono = (await login('ana@equipe.test')).body.accessToken;
    tokens.outro = (await login('zeca@equipe.test')).body.accessToken;
    await call('dono', 'get', '/cardapio/store');
    await prisma.store.update({ where: { tenantId: tenants.a }, data: { isOpen: true } });
  });

  afterAll(async () => {
    await app.close();
  });

  it('cria uma pessoa em cada cargo, sem passar pelo admin, e todas entram', async () => {
    for (const [key, role] of [['gerente', 'MANAGER'], ['caixa', 'CASHIER'], ['garcom', 'WAITER'], ['cozinha', 'KITCHEN'], ['geral', 'STAFF']]) {
      const res = await call('dono', 'post', '/equipe').send({ name: `Pessoa ${key}`, email: ` ${key.toUpperCase()}@equipe.test `, password: PASS, role });
      expect(res.status).toBe(201);
      expect(res.body.sameLogin).toBe(false);
      const entered = await login(`${key}@equipe.test`);
      expect(entered.body.user.tenants).toMatchObject([{ id: tenants.a, role }]);
      tokens[key] = entered.body.accessToken;
    }
    const list = (await call('dono', 'get', '/equipe')).body;
    expect(list).toHaveLength(6);
    expect(list[0]).toMatchObject({ role: 'OWNER', me: true, canEdit: false });
    expect(JSON.stringify(list)).not.toContain('password');
  });

  it('só o dono mexe na equipe, e só na loja dele', async () => {
    for (const who of ['gerente', 'caixa', 'garcom', 'cozinha', 'geral']) {
      expect((await call(who, 'get', '/equipe')).status).toBe(403);
      expect((await call(who, 'post', '/equipe').send({ name: 'Intruso', email: 'x@equipe.test', password: PASS, role: 'MANAGER' })).status).toBe(403);
    }
    expect((await call('dono', 'get', '/equipe', 'z')).status).toBe(403);
    const waiter = await member('garcom@equipe.test');
    expect((await call('outro', 'patch', `/equipe/${waiter.id}`, 'z').send({ name: 'Trocado', email: 'garcom@equipe.test', password: 'outra-senha-1', role: 'WAITER' })).status).toBe(404);
    expect((await call('outro', 'delete', `/equipe/${waiter.id}`, 'z')).status).toBe(404);
  });

  it('não cria outro dono nem mexe no acesso de um dono; confere os campos', async () => {
    const base = { name: 'Fulano', email: 'novo@equipe.test', password: PASS, role: 'STAFF' };
    expect((await call('dono', 'post', '/equipe').send({ ...base, role: 'OWNER' })).status).toBe(400);
    expect((await call('dono', 'post', '/equipe').send({ ...base, password: 'curta' })).status).toBe(400);
    expect((await call('dono', 'post', '/equipe').send({ ...base, password: undefined })).status).toBe(400);
    expect((await call('dono', 'post', '/equipe').send({ ...base, email: 'caixa@equipe.test' })).status).toBe(409);
    const me = await member('ana@equipe.test');
    expect((await call('dono', 'patch', `/equipe/${me.id}`).send({ name: 'Ana', email: 'ana@equipe.test', role: 'STAFF' })).status).toBe(403);
    expect((await call('dono', 'delete', `/equipe/${me.id}`)).status).toBe(403);
  });

  it('caixa: balcão, pedidos, salão e entregas; o resto é fechado', async () => {
    for (const url of ['/tenant/context', '/cardapio/pdv/caixa', '/cardapio/orders/board', '/cardapio/store', '/cardapio/salao/tables', '/entregas/overview', '/entregas/couriers']) {
      expect([url, (await call('caixa', 'get', url)).status]).toEqual([url, 200]);
    }
    expect((await call('caixa', 'post', '/cardapio/pdv/caixa/abrir').send({ openingCents: 0 })).status).toBe(201);
    for (const url of ['/gestao/summary', '/cardapio/menu', '/cardapio/orders/semana', '/cardapio/coupons', '/cardapio/fidelidade', '/cardapio/producao', '/estoque/itens', '/cardapio/pdv/maquininhas', '/cardapio/carteira', '/entregas/acertos']) {
      expect([url, (await call('caixa', 'get', url)).status]).toEqual([url, 403]);
    }
    expect((await call('caixa', 'put', '/cardapio/store').send({ name: 'x' })).status).toBe(403);
  });

  it('cozinha: vê o que preparar sem valor nem contato, anda o pedido e não cancela', async () => {
    const cat = (await call('dono', 'post', '/cardapio/categories').send({ name: 'Lanches' })).body.id;
    const product = (await call('dono', 'post', '/cardapio/products').send({ categoryId: cat, name: 'X-Tudo', priceCents: 3123 })).body.id;
    const table = (await call('dono', 'post', '/cardapio/salao/tables/bulk').send({ count: 1 })).body.tables[0].id;
    const orderId = (await call('garcom', 'post', `/cardapio/salao/tables/${table}/orders`).send({ items: [{ productId: product, quantity: 2, notes: 'sem cebola' }] })).body.orderId;
    // Dados de cliente com telefone e endereço, para conferir que a cozinha não recebe.
    await prisma.order.update({ where: { id: orderId }, data: { customerName: 'Maria Segredo', customerPhone: '65999998888', addressStreet: 'Rua Escondida' } });

    const board = await call('cozinha', 'get', '/cardapio/orders/board');
    expect(board.status).toBe(200);
    expect(board.body[0]).toMatchObject({ id: orderId, customerName: 'Maria', items: [{ name: 'X-Tudo', quantity: 2, notes: 'sem cebola' }] });
    const raw = JSON.stringify(board.body);
    for (const secret of ['Cents', '3123', '65999998888', 'Escondida', 'Segredo', 'trackingCode']) expect(raw).not.toContain(secret);

    expect((await call('cozinha', 'get', '/cardapio/producao')).status).toBe(200);
    expect((await call('cozinha', 'patch', `/cardapio/orders/${orderId}/status`).send({ status: 'CANCELLED' })).status).toBe(403);
    expect((await call('caixa', 'patch', `/cardapio/orders/${orderId}/status`).send({ status: 'CANCELLED' })).status).toBe(403);
    const moved = await call('cozinha', 'patch', `/cardapio/orders/${orderId}/status`).send({ status: 'IN_PREPARATION' });
    expect(moved.body).toEqual({ id: orderId, status: 'IN_PREPARATION' });
    for (const url of ['/cardapio/orders', `/cardapio/orders/${orderId}/detail`, '/cardapio/pdv/caixa', '/cardapio/salao/tables', '/cardapio/store', '/entregas/overview', '/gestao/summary']) {
      expect([url, (await call('cozinha', 'get', url)).status]).toEqual([url, 403]);
    }
    expect((await call('garcom', 'get', '/cardapio/orders/board')).status).toBe(403);
  });

  it('dono troca cargo, nome, e-mail e senha; vale na hora', async () => {
    const m = await member('caixa@equipe.test');
    const res = await call('dono', 'patch', `/equipe/${m.id}`).send({ name: 'Bia Caixa', email: 'bia@equipe.test', password: 'senha-nova-22', role: 'WAITER' });
    expect(res.status).toBe(200);
    // Senha trocada derruba a sessão antiga; entrando de novo, vale o cargo novo (garçom não abre o caixa).
    expect((await call('caixa', 'get', '/cardapio/pdv/caixa')).status).toBe(401);
    expect((await login('caixa@equipe.test')).status).toBe(401);
    const again = await login('bia@equipe.test', 'senha-nova-22');
    expect(again.status).toBe(200);
    tokens.caixa = again.body.accessToken;
    expect((await call('caixa', 'get', '/cardapio/pdv/caixa')).status).toBe(403);
    // E-mail de outra pessoa não passa.
    expect((await call('dono', 'patch', `/equipe/${m.id}`).send({ name: 'Bia', email: 'gerente@equipe.test', role: 'WAITER' })).status).toBe(409);
  });

  it('dono de duas lojas usa a mesma conta nas duas, sem trocar a senha', async () => {
    const res = await call('dono', 'post', '/equipe', 'b').send({ name: 'Outro nome', email: 'gerente@equipe.test', role: 'CASHIER' });
    expect(res.status).toBe(201);
    expect(res.body.sameLogin).toBe(true);
    expect((await login('gerente@equipe.test')).body.user).toMatchObject({ name: 'Pessoa gerente' });
    expect((await member('gerente@equipe.test')).canEditLogin).toBe(true);
  });

  it('não toma a conta de quem trabalha em loja de outro dono', async () => {
    await call('outro', 'post', '/equipe', 'z').send({ name: 'Zé Dois Empregos', email: 'ze@equipe.test', password: PASS, role: 'WAITER' }).expect(201);
    // Dono de outra loja não puxa a conta nem troca a senha dela.
    expect((await call('dono', 'post', '/equipe').send({ name: 'Zé', email: 'ze@equipe.test', password: 'invasor-123', role: 'STAFF' })).status).toBe(409);
    expect((await call('dono', 'post', '/equipe').send({ name: 'Adm', email: 'admin@delivery360.local', password: 'invasor-123', role: 'STAFF' })).status).toBe(409);
    // Ligada pela nossa equipe às duas lojas: cada dono muda só o cargo.
    await http().post(`/admin/tenants/${tenants.a}/users`).set('Authorization', `Bearer ${tokens.admin}`).send({ name: 'Zé', email: 'ze@equipe.test', role: 'WAITER' }).expect(201);
    const ze = await member('ze@equipe.test');
    expect(ze).toMatchObject({ canEdit: true, canEditLogin: false });
    const same = { name: ze.name, email: ze.email };
    expect((await call('dono', 'patch', `/equipe/${ze.id}`).send({ ...same, password: 'invasor-123', role: 'WAITER' })).status).toBe(403);
    expect((await call('dono', 'patch', `/equipe/${ze.id}`).send({ ...same, email: 'meu@equipe.test', role: 'WAITER' })).status).toBe(403);
    expect((await call('dono', 'patch', `/equipe/${ze.id}`).send({ ...same, role: 'STAFF' })).status).toBe(200);
    expect((await member('ze@equipe.test', 'z')).role).toBe('WAITER');
    expect((await login('ze@equipe.test')).status).toBe(200);
  });

  it('tirar o acesso vale na hora; voltar exige senha nova e esquece o Google e os 2 fatores antigos', async () => {
    const m = await member('geral@equipe.test');
    expect((await call('dono', 'delete', `/equipe/${m.id}`)).status).toBe(200);
    expect((await call('geral', 'get', '/tenant/context')).status).toBe(403);
    await prisma.user.update({ where: { id: m.id }, data: { googleSub: 'google-antigo', twoFactorSecret: 'x', twoFactorEnabledAt: new Date() } });

    const back = { name: 'Geral de volta', email: 'geral@equipe.test', role: 'STAFF' };
    expect((await call('dono', 'post', '/equipe').send(back)).status).toBe(400);
    expect((await call('dono', 'post', '/equipe').send({ ...back, password: 'senha-volta-1' })).status).toBe(201);
    expect((await login('geral@equipe.test')).status).toBe(401);
    expect((await login('geral@equipe.test', 'senha-volta-1')).body.accessToken).toBeTruthy();
    expect(await prisma.user.findUnique({ where: { id: m.id } })).toMatchObject({ googleSub: null, twoFactorEnabledAt: null });
    const logs = await prisma.auditLog.findMany({ where: { tenantId: tenants.a, entityId: m.id }, orderBy: { createdAt: 'asc' } });
    expect(logs.map((l: { action: string }) => l.action)).toEqual(['membership.create', 'membership.delete', 'membership.create']);
  });

  it('sem limite de pessoas', async () => {
    const res = await Promise.all(
      Array.from({ length: 15 }, (_, k) => call('outro', 'post', '/equipe', 'z').send({ name: `Garçom ${k}`, email: `g${k}@equipe.test`, password: PASS, role: 'WAITER' })),
    );
    expect(res.every((r) => r.status === 201)).toBe(true);
  });
});
