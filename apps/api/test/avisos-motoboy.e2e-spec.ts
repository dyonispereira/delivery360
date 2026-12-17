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

describe('Avisos e cadastro do motoboy (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let ownerToken: string;
  let waiterToken: string;
  let tenantId: string;
  const ids: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    patch: (url: string) => http().patch(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    delete: (url: string) => http().delete(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
  });
  const owner = () => as(ownerToken);
  const waiter = () => as(waiterToken);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Delivery dos Avisos' })).body.id;
    for (const m of ['cardapio', 'entregas']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    for (const [name, email, role] of [
      ['Dona Rosa', 'dono@avisos.test', 'OWNER'],
      ['Caio Lima', 'func@avisos.test', 'STAFF'],
    ]) {
      await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name, email, password: 'senha-forte-1', role });
    }
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@avisos.test', password: 'senha-forte-1' })).body.accessToken;
    waiterToken = (await http().post('/auth/login').send({ email: 'func@avisos.test', password: 'senha-forte-1' })).body.accessToken;
    await owner().get('/cardapio/store');
    for (const [k, name, phone] of [
      ['ze', 'Zé Motoca', '65991230001'],
      ['lu', 'Lu Entregas', '65991230002'],
    ]) {
      const c = (await owner().post('/entregas/couriers').send({ name, phone, feeCents: 700 })).body;
      ids[k] = c.id;
      ids[`${k}Token`] = c.accessToken;
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it('cadastro completo: dono edita moto, Pix e observação; funcionário não edita', async () => {
    const body = { name: 'José Motoca', phone: '(65) 99123-0009', plate: 'abc1d23', vehicle: 'Honda CG 160 vermelha', pixKey: 'ze@pix.com', notes: 'Trabalha à noite', feeCents: 800 };
    expect((await waiter().patch(`/entregas/couriers/${ids.ze}`).send(body)).status).toBe(403);
    const res = await owner().patch(`/entregas/couriers/${ids.ze}`).send(body);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'José Motoca', phone: '65991230009', plate: 'ABC1D23', vehicle: 'Honda CG 160 vermelha', pixKey: 'ze@pix.com', notes: 'Trabalha à noite', feeCents: 800 });
    expect((await owner().patch(`/entregas/couriers/${ids.ze}`).send({ phone: '123' })).status).toBe(400);
    expect(await prisma.auditLog.count({ where: { tenantId, action: 'courier.update' } })).toBe(1);
    // Funcionário vê a lista para montar lote, mas sem Pix e observação.
    const staffList = (await waiter().get('/entregas/couriers')).body.find((c: { id: string }) => c.id === ids.ze);
    expect(staffList).toMatchObject({ name: 'José Motoca', vehicle: 'Honda CG 160 vermelha' });
    expect(staffList.pixKey).toBeUndefined();
    expect(staffList.notes).toBeUndefined();
  });

  it('aviso para todos e incentivo só para um; o motoboy vê no app e marca "Entendi"', async () => {
    expect((await waiter().post('/entregas/avisos').send({ kind: 'AVISO', title: 'Chuva', body: 'Cuidado na pista' })).status).toBe(403);
    expect((await owner().post('/entregas/avisos').send({ kind: 'AVISO', title: 'Chuva', body: 'x', expiresOn: '2020-01-01' })).status).toBe(400);
    const all = await owner().post('/entregas/avisos').send({ kind: 'AVISO', title: 'Chuva forte hoje', body: 'Use capa e vá com calma.', whatsapp: true });
    expect(all.status).toBe(201);
    // Sem WhatsApp conectado o aviso fica só no app e a tela avisa.
    expect(all.body).toMatchObject({ whatsappSent: null, whatsappUnavailable: true });
    const bonus = await owner().post('/entregas/avisos').send({ kind: 'INCENTIVO', title: 'Bônus de sexta', body: 'R$ 20 a mais com 15 entregas.', courierId: ids.lu, expiresOn: '2099-12-31' });
    expect(bonus.status).toBe(201);

    const ze = (await http().get(`/public/courier/${ids.zeToken}`)).body;
    expect(ze.notices.map((n: { title: string; read: boolean }) => [n.title, n.read])).toEqual([['Chuva forte hoje', false]]);
    const lu = (await http().get(`/public/courier/${ids.luToken}`)).body;
    expect(lu.notices.map((n: { title: string }) => n.title)).toEqual(['Bônus de sexta', 'Chuva forte hoje']);

    expect((await http().post(`/public/courier/${ids.zeToken}/avisos/${bonus.body.id}/lido`)).status).toBe(404);
    await http().post(`/public/courier/${ids.zeToken}/avisos/${all.body.id}/lido`).expect(200);
    await http().post(`/public/courier/${ids.zeToken}/avisos/${all.body.id}/lido`).expect(200);
    expect((await http().get(`/public/courier/${ids.zeToken}`)).body.notices[0].read).toBe(true);

    const list = (await waiter().get('/entregas/avisos')).body;
    expect(list.find((n: { id: string }) => n.id === all.body.id)).toMatchObject({ readCount: 1, targetCount: 2, readers: ['José Motoca'], userName: 'Dona Rosa', active: true });
    expect(list.find((n: { id: string }) => n.id === bonus.body.id)).toMatchObject({ courierName: 'Lu Entregas', targetCount: 1, readCount: 0 });
  });

  it('tirar o aviso: some do app e continua no histórico', async () => {
    const list = (await owner().get('/entregas/avisos')).body;
    const id = list.find((n: { title: string }) => n.title === 'Chuva forte hoje').id;
    expect((await waiter().delete(`/entregas/avisos/${id}`)).status).toBe(403);
    await owner().delete(`/entregas/avisos/${id}`).expect(200);
    const lu = (await http().get(`/public/courier/${ids.luToken}`)).body;
    expect(lu.notices.map((n: { title: string }) => n.title)).toEqual(['Bônus de sexta']);
    expect((await owner().get('/entregas/avisos')).body.find((n: { id: string }) => n.id === id).active).toBe(false);
  });
});
