import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';
process.env.WHATSAPP_FAKE_ENABLED = 'true';
process.env.PUBLIC_API_URL = 'https://loja.delivery360.test/api';
process.env.WHATSAPP_PILOT_WEBHOOK_TOKEN = 'segredo-webhook';
delete process.env.ANTHROPIC_API_KEY;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaService } = require('../src/prisma/prisma.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { ProfitMenuService } = require('../src/whatsapp/profit-menu.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { FakeWhatsapp } = require('../src/whatsapp/whatsapp.provider');

/** Resumos do gerente de lucro: 5 envios de 3 imagens por dia, na hora da loja; o dono também pode pedir pelo menu. */
describe('Resumos do dia no WhatsApp do dono (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let menu: InstanceType<typeof ProfitMenuService>;
  let tenantId: string;
  let token: string;
  let instance: string;
  const phone = '5565988887777';
  const http = () => request(app.getHttpServer());
  const auth = (r: request.Test) => r.set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId);
  const images = () => FakeWhatsapp.images as { number: string; image: Buffer; caption: string }[];
  // Cuiabá (UTC−4): 11:05Z = 07:05 na loja.
  const at = (time: string, day = '2027-01-13') => new Date(`${day}T${time}:00Z`);
  let n = 0;
  const say = (text: string) =>
    http().post('/webhooks/whatsapp/evolution').set('x-delivery360-webhook-token', 'segredo-webhook')
      .send({ event: 'messages.upsert', instance, data: { key: { id: `m${++n}`, fromMe: false, remoteJid: `${phone}@s.whatsapp.net` }, message: { conversation: text } } })
      .expect(200);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    menu = app.get(ProfitMenuService);
    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Cantina do Menu' })).body.id;
    for (const m of ['cardapio', 'gestao']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Dona Lia', email: 'dono@menu.test', password: 'senha-forte-1', role: 'OWNER' });
    token = (await http().post('/auth/login').send({ email: 'dono@menu.test', password: 'senha-forte-1' })).body.accessToken;
    await auth(http().get('/cardapio/store')).expect(200);
    await prisma.store.update({ where: { tenantId }, data: { timezone: 'America/Cuiaba' } });
    instance = `menu-${tenantId}`;
    await prisma.whatsappAccount.create({ data: { tenantId, instanceName: instance, status: 'CONNECTED' } });
    FakeWhatsapp.instances.set(instance, 'open');
  });

  afterAll(async () => {
    await app.close();
  });

  it('salva o celular e liga os envios', async () => {
    await auth(http().post('/gestao/gerente/menu/enviar')).send({ envio: 0 }).expect(400);
    await auth(http().put('/gestao/gerente')).send({ phones: [phone], menuEnabled: true }).expect(200);
    expect((await auth(http().get('/gestao/gerente'))).body).toMatchObject({ phones: [phone], menuEnabled: true });
  });

  it('cada envio sai uma vez, no horário da loja, com as 15 opções no fim do dia', async () => {
    expect(await menu.tick(at('10:59'))).toBe(0);
    expect(await menu.tick(at('11:00'))).toBe(3);
    expect(await menu.tick(at('11:01'))).toBe(0);
    expect(images()[0]).toMatchObject({ number: phone, caption: expect.stringMatching(/Para começar o dia\* \(1 de 5\)\n\*Lucro de ontem/) });
    expect(images()[0].image.subarray(0, 2).toString('hex')).toBe('ffd8');
    expect(images()[1].caption).not.toContain('1 de 5');
    // 13h, 14h30 e 18h30 em Cuiabá = 17:00Z, 18:30Z e 22:30Z: nada no almoço nem à noite.
    expect(await menu.tick(at('17:00'))).toBe(0);
    for (const time of ['13:00', '14:30', '18:30', '20:30']) expect(await menu.tick(at(time))).toBe(3);
    expect(await menu.tick(at('22:30'))).toBe(0);
    const items = await prisma.profitMenuSend.findMany({ where: { tenantId, status: 'SENT' }, orderBy: { item: 'asc' }, select: { item: true } });
    expect(items.map((i: { item: number }) => i.item)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
  });

  it('não sai com a opção desligada, sem o módulo ou com a loja suspensa', async () => {
    const day = at('11:05', '2027-01-15');
    const blocked = async (off: () => Promise<unknown>, on: () => Promise<unknown>) => {
      await off();
      expect(await menu.tick(day)).toBe(0);
      await on();
    };
    await blocked(() => prisma.store.update({ where: { tenantId }, data: { profitMenuEnabled: false } }), () => prisma.store.update({ where: { tenantId }, data: { profitMenuEnabled: true } }));
    const where = { tenantId_moduleCode: { tenantId, moduleCode: 'gestao' } };
    await blocked(() => prisma.tenantModule.update({ where, data: { active: false } }), () => prisma.tenantModule.update({ where, data: { active: true } }));
    await blocked(() => prisma.tenant.update({ where: { id: tenantId }, data: { status: 'SUSPENDED' } }), () => prisma.tenant.update({ where: { id: tenantId }, data: { status: 'ACTIVE' } }));
    expect(await menu.tick(day)).toBe(3);
  });

  it('recusado pelo servidor: tenta de novo depois do intervalo', async () => {
    FakeWhatsapp.failSend = true;
    expect(await menu.tick(at('11:05', '2027-01-16'))).toBe(0);
    FakeWhatsapp.failSend = false;
    expect(await prisma.profitMenuSend.findFirst({ where: { tenantId, date: new Date('2027-01-16') } })).toMatchObject({ status: 'FAILED', attempts: 1 });
    await prisma.profitMenuSend.updateMany({ where: { tenantId, status: 'FAILED' }, data: { updatedAt: at('11:05', '2027-01-16') } });
    expect(await menu.tick(at('11:10', '2027-01-16'))).toBe(0);
    expect(await menu.tick(at('11:20', '2027-01-16'))).toBe(3);
  });

  it('o dono escolhe pelos números e recebe uma imagem por opção', async () => {
    images().length = 0;
    FakeWhatsapp.sent.length = 0;
    await say('1, 10 e 11');
    expect(images().map((i) => i.caption.split('\n')[0])).toEqual([expect.stringContaining('Lucro de ontem'), expect.stringContaining('Estoque'), expect.stringContaining('Contas a pagar')]);
    await say('menu');
    expect(images()).toHaveLength(4);
    await say('horário de pico');
    expect(images()).toHaveLength(5);
    expect(FakeWhatsapp.sent).toHaveLength(0);
    await say('99');
    expect(FakeWhatsapp.sent[0].text).toContain('Não tenho a opção 99');
    // Pergunta livre segue em texto.
    await say('vale a pena subir o preço?');
    expect(FakeWhatsapp.sent).toHaveLength(2);
    expect(images()).toHaveLength(5);
  });

  it('todas as opções viram imagem no painel e "enviar agora" manda o envio escolhido', async () => {
    for (const opcao of ['', ...Array.from({ length: 15 }, (_, i) => String(i + 1))]) {
      const r = await auth(http().get(`/gestao/gerente/imagem.jpg?opcao=${opcao}`)).expect(200);
      expect(r.headers['content-type']).toBe('image/jpeg');
    }
    await auth(http().get('/gestao/gerente/imagem.jpg?opcao=16')).expect(400);
    images().length = 0;
    expect((await auth(http().post('/gestao/gerente/menu/enviar')).send({ envio: 4 }).expect(200)).body).toEqual({ sent: 1, failed: 0 });
    expect(images()).toHaveLength(3);
    await auth(http().post('/gestao/gerente/menu/enviar')).send({ envio: 5 }).expect(400);
  });

  it('loja que usa o WhatsApp de outra não manda o menu', async () => {
    const slug = (await prisma.store.findUniqueOrThrow({ where: { tenantId } })).slug;
    process.env.WHATSAPP_SHARED_CONNECTIONS = JSON.stringify({ [slug]: 'outra-loja' });
    expect(await menu.tick(at('11:05', '2027-01-18'))).toBe(0);
    await auth(http().post('/gestao/gerente/menu/enviar')).send({ envio: 0 }).expect(400);
    delete process.env.WHATSAPP_SHARED_CONNECTIONS;
  });
});
