import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';
process.env.SALES_FAKE_SIGNATURE = 'true';
delete process.env.ASAAS_PLATFORM_API_KEY;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaService } = require('../src/prisma/prisma.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { CarteiraService } = require('../src/vendas/carteira.service');

const HOUR = 3_600_000;
const day = (n: number) => new Date(Date.now() - 3 * HOUR + n * 24 * HOUR).toISOString().slice(0, 10);

describe('Carteira e repasse de leads (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let carteira: InstanceType<typeof CarteiraService>;
  let admin: string;
  const who: Record<string, { id: string; token: string }> = {};
  let seq = 0;
  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${token}`),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${token}`),
  });
  const phone = () => `6597770${String(++seq).padStart(4, '0')}`;
  const newLead = async (name: string, over: object = {}) =>
    (await as(who[name].token).post('/sales/leads').send({ restaurantName: `Lead ${seq}`, contactName: 'Zé', phone: phone(), ...over })).body;
  const follow = (name: string, id: string, body: object) => as(who[name].token).post(`/sales/leads/${id}/follow-ups`).send(body);
  const inContact = async (name: string) => {
    const lead = await newLead(name);
    expect((await follow(name, lead.id, { situation: 'NO_ANSWER' })).status).toBe(201);
    return lead.id as string;
  };
  const setRules = (body: object) => as(admin).put('/admin/sales/lead-rules').send({ contactHours: 48, waitMaxDays: 7, minDecided: 2, maxOpen: 0, ...body });
  const later = (hours: number) => new Date(Date.now() + hours * HOUR);
  const owner = async (id: string) => (await prisma.lead.findUniqueOrThrow({ where: { id } })).sellerId;
  /** Histórico de decididos para a conversão. */
  const decided = (name: string, won: number, lost: number) =>
    prisma.lead.createMany({
      data: [...Array(won).fill('WON'), ...Array(lost).fill('LOST')].map((status) => ({ sellerId: who[name].id, restaurantName: 'Antigo', contactName: 'X', phone: phone(), status })),
    });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    carteira = app.get(CarteiraService);
    admin = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    // Só os vendedores deste teste concorrem.
    await prisma.user.updateMany({ where: { staffRole: 'SELLER' }, data: { active: false } });
    for (const name of ['ana', 'beto', 'caio']) {
      const email = `${name}@carteira.test`;
      const r = await as(admin).post('/admin/staff').send({ name, email, password: 'vende-muito-1', staffRole: 'SELLER' });
      expect(r.status).toBe(201);
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      who[name] = { id: user.id, token: (await http().post('/auth/login').send({ email, password: 'vende-muito-1' })).body.accessToken };
    }
    await decided('beto', 4, 1);
    await decided('caio', 1, 0); // 100%, mas com um lead só
  });

  afterAll(async () => {
    await prisma.salesSettings.deleteMany();
    await app.close();
  });

  it('acompanhamento: situação, prazo pedido pelo decisor e histórico', async () => {
    const lead = await newLead('ana');
    expect((await follow('ana', lead.id, { situation: 'ASKED_TIME' })).status).toBe(400);
    expect((await follow('beto', lead.id, { situation: 'TALKING' })).status).toBe(404);
    const r = await follow('ana', lead.id, { situation: 'ASKED_TIME', until: day(3), note: 'Vai falar com o contador' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ status: 'CONTACT', contactSituation: 'ASKED_TIME', deadline: null });
    const again = await follow('ana', lead.id, { situation: 'NO_ANSWER' });
    expect(again.body).toMatchObject({ contactSituation: 'NO_ANSWER', contactUntil: null, contactSince: r.body.contactSince });
    expect(again.body.history.map((h: { situation: string; by: string }) => [h.situation, h.by])).toEqual([['NO_ANSWER', 'ana'], ['ASKED_TIME', 'ana']]);
  });

  it('carteira: outro vendedor não cadastra o mesmo WhatsApp nem registra visita; perdido fica livre', async () => {
    const lead = await newLead('ana', { phone: '(65) 99123-0001' });
    const dup = { restaurantName: 'Mesmo', contactName: 'Zé', phone: '+55 65 9123-0001' };
    const denied = await as(who.beto.token).post('/sales/leads').send(dup);
    expect(denied.status).toBe(409);
    expect(denied.body.message).toMatch(/outro vendedor/);
    const visit = { ...dup, visitedAt: new Date().toISOString(), result: 'FIRST_CONTACT' };
    expect((await as(who.beto.token).post('/sales/visits').send(visit)).status).toBe(409);
    const direct = { moduleCodes: ['cardapio'], discountMonthlyCents: 0, discountSetupCents: 0, lead: dup };
    expect((await as(who.beto.token).post('/sales/proposals').send(direct)).status).toBe(409);
    await as(who.ana.token).put(`/sales/leads/${lead.id}`).send({ restaurantName: 'Mesmo', contactName: 'Zé', phone: '65991230001', status: 'LOST' });
    expect((await as(who.beto.token).post('/sales/leads').send(dup)).status).toBe(201);
    // Agora é do Beto: a Ana não reabre.
    expect((await follow('ana', lead.id, { situation: 'TALKING' })).status).toBe(409);
  });

  it('dois vendedores cadastrando o mesmo número ao mesmo tempo: só um fica', async () => {
    const dup = { restaurantName: 'Corrida', contactName: 'Zé', phone: '65991230002' };
    const r = await Promise.all(['ana', 'beto', 'caio'].map((n) => as(who[n].token).post('/sales/leads').send(dup)));
    expect(r.map((x) => x.status).sort()).toEqual([201, 409, 409]);
  });

  it('só o admin transfere; a proposta aberta vai junto e o antigo perde o acesso', async () => {
    const lead = await newLead('ana');
    const p = (await as(who.ana.token).post(`/sales/leads/${lead.id}/proposals`).send({ moduleCodes: ['cardapio'], discountMonthlyCents: 0, discountSetupCents: 0 })).body;
    const url = `/admin/sales/leads/${lead.id}/transfer`;
    expect((await as(who.ana.token).post(url).send({ sellerId: who.beto.id })).status).toBe(403);
    expect((await as(admin).post(url).send({ sellerId: who.ana.id })).status).toBe(400);
    expect((await as(admin).post(url).send({ sellerId: who.beto.id, note: 'Férias' })).status).toBe(200);
    expect((await as(who.ana.token).get(`/sales/leads/${lead.id}`)).status).toBe(404);
    expect((await as(who.ana.token).get(`/sales/proposals/${p.id}`)).status).toBe(404);
    expect((await as(who.beto.token).get(`/sales/proposals/${p.id}`)).status).toBe(200);
    const seen = (await as(who.beto.token).get(`/sales/leads/${lead.id}`)).body;
    expect(seen.history[0]).toMatchObject({ kind: 'TRANSFER', from: 'ana', to: 'beto', note: 'Férias' });
  });

  it('desligado não repassa; ao ligar, lead parado há meses ganha o prazo inteiro', async () => {
    const id = await inContact('ana');
    await prisma.lead.update({ where: { id }, data: { contactSince: new Date('2026-01-10') } });
    expect(await carteira.releaseExpired(later(1000))).toEqual({ moved: 0, waiting: 0 });
    expect((await as(admin).post('/admin/sales/lead-rules/preview').send({ contactHours: 48, waitMaxDays: 7, minDecided: 2, maxOpen: 0 })).body).toEqual({ expired: 0 });
    expect((await setRules({})).status).toBe(200);
    expect((await carteira.releaseExpired()).moved).toBe(0);
    // Encurtar o prazo depois não recomeça a contagem: a prévia avisa.
    await prisma.salesSettings.update({ where: { id: 'default' }, data: { leadRuleSince: later(-30) } });
    expect((await as(admin).post('/admin/sales/lead-rules/preview').send({ contactHours: 24, waitMaxDays: 7, minDecided: 2, maxOpen: 0 })).body).toEqual({ expired: 1 });
    await prisma.lead.update({ where: { id }, data: { status: 'LOST' } });
  });

  it('vencido vai para o de maior conversão com histórico, depois para o próximo, e não volta para quem deixou vencer', async () => {
    await prisma.lead.updateMany({ where: { status: 'CONTACT' }, data: { status: 'LOST' } });
    await setRules({});
    const id = await inContact('ana');
    expect((await carteira.releaseExpired(later(47))).moved).toBe(0);
    expect((await carteira.releaseExpired(later(49))).moved).toBe(1);
    expect(await owner(id)).toBe(who.beto.id);
    // O Beto ganha o prazo inteiro.
    expect((await carteira.releaseExpired(later(49 + 47))).moved).toBe(0);
    expect((await carteira.releaseExpired(later(49 + 49))).moved).toBe(1);
    expect(await owner(id)).toBe(who.caio.id);
    // Todos já tiveram a vez: fica com o Caio e aparece para o admin.
    expect(await carteira.releaseExpired(later(200))).toEqual({ moved: 0, waiting: 1 });
    expect(await owner(id)).toBe(who.caio.id);
    const panel = (await as(admin).get('/admin/sales/lead-rules')).body;
    expect(panel.transfers.filter((t: { leadId: string }) => t.leadId === id)).toHaveLength(2);
  });

  it('tempo pedido segura até o limite; limite de leads por vendedor desvia para o próximo; proposta e lead do admin não vencem', async () => {
    await prisma.lead.updateMany({ where: { status: 'CONTACT' }, data: { status: 'LOST' } });
    await setRules({ waitMaxDays: 5, maxOpen: 1 });
    const waiting = await inContact('ana');
    await follow('ana', waiting, { situation: 'ASKED_TIME', until: day(30) });
    const a = await inContact('ana');
    const b = await inContact('ana');
    const proposal = await inContact('ana');
    await as(who.ana.token).post(`/sales/leads/${proposal}/proposals`).send({ moduleCodes: ['cardapio'], discountMonthlyCents: 0, discountSetupCents: 0 });
    const mine = (await as(admin).post('/sales/leads').send({ restaurantName: 'Do admin', contactName: 'Zé', phone: phone() })).body.id;
    expect((await as(admin).post(`/sales/leads/${mine}/follow-ups`).send({ situation: 'TALKING' })).body.deadline).toBeNull();
    expect((await carteira.releaseExpired(later(49))).moved).toBe(2);
    expect(new Set([await owner(a), await owner(b)])).toEqual(new Set([who.beto.id, who.caio.id]));
    expect(await owner(waiting)).toBe(who.ana.id);
    expect(await owner(proposal)).toBe(who.ana.id);
    await setRules({ waitMaxDays: 5, maxOpen: 0 });
    await prisma.lead.updateMany({ where: { id: { in: [a, b] } }, data: { status: 'LOST' } });
    expect((await carteira.releaseExpired(later(48 + 5 * 24 + 1))).moved).toBe(1);
    expect(await owner(waiting)).toBe(who.beto.id);
  });
});
