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
const { customerSecret, hashCode } = require('../src/cardapio/customer-session');

const CPF = '529.982.247-25';
const CPF2 = '111.444.777-35';
const CPF3 = '935.411.347-80';

describe('App Restora360 Motoboy: CPF e senha de 6 números (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let adminToken: string;
  const stores: Record<'a' | 'b', { tenantId: string; owner: string; staff: string; slug: string; product: string; zone: string; courier: string; token: string }> = {} as never;

  const http = () => request(app.getHttpServer());
  const as = (s: 'a' | 'b', who: 'owner' | 'staff' = 'owner') => {
    const set = (r: request.Test) => r.set('Authorization', `Bearer ${stores[s][who]}`).set('x-tenant-id', stores[s].tenantId);
    return {
      get: (url: string) => set(http().get(url)),
      post: (url: string) => set(http().post(url)),
      patch: (url: string) => set(http().patch(url)),
      put: (url: string) => set(http().put(url)),
      delete: (url: string) => set(http().delete(url)),
    };
  };
  const motoboy = (session: string) => ({
    get: (url: string) => http().get(`/public/courier-app${url}`).set('x-courier-session', session),
    post: (url: string) => http().post(`/public/courier-app${url}`).set('x-courier-session', session),
  });

  async function setupStore(key: 'a' | 'b', name: string, planId: string) {
    const tenantId = (await http().post('/admin/tenants').set('Authorization', `Bearer ${adminToken}`).send({ name, planId })).body.id;
    for (const [email, role] of [[`dono@${key}.test`, 'OWNER'], [`func@${key}.test`, 'STAFF']]) {
      await http().post(`/admin/tenants/${tenantId}/users`).set('Authorization', `Bearer ${adminToken}`).send({ name: role, email, password: 'senha-forte-1', role });
    }
    const owner = (await http().post('/auth/login').send({ email: `dono@${key}.test`, password: 'senha-forte-1' })).body.accessToken;
    const staff = (await http().post('/auth/login').send({ email: `func@${key}.test`, password: 'senha-forte-1' })).body.accessToken;
    stores[key] = { tenantId, owner, staff, slug: '', product: '', zone: '', courier: '', token: '' };
    stores[key].slug = (await as(key).get('/cardapio/store')).body.slug;
    await as(key).put('/cardapio/store').send({ isOpen: true });
    const cat = (await as(key).post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
    stores[key].product = (await as(key).post('/cardapio/products').send({ categoryId: cat, name: 'X-Burger', priceCents: 3000 })).body.id;
    stores[key].zone = (await as(key).post('/cardapio/zones').send({ name: 'Centro', feeCents: 500 })).body.id;
    const c = (await as(key).post('/entregas/couriers').send({ name: 'Carlos Moto', phone: '(11) 91111-2222' })).body;
    stores[key].courier = c.id;
    stores[key].token = c.accessToken;
  }

  async function preparingOrder(key: 'a' | 'b') {
    const res = await http().post(`/public/stores/${stores[key].slug}/orders`).send({
      type: 'DELIVERY',
      customer: { name: 'Cliente', phone: '(11) 98765-4321' },
      address: { zoneId: stores[key].zone, street: 'Rua B', number: '20' },
      items: [{ productId: stores[key].product, quantity: 2 }],
      paymentMethod: 'CASH_ON_DELIVERY',
    });
    const order = await prisma.order.findUniqueOrThrow({ where: { trackingCode: res.body.trackingCode } });
    await as(key, 'staff').patch(`/cardapio/orders/${order.id}/status`).send({ status: 'IN_PREPARATION' }).expect(200);
    return { id: order.id as string, code: res.body.trackingCode as string };
  }

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const plans = (await http().get('/admin/plans').set('Authorization', `Bearer ${adminToken}`)).body;
    const full = plans.find((p: { name: string }) => p.name === 'Gestão 360');
    await setupStore('a', 'Burger A', full.id);
    await setupStore('b', 'Pizza B', full.id);
  });

  afterAll(async () => {
    await app.close();
  });

  let tempPin: string;
  let session: string;

  it('só dono ou gerente libera o app, com CPF válido; a senha provisória sai uma vez e só o hash fica no banco', async () => {
    expect((await as('a', 'staff').post(`/entregas/couriers/${stores.a.courier}/app-access`).send({ cpf: CPF })).status).toBe(403);
    expect((await as('a').post(`/entregas/couriers/${stores.a.courier}/app-access`).send({ cpf: '123.456.789-00' })).status).toBe(400);
    const res = await as('a').post(`/entregas/couriers/${stores.a.courier}/app-access`).send({ cpf: CPF }).expect(200);
    expect(res.body).toMatchObject({ cpf: CPF, reused: false, tempPin: expect.stringMatching(/^\d{6}$/) });
    tempPin = res.body.tempPin;
    const account = await prisma.courierAccount.findUniqueOrThrow({ where: { cpf: '52998224725' } });
    expect(account.pinHash).not.toContain(tempPin);
    expect(account.mustChangePin).toBe(true);
    expect((await as('a').get('/entregas/couriers/app-access')).body).toEqual([{ courierId: stores.a.courier, cpf: CPF, status: 'PENDING' }]);
  });

  it('login com CPF formatado ou não; erro genérico para senha errada e CPF sem cadastro', async () => {
    const wrongPin = tempPin === '000001' ? '000002' : '000001';
    const bad = await http().post('/public/courier-app/login').send({ cpf: CPF, pin: wrongPin });
    const unknown = await http().post('/public/courier-app/login').send({ cpf: CPF2, pin: wrongPin });
    expect(bad.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(bad.body.message).toBe(unknown.body.message);

    const ok = await http().post('/public/courier-app/login').send({ cpf: '52998224725', pin: tempPin }).expect(200);
    expect(ok.body).toMatchObject({ mustChangePin: true, links: [{ courierId: stores.a.courier, storeName: expect.any(String) }] });
    session = ok.body.session;
    // Com a senha provisória, ainda não trabalha.
    expect((await motoboy(session).get(`/couriers/${stores.a.courier}`)).status).toBe(403);
  });

  it('troca a senha provisória (aceita zero à esquerda, recusa senha fácil) e entra em Minhas entregas', async () => {
    expect((await motoboy(session).post('/pin').send({ currentPin: tempPin, newPin: '123456' })).status).toBe(400);
    expect((await motoboy(session).post('/pin').send({ currentPin: '999999', newPin: '048213' })).status).toBe(400);
    await motoboy(session).post('/pin').send({ currentPin: tempPin, newPin: '048213' }).expect(200);
    expect((await motoboy(session).get('/me')).body).toMatchObject({ mustChangePin: false, cpf: '***.982.247-**' });
    const view = await motoboy(session).get(`/couriers/${stores.a.courier}`).expect(200);
    expect(view.body.courier.name).toBe('Carlos Moto');
    // A sessão nunca dá acesso ao link secreto.
    expect(JSON.stringify(view.body)).not.toContain(stores.a.token);
  });

  it('o mesmo CPF em outra loja: só liga (sem trocar a senha) e o motoboy escolhe a loja', async () => {
    const res = await as('b').post(`/entregas/couriers/${stores.b.courier}/app-access`).send({ cpf: CPF }).expect(200);
    expect(res.body).toMatchObject({ reused: true, tempPin: null });
    expect((await as('b').post(`/entregas/couriers/${stores.b.courier}/app-access/reset`)).status).toBe(409);
    const me = await motoboy(session).get('/me').expect(200);
    expect(me.body.links.map((l: { courierId: string }) => l.courierId).sort()).toEqual([stores.a.courier, stores.b.courier].sort());
    // Motoboy de outra loja sem vínculo com o CPF: não abre.
    const other = (await as('b').post('/entregas/couriers').send({ name: 'Outro', phone: '(11) 92222-3333' })).body.id;
    expect((await motoboy(session).get(`/couriers/${other}`)).status).toBe(404);
  });

  it('app e link antigo mostram as mesmas entregas; retirada e entrega pelo app atualizam o rastreio; toque duplo não duplica', async () => {
    const o = await preparingOrder('a');
    await as('a', 'staff').post('/entregas/batches').send({ courierId: stores.a.courier, orderIds: [o.id] }).expect(201);
    const byApp = (await motoboy(session).get(`/couriers/${stores.a.courier}`)).body;
    const byLink = (await http().get(`/public/courier/${stores.a.token}`)).body;
    expect(byApp.batches.map((b: { id: string }) => b.id)).toEqual(byLink.batches.map((b: { id: string }) => b.id));
    expect(byApp.batches[0].orders[0]).toMatchObject({ id: o.id, status: 'IN_PREPARATION', items: [{ quantity: 2, name: 'X-Burger' }] });

    // Ainda em preparo: retirada não passa.
    expect((await motoboy(session).post(`/couriers/${stores.a.courier}/pickup`).send({ orderIds: [o.id] })).status).toBe(409);
    await as('a', 'staff').patch(`/cardapio/orders/${o.id}/status`).send({ status: 'READY' }).expect(200);
    const [p1, p2] = await Promise.all([
      motoboy(session).post(`/couriers/${stores.a.courier}/pickup`).send({ orderIds: [o.id] }),
      motoboy(session).post(`/couriers/${stores.a.courier}/pickup`).send({ orderIds: [o.id] }),
    ]);
    expect([p1.status, p2.status]).toEqual([200, 200]);
    expect(await prisma.orderStatusHistory.count({ where: { orderId: o.id, status: 'OUT_FOR_DELIVERY' } })).toBe(1);
    expect((await http().get(`/public/orders/${o.code}`)).body.status).toBe('OUT_FOR_DELIVERY');

    await motoboy(session).post(`/couriers/${stores.a.courier}/orders/${o.id}/deliver`).send({ code: '4321', receiverName: 'Maria' }).expect(200);
    const again = await motoboy(session).post(`/couriers/${stores.a.courier}/orders/${o.id}/deliver`).send({ code: '4321', receiverName: 'Maria' }).expect(200);
    expect(again.body.already).toBe(true);
    expect(await prisma.deliveryAttempt.count({ where: { orderId: o.id } })).toBe(1);
    expect((await http().get(`/public/orders/${o.code}`)).body.status).toBe('COMPLETED');
    const history = await motoboy(session).get(`/couriers/${stores.a.courier}/history`).expect(200);
    expect(history.body.items[0]).toMatchObject({ outcome: 'DELIVERED', createdAt: expect.any(String) });
  });

  it('pedido atribuído a outro motoboy não aparece nem aceita ação pelo app', async () => {
    const other = (await as('a').post('/entregas/couriers').send({ name: 'Joana', phone: '(11) 93333-4444' })).body.id;
    const o = await preparingOrder('a');
    await as('a', 'staff').post('/entregas/batches').send({ courierId: other, orderIds: [o.id] }).expect(201);
    await as('a', 'staff').patch(`/cardapio/orders/${o.id}/status`).send({ status: 'READY' }).expect(200);
    const view = (await motoboy(session).get(`/couriers/${stores.a.courier}`)).body;
    expect(JSON.stringify(view)).not.toContain(o.id);
    expect((await motoboy(session).post(`/couriers/${stores.a.courier}/pickup`).send({ orderIds: [o.id] })).status).toBe(409);
    expect((await motoboy(session).post(`/couriers/${stores.a.courier}/orders/${o.id}/deliver`).send({ code: '4321', receiverName: 'Maria' })).status).toBe(404);
  });

  it('motoboy inativo: a loja some da lista; sem nenhuma loja, a sessão acaba', async () => {
    await as('b').patch(`/entregas/couriers/${stores.b.courier}`).send({ active: false }).expect(200);
    expect((await motoboy(session).get('/me')).body.links).toHaveLength(1);
    expect((await motoboy(session).get(`/couriers/${stores.b.courier}`)).status).toBe(404);
    await as('a').patch(`/entregas/couriers/${stores.a.courier}`).send({ active: false }).expect(200);
    expect((await motoboy(session).get('/me')).status).toBe(401);
    expect((await http().post('/public/courier-app/login').send({ cpf: CPF, pin: '048213' })).status).toBe(403);
    await as('a').patch(`/entregas/couriers/${stores.a.courier}`).send({ active: true }).expect(200);
    await as('b').patch(`/entregas/couriers/${stores.b.courier}`).send({ active: true }).expect(200);
  });

  it('esqueci minha senha: resposta igual para qualquer CPF; código certo troca a senha e encerra as sessões', async () => {
    const s1 = (await http().post('/public/courier-app/login').send({ cpf: CPF, pin: '048213' }).expect(200)).body.session;
    expect((await http().post('/public/courier-app/forgot').send({ cpf: CPF2 }).expect(200)).body).toEqual({ sent: true });
    expect((await http().post('/public/courier-app/forgot').send({ cpf: CPF }).expect(200)).body).toEqual({ sent: true });

    // O WhatsApp da loja de teste não está conectado: o código é gravado aqui como se tivesse chegado.
    const account = await prisma.courierAccount.findUniqueOrThrow({ where: { cpf: '52998224725' } });
    await prisma.courierResetCode.create({
      data: { accountId: account.id, codeHash: hashCode('314159', 'motoboy', account.id, customerSecret()), expiresAt: new Date(Date.now() + 600_000) },
    });
    expect((await http().post('/public/courier-app/reset').send({ cpf: CPF, code: '000000', newPin: '070809' })).status).toBe(400);
    const ok = await http().post('/public/courier-app/reset').send({ cpf: CPF, code: '314159', newPin: '070809' }).expect(200);
    expect(ok.body.session).toEqual(expect.any(String));
    // Código usado não vale de novo; sessão antiga acabou.
    expect((await http().post('/public/courier-app/reset').send({ cpf: CPF, code: '314159', newPin: '070810' })).status).toBe(400);
    expect((await motoboy(s1).get('/me')).status).toBe(401);
    session = ok.body.session;
    expect((await motoboy(session).get('/me')).status).toBe(200);
  });

  it('a loja gera senha provisória nova (só quando não há outra loja) e as sessões acabam', async () => {
    await as('b').delete(`/entregas/couriers/${stores.b.courier}/app-access`).expect(200);
    expect((await motoboy(session).get('/me')).body.links).toHaveLength(1);
    const res = await as('a').post(`/entregas/couriers/${stores.a.courier}/app-access/reset`).expect(200);
    expect(res.body.tempPin).toMatch(/^\d{6}$/);
    expect((await motoboy(session).get('/me')).status).toBe(401);
  });

  it('sair encerra a sessão', async () => {
    const login = await http().post('/public/courier-app/login').send({ cpf: CPF, pin: (await as('a').post(`/entregas/couriers/${stores.a.courier}/app-access/reset`)).body.tempPin }).expect(200);
    await motoboy(login.body.session).post('/logout').expect(200);
    expect((await motoboy(login.body.session).get('/me')).status).toBe(401);
  });

  it('erros seguidos travam o CPF com espera e a resposta não muda para CPF sem cadastro', async () => {
    const tries = async (cpf: string) => {
      const out: number[] = [];
      for (let i = 0; i < 6; i++) out.push((await http().post('/public/courier-app/login').send({ cpf, pin: '999990' })).status);
      return out;
    };
    expect(await tries(CPF)).toEqual([401, 401, 401, 401, 401, 429]);
    expect(await tries(CPF3)).toEqual([401, 401, 401, 401, 401, 429]);
    const locked = await http().post('/public/courier-app/login').send({ cpf: CPF, pin: '999990' });
    expect(locked.body.message).toMatch(/Espere 1 minuto/);
  });
});
