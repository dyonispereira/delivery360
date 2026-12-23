import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHash, randomBytes } from 'node:crypto';
import request from 'supertest';
import { totpAt, totpStep } from '../src/auth/totp';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';
process.env.PUBLIC_WEB_URL = 'https://app.teste';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaService } = require('../src/prisma/prisma.service');

const PASSWORD = 'senha-forte-1';

/** Login com 2 fatores e pelo Google, com as tentativas de burlar. */
describe('Login: 2 fatores e Google (e2e)', () => {
  let app: INestApplication;
  let adminToken: string;
  let tenantId: string;
  const http = () => request(app.getHttpServer());
  const post = (url: string, body: object = {}, token?: string) => {
    const r = http().post(url).send(body);
    return token ? r.set('Authorization', `Bearer ${token}`) : r;
  };
  const get = (url: string, token: string) => http().get(url).set('Authorization', `Bearer ${token}`);
  const login = async (email: string, extra: object = {}) => (await post('/auth/login', { email, password: PASSWORD, ...extra }).expect(200)).body;
  const db = () => app.get(PrismaService);
  /** O mesmo código não vale duas vezes: o teste "volta" o último intervalo usado em vez de esperar 30 s. */
  const freshCode = async (email: string, secret: string) => {
    await db().user.update({ where: { email }, data: { twoFactorLastStep: null } });
    return totpAt(secret, totpStep());
  };
  const person = async (email: string) => {
    const res = await post(`/admin/tenants/${tenantId}/users`, { name: 'Pessoa Teste', email, password: PASSWORD, role: 'OWNER' }, adminToken).expect(201);
    return res.body as { id: string };
  };
  const turnOn = async (email: string) => {
    const { accessToken } = await login(email);
    const { secret } = (await post('/auth/two-factor/setup', { password: PASSWORD }, accessToken).expect(200)).body;
    const { recoveryCodes } = (await post('/auth/two-factor/enable', { code: totpAt(secret, totpStep()) }, accessToken).expect(200)).body;
    return { accessToken, secret, recoveryCodes } as { accessToken: string; secret: string; recoveryCodes: string[] };
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    adminToken = (await post('/auth/login', { email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    tenantId = (await post('/admin/tenants', { name: 'Cantina do Cofre' }, adminToken)).body.id;
  });
  afterAll(async () => {
    await app.close();
  });

  describe('2 fatores', () => {
    const email = 'dono@cofre.test';
    let on: Awaited<ReturnType<typeof turnOn>>;

    beforeAll(async () => {
      await person(email);
    });

    it('ligar pede a senha e um código certo; antes disso o login segue normal', async () => {
      const { accessToken } = await login(email);
      await post('/auth/two-factor/setup', { password: PASSWORD }).expect(401);
      await post('/auth/two-factor/setup', { password: 'outra' }, accessToken).expect(400);
      await post('/auth/two-factor/enable', { code: '123456' }, accessToken).expect(400);
      await post('/auth/two-factor/setup', { password: PASSWORD }, accessToken).expect(200);
      expect((await login(email)).accessToken).toBeTruthy();
      on = await turnOn(email);
      expect(on.recoveryCodes).toHaveLength(10);
      await post('/auth/two-factor/setup', { password: PASSWORD }, accessToken).expect(400);
    });

    it('nada do segredo sai pela API nem fica aberto no banco', async () => {
      const user = await db().user.findUnique({ where: { email }, include: { recoveryCodes: true } });
      expect(user.twoFactorSecret).not.toContain(on.secret);
      expect(JSON.stringify(user.recoveryCodes)).not.toContain(on.recoveryCodes[0].replace('-', ''));
      expect((await get('/auth/security', on.accessToken).expect(200)).body).toMatchObject({ twoFactor: { enabled: true, recoveryLeft: 10 } });
    });

    it('com a senha certa só vem a chave da segunda etapa, e ela não abre nada', async () => {
      const res = await login(email);
      expect(Object.keys(res)).toEqual(['twoFactor']);
      await get('/auth/me', res.twoFactor.ticket).expect(401);
      await post('/auth/two-factor/verify', { ticket: on.accessToken, code: await freshCode(email, on.secret) }).expect(401);
      await post('/auth/login', { email, password: 'errada' }).expect(401);
    });

    it('código certo entra uma vez só; o app do dono também passa por aqui', async () => {
      const code = await freshCode(email, on.secret);
      const { twoFactor } = await login(email, { app: true });
      const res = (await post('/auth/two-factor/verify', { ticket: twoFactor.ticket, code }).expect(200)).body;
      expect(res.deviceToken).toBeUndefined();
      await get('/auth/me', res.accessToken).expect(200);
      const p = JSON.parse(Buffer.from(res.accessToken.split('.')[1], 'base64url').toString());
      expect((p.exp - p.iat) / 86_400).toBe(30);
      await post('/auth/two-factor/verify', { ticket: twoFactor.ticket, code }).expect(400);
    });

    it('código de reserva vale uma vez, mesmo com dois pedidos ao mesmo tempo', async () => {
      const { ticket } = (await login(email)).twoFactor;
      const code = on.recoveryCodes[0].toLowerCase();
      const both = await Promise.all([1, 2].map(() => post('/auth/two-factor/verify', { ticket, code })));
      expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    });

    it('aparelho de confiança pula o código; trocar a senha ou esquecer os aparelhos volta a pedir', async () => {
      const { ticket } = (await login(email)).twoFactor;
      const { deviceToken } = (await post('/auth/two-factor/verify', { ticket, code: on.recoveryCodes[1], trustDevice: true }).expect(200)).body;
      expect((await login(email, { deviceToken })).accessToken).toBeTruthy();
      expect((await login(email, { deviceToken: 'inventado' })).twoFactor).toBeTruthy();
      // A chave de um aparelho não serve para outra pessoa.
      await person('outra@cofre.test');
      const other = await turnOn('outra@cofre.test');
      expect(other.secret).toBeTruthy();
      expect((await login('outra@cofre.test', { deviceToken })).twoFactor).toBeTruthy();

      const user = await db().user.findUnique({ where: { email } });
      await db().trustedDevice.updateMany({ where: { userId: user.id }, data: { passwordStamp: 'senha-antiga' } });
      expect((await login(email, { deviceToken })).twoFactor).toBeTruthy();
      await post('/auth/two-factor/forget-devices', {}, on.accessToken).expect(200);
      expect(await db().trustedDevice.count({ where: { userId: user.id } })).toBe(0);
    });

    it('cinco códigos errados travam por 15 minutos, até com o código certo e em pedidos juntos', async () => {
      const { ticket } = (await login(email)).twoFactor;
      await db().user.update({ where: { email }, data: { twoFactorFails: 0 } });
      const tries = await Promise.all(Array.from({ length: 12 }, () => post('/auth/two-factor/verify', { ticket, code: '000000' })));
      expect(tries.filter((r) => r.status === 400)).toHaveLength(5);
      expect(tries.filter((r) => r.status === 429)).toHaveLength(7);
      await post('/auth/two-factor/verify', { ticket, code: await freshCode(email, on.secret) }).expect(429);
      await db().user.update({ where: { email }, data: { twoFactorLockedUntil: new Date(Date.now() - 1000) } });
      await post('/auth/two-factor/verify', { ticket, code: await freshCode(email, on.secret) }).expect(200);
    });

    it('novos códigos de reserva cancelam os antigos; desligar pede senha e código', async () => {
      const renewed = (await post('/auth/two-factor/recovery-codes', { password: PASSWORD, code: await freshCode(email, on.secret) }, on.accessToken).expect(200)).body.recoveryCodes;
      const { ticket } = (await login(email)).twoFactor;
      await post('/auth/two-factor/verify', { ticket, code: on.recoveryCodes[5] }).expect(400);
      await post('/auth/two-factor/verify', { ticket, code: renewed[0] }).expect(200);
      await post('/auth/two-factor/disable', { password: 'errada', code: renewed[1] }, on.accessToken).expect(400);
      await post('/auth/two-factor/disable', { password: PASSWORD, code: '000000' }, on.accessToken).expect(400);
      const off = (await post('/auth/two-factor/disable', { password: PASSWORD, code: renewed[1] }, on.accessToken).expect(200)).body;
      expect(off.twoFactor).toMatchObject({ enabled: false, recoveryLeft: 0 });
      expect((await login(email)).accessToken).toBeTruthy();
    });

    it('perdeu tudo: só o super admin desliga, e nunca para si mesmo', async () => {
      const mail = 'outra@cofre.test';
      const token = (await login(email)).accessToken;
      await post('/admin/two-factor/reset', { email: mail }, token).expect(403);
      await post('/admin/two-factor/reset', { email: 'admin@delivery360.local' }, adminToken).expect(400);
      await post('/admin/two-factor/reset', { email: mail }, adminToken).expect(201);
      expect((await login(mail)).accessToken).toBeTruthy();
      expect(await db().auditLog.count({ where: { action: 'two_factor.reset' } })).toBe(1);
    });
  });

  describe('Google', () => {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const realFetch = global.fetch;
    let claims: Record<string, unknown>;
    const google = (sub: string, email: string, more: object = {}) => {
      claims = { iss: 'https://accounts.google.com', aud: 'cliente-google', sub, email, email_verified: true, nonce: challenge, exp: Math.floor(Date.now() / 1000) + 600, ...more };
    };
    const start = async (token?: string) => {
      const { url } = (await post(token ? '/auth/google/link/start' : '/auth/google/start', { challenge }, token).expect(200)).body;
      return new URL(url).searchParams;
    };
    const finish = async (more: object = {}) => post('/auth/google/finish', { code: 'codigo', state: (await start()).get('state'), verifier, ...more });

    beforeAll(() => {
      global.fetch = (async (url: string, init: RequestInit) => {
        expect(url).toBe('https://oauth2.googleapis.com/token');
        expect(new URLSearchParams(String(init.body)).get('code_verifier')).toBe(verifier);
        return { ok: true, json: async () => ({ id_token: `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y` }) };
      }) as unknown as typeof fetch;
    });
    afterAll(() => {
      global.fetch = realFetch;
      delete process.env.GOOGLE_CLIENT_ID;
      delete process.env.GOOGLE_CLIENT_SECRET;
    });

    it('sem as chaves configuradas o botão some e a rota recusa', async () => {
      expect((await http().get('/auth/options').expect(200)).body).toEqual({ google: false });
      await post('/auth/google/start', { challenge }).expect(400);
      process.env.GOOGLE_CLIENT_ID = 'cliente-google';
      process.env.GOOGLE_CLIENT_SECRET = 'segredo-google';
      expect((await http().get('/auth/options')).body).toEqual({ google: true });
    });

    it('Gmail igual ao da conta entra e fica ligado; o segredo não vai para o navegador', async () => {
      await person('ana.cofre@gmail.com');
      const p = await start();
      expect(p.get('redirect_uri')).toBe('https://app.teste/login/google');
      expect(p.toString()).not.toContain('segredo-google');
      google('g-ana', 'Ana.Cofre@gmail.com');
      const res = (await (await finish()).body);
      expect(res.user.email).toBe('ana.cofre@gmail.com');
      await get('/auth/me', res.accessToken).expect(200);
      // Depois de ligado vale o número da conta do Google, mesmo que o e-mail de lá mude.
      google('g-ana', 'ana.nova@gmail.com');
      expect((await finish()).body.user.email).toBe('ana.cofre@gmail.com');
      // Outra conta do Google com o mesmo e-mail não toma o lugar.
      google('g-impostor', 'ana.cofre@gmail.com');
      expect((await finish()).status).toBe(401);
    });

    it('desconhecido, e-mail não garantido pelo Google e dados que não batem ficam de fora', async () => {
      google('g-x', 'ninguem@gmail.com');
      expect((await finish()).status).toBe(401);
      google('g-y', 'dono@cofre.test');
      expect((await finish()).status).toBe(401);
      for (const bad of [{ aud: 'outro-app' }, { iss: 'https://falso' }, { exp: 1 }, { nonce: 'outro' }]) {
        google('g-ana', 'ana.cofre@gmail.com', bad);
        expect((await finish()).status).toBe(400);
      }
    });

    it('só termina no navegador que começou', async () => {
      google('g-ana', 'ana.cofre@gmail.com');
      expect((await finish({ verifier: randomBytes(32).toString('base64url') })).status).toBe(400);
      expect((await finish({ state: adminToken })).status).toBe(400);
      await get('/auth/me', (await start()).get('state')!).expect(401);
    });

    it('ligar pela tela de segurança: só para a própria pessoa, e o Google não pula os 2 fatores', async () => {
      const token = (await login('dono@cofre.test')).accessToken;
      google('g-dono', 'dono@cofre.test');
      const state = (await start(token)).get('state');
      await post('/auth/google/link', { code: 'c', state: (await start()).get('state'), verifier }, token).expect(400);
      await post('/auth/google/link', { code: 'c', state, verifier }, adminToken).expect(400);
      await post('/auth/google/finish', { code: 'c', state, verifier }).expect(400);
      expect((await post('/auth/google/link', { code: 'c', state, verifier }, token).expect(200)).body.google.linked).toBe(true);
      const other = (await login('outra@cofre.test')).accessToken;
      await post('/auth/google/link', { code: 'c', state: (await start(other)).get('state'), verifier }, other).expect(400);

      const { secret } = await turnOn('dono@cofre.test');
      const res = (await finish()).body;
      expect(Object.keys(res)).toEqual(['twoFactor']);
      await post('/auth/two-factor/verify', { ticket: res.twoFactor.ticket, code: await freshCode('dono@cofre.test', secret) }).expect(200);

      await post('/auth/google/unlink', {}, token).expect(200);
      expect((await finish()).status).toBe(401);
    });

    it('trocar o e-mail da conta desliga o Google; conta desativada não entra', async () => {
      const ana = await db().user.findUnique({ where: { email: 'ana.cofre@gmail.com' } });
      google('g-ana', 'ana.cofre@gmail.com');
      await db().user.update({ where: { id: ana.id }, data: { active: false } });
      expect((await finish()).status).toBe(401);
      await db().user.update({ where: { id: ana.id }, data: { active: true } });
      await http().patch(`/admin/tenants/${tenantId}/users/${ana.id}`).set('Authorization', `Bearer ${adminToken}`).send({ name: 'Bia', email: 'bia@cofre.test', role: 'OWNER' }).expect(200);
      expect((await finish()).status).toBe(401);
    });
  });
});
