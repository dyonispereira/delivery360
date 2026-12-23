import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { FetchLike } from '../src/payments/asaas.client';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';
process.env.PAYMENTS_FAKE_ENABLED = 'true';
process.env.PUBLIC_API_URL = 'https://loja.exemplo/api';
process.env.PUBLIC_WEB_URL = 'https://loja.exemplo';
process.env.MERCADOPAGO_CLIENT_ID = '123';
process.env.MERCADOPAGO_CLIENT_SECRET = 'segredo-app';
process.env.MERCADOPAGO_PUBLIC_KEY = 'APP_USR-publica';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaService } = require('../src/prisma/prisma.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PaymentAccountsService } = require('../src/payments/payment-accounts.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { OrdersService } = require('../src/cardapio/orders.service');

interface Mp { id: number; status: string; status_detail?: string; external_reference?: string; application_fee?: number; transaction_amount: number; fee_details?: unknown[]; point_of_interaction?: unknown }

/** Loja recebendo pelo Mercado Pago: conexão pelo link, Pix, cartão, aviso, estorno e comissão. */
describe('Mercado Pago (e2e)', () => {
  let app: INestApplication;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let prisma: any;
  let tenantId: string;
  let slug: string;
  let productId: string;
  let ownerToken: string;
  let staffToken: string;
  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
  });

  const payments = new Map<string, Mp>();
  const oauth: Record<string, string>[] = [];
  let ownerId = 999;
  /** Conta do Mercado Pago que autoriza o link. */
  let sellerId = 555;
  let noPixKey = false;
  const approve = (p: Mp, withFee: boolean) => {
    p.status = 'approved';
    p.fee_details = [{ type: 'mercadopago_fee', amount: 0.5, fee_payer: 'collector' }, ...(withFee && p.application_fee ? [{ type: 'application_fee', amount: p.application_fee, fee_payer: 'collector' }] : [])];
  };
  const mp: FetchLike = async (url, init) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : {};
    const reply = (status: number, json: unknown) => ({ ok: status < 300, status, text: async () => JSON.stringify(json) });
    if (u.pathname === '/oauth/token') {
      if (body.grant_type === 'client_credentials') return reply(200, { access_token: 'APP_USR-dona', user_id: ownerId });
      oauth.push(body);
      return reply(200, { access_token: `APP_USR-loja-${oauth.length}`, refresh_token: `TG-${oauth.length}`, expires_in: 15_552_000, user_id: sellerId, public_key: 'APP_USR-loja-publica' });
    }
    if (u.pathname === '/users/me') return reply(200, { id: sellerId, nickname: 'CANTINA DO MP' });
    if (u.pathname === '/v1/payments/search') return reply(200, { results: [...payments.values()].filter((p) => p.external_reference === u.searchParams.get('external_reference')) });
    if (u.pathname === '/v1/payments' && init.method === 'POST') {
      if (noPixKey && body.payment_method_id === 'pix') return reply(400, { message: 'Error in Financial Identity Use Case', cause: [{ code: 13253 }] });
      const p: Mp = { ...body, id: 1000 + payments.size, status: 'pending' };
      if (body.payment_method_id === 'pix') p.point_of_interaction = { transaction_data: { qr_code: `pix-${p.id}`, qr_code_base64: 'iVBOR' } };
      else if (body.token === 'token_do_cartao_recusado') Object.assign(p, { status: 'rejected', status_detail: 'cc_rejected_insufficient_amount' });
      else if (body.token === 'token_do_cartao_em_analise') p.status = 'in_process';
      else approve(p, true);
      payments.set(String(p.id), p);
      return reply(201, p);
    }
    const p = payments.get(u.pathname.split('/').pop()!);
    if (p && init.method === 'PUT') p.status = body.status;
    return p ? reply(200, p) : reply(404, { message: 'not found' });
  };
  const last = () => [...payments.values()].at(-1)!;
  const notify = (id: number) => http().post(`/public/webhooks/mercadopago/${tenantId}?data.id=${id}&type=payment`).send({ type: 'payment', data: { id: String(id) } });
  const order = (paymentMethod: string) =>
    http().post(`/public/stores/${slug}/orders`).send({
      type: 'PICKUP', customer: { name: 'Clara Dias', phone: '65966665555', document: '52998224725' }, items: [{ productId, quantity: 1 }], paymentMethod,
    });
  const saved = (code: string) => prisma.order.findFirst({ where: { trackingCode: code }, include: { payments: true } });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    app.get(PaymentAccountsService).fetchImpl = mp;
    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Cantina do MP' })).body.id;
    await admin(http().put(`/admin/tenants/${tenantId}/modules/cardapio`)).send({ active: true });
    await admin(http().put(`/admin/tenants/${tenantId}/modules/pdv`)).send({ active: true });
    await admin(http().put(`/admin/commission/tenants/${tenantId}`)).send({ bps: 300, fixedCents: 0 });
    for (const [email, role] of [['dono@mp.test', 'OWNER'], ['atende@mp.test', 'STAFF']]) {
      await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Pessoa', email, password: 'senha-forte-1', role });
    }
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@mp.test', password: 'senha-forte-1' })).body.accessToken;
    staffToken = (await http().post('/auth/login').send({ email: 'atende@mp.test', password: 'senha-forte-1' })).body.accessToken;
    slug = (await as(ownerToken).get('/cardapio/store')).body.slug;
    const cat = (await as(ownerToken).post('/cardapio/categories').send({ name: 'Massas' })).body.id;
    productId = (await as(ownerToken).post('/cardapio/products').send({ categoryId: cat, name: 'Lasanha', priceCents: 4000 })).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('dono gera o link, autoriza e a conta fica conectada; o link não serve de novo', async () => {
    const before = (await as(ownerToken).get('/cardapio/payments/account')).body;
    expect(before).toMatchObject({ connected: false, mercadoPagoAvailable: true, preferredProvider: null });
    expect((await as(staffToken).post('/cardapio/payments/account/mercadopago/link')).status).toBe(403);

    const link = new URL((await as(ownerToken).post('/cardapio/payments/account/mercadopago/link')).body.url);
    expect(link.origin).toBe('https://auth.mercadopago.com.br');
    expect(link.searchParams.get('redirect_uri')).toBe('https://loja.exemplo/api/public/mercadopago/retorno');
    const state = link.searchParams.get('state')!;

    const bad = await http().get('/public/mercadopago/retorno').query({ state: `${state}x`, code: 'c' });
    expect(bad.headers.location).toContain('/mercado-pago?erro=');
    const cancelled = await http().get('/public/mercadopago/retorno').query({ state });
    expect(cancelled.headers.location).toContain('/mercado-pago?erro=');
    expect(oauth).toHaveLength(0);

    // Conta da própria Restora360 e conta sem chave Pix não conectam, e o mesmo link continua valendo.
    ownerId = 555;
    const own = await http().get('/public/mercadopago/retorno').query({ state, code: 'c1' });
    expect(decodeURIComponent(own.headers.location)).toContain('conta+da+Restora360');
    ownerId = 999;
    noPixKey = true;
    const noKey = await http().get('/public/mercadopago/retorno').query({ state, code: 'c2' });
    expect(decodeURIComponent(noKey.headers.location)).toContain('cadastre+uma+chave+Pix');
    noPixKey = false;
    expect((await as(ownerToken).get('/cardapio/payments/account')).body.connected).toBe(false);

    const back = await http().get('/public/mercadopago/retorno').query({ state, code: 'TG-codigo' });
    expect(back.status).toBe(302);
    expect(back.headers.location).toBe('https://loja.exemplo/mercado-pago?ok=1&loja=Cantina+do+MP');
    const status = await as(ownerToken).get('/cardapio/payments/account');
    expect(status.body).toMatchObject({ connected: true, provider: 'mercadopago', accountName: 'CANTINA DO MP', sandbox: false, webhookActive: true });
    expect(JSON.stringify(status.body)).not.toContain('APP_USR');
    // O Pix de teste da conexão foi cancelado.
    expect(last()).toMatchObject({ transaction_amount: 1, status: 'cancelled' });
    const account = await prisma.paymentAccount.findUnique({ where: { tenantId } });
    expect(account.apiKeyEncrypted).not.toContain('APP_USR');
    expect(account.refreshTokenEncrypted).not.toContain('TG-');

    const again = await http().get('/public/mercadopago/retorno').query({ state, code: 'TG-outro' });
    expect(again.headers.location).toContain('erro=');
    expect(oauth).toHaveLength(3);
    await as(ownerToken).put('/cardapio/store').send({ isOpen: true, minOrderCents: 0, paymentMethods: ['PIX', 'CREDIT_CARD'], estimatedMinutes: 40 }).expect(200);
  });

  it('Pix: QR na página, aviso confirma pela consulta, repetido não duplica e a comissão fica no pedido', async () => {
    const r = await order('PIX');
    expect(r.status).toBe(201);
    expect(r.body.payment.pixCopyPaste).toBe(`pix-${last().id}`);
    expect(last().application_fee).toBe(1.2);
    // Aviso antes de pagar (ou falso): nada muda.
    expect((await notify(last().id)).status).toBe(200);
    expect((await saved(r.body.trackingCode)).status).toBe('AWAITING_PAYMENT');
    expect((await notify(999999)).status).toBe(200);

    approve(last(), true);
    await notify(last().id);
    await notify(last().id);
    const o = await saved(r.body.trackingCode);
    expect(o).toMatchObject({ status: 'PAID', platformFeeCents: 120 });
    expect(o.payments[0]).toMatchObject({ provider: 'mercadopago', status: 'PAID', feeCents: 50 });
    expect(await prisma.domainEvent.count({ where: { tenantId, type: 'pedido.recebido' } })).toBe(1);

    // Estorno feito no Mercado Pago: vira devolução.
    last().status = 'refunded';
    await notify(last().id);
    expect((await saved(r.body.trackingCode)).payments[0].status).toBe('REFUNDED');
  });

  it('Pix em que a comissão não saiu: fica zero e vai para a fatura mensal', async () => {
    const r = await order('PIX');
    approve(last(), false);
    await notify(last().id);
    expect(await saved(r.body.trackingCode)).toMatchObject({ status: 'PAID', platformFeeCents: 0 });
  });

  it('cartão: só o token chega à API; recusado pode tentar outro', async () => {
    const r = await order('CREDIT_CARD');
    expect(r.body.payment).toMatchObject({ cardForm: true, cardPublicKey: 'APP_USR-publica' });
    const code = r.body.trackingCode;
    const pay = (cardToken?: string) =>
      http().post(`/public/orders/${code}/pay-card`).send({ holderName: 'Clara Dias', email: 'clara@exemplo.com', postalCode: '78000000', addressNumber: '10', ...(cardToken ? { cardToken, paymentMethodId: 'master' } : {}) });
    expect((await pay()).status).toBe(400);
    const refused = await pay('token_do_cartao_recusado');
    expect(refused.status).toBe(400);
    expect(refused.body.message).toContain('sem limite');
    expect((await pay('token_do_cartao_bom')).status).toBe(200);
    const o = await saved(code);
    expect(o).toMatchObject({ status: 'PAID', platformFeeCents: 120 });
    expect(o.payments[0].externalId).toMatch(/^mpcard_/);
    // O aviso do mesmo pagamento chega depois: nada em dobro.
    await notify(last().id);
    expect(await prisma.domainEvent.count({ where: { tenantId, type: 'pedido.recebido' } })).toBe(3);
  });

  it('Pix sem chave: texto simples para o cliente e aviso no painel, que some no próximo Pix', async () => {
    noPixKey = true;
    const r = await order('PIX');
    noPixKey = false;
    expect(r.status).toBe(400);
    expect(r.body.message).toContain('Escolha outra forma de pagamento');
    expect(r.body.message).not.toContain('Financial');
    expect((await as(ownerToken).get('/cardapio/payments/account')).body.pixBlockedAt).toEqual(expect.any(String));
    // O aviso gravado na conta não mata um link gerado antes dele.
    expect((await order('PIX')).status).toBe(201);
    expect((await as(ownerToken).get('/cardapio/payments/account')).body.pixBlockedAt).toBeNull();
  });

  it('com a chave dos avisos, assinatura errada é recusada', async () => {
    process.env.MERCADOPAGO_WEBHOOK_SECRET = 'chave';
    try {
      expect((await notify(last().id)).status).toBe(401);
    } finally {
      delete process.env.MERCADOPAGO_WEBHOOK_SECRET;
    }
  });

  it('renova o acesso perto de vencer', async () => {
    const accounts = app.get(PaymentAccountsService);
    expect(await accounts.renewMercadoPago()).toBe(0);
    expect(await accounts.renewMercadoPago(new Date(Date.now() + 130 * 86_400_000))).toBe(1);
    expect(oauth.at(-1)).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'TG-3' });
  });

  const card = { holderName: 'Clara Dias', email: 'clara@exemplo.com', postalCode: '78000000', addressNumber: '10', cardToken: 'token_do_cartao_bom', paymentMethodId: 'master' };

  it('cartão sendo cobrado no fim do prazo: a rotina não cancela o pedido no meio', async () => {
    const code = (await order('CREDIT_CARD')).body.trackingCode;
    const svc = app.get(PaymentAccountsService);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((ok) => (release = ok));
    let started: () => void = () => undefined;
    const began = new Promise<void>((ok) => (started = ok));
    svc.fetchImpl = async (u: string, init: { method: string }) => {
      if (init.method === 'POST' && u.endsWith('/v1/payments')) {
        started();
        await gate;
      }
      return mp(u, init as never);
    };
    try {
      const { payments: [p] } = await saved(code);
      const deadline = new Date(Date.now() + 5_000);
      await prisma.payment.update({ where: { id: p.id }, data: { expiresAt: deadline } });
      const paying = http().post(`/public/orders/${code}/pay-card`).send(card).then((r) => r);
      await began;
      await app.get(OrdersService).expireStale(new Date(deadline.getTime() + 60_000));
      expect((await saved(code)).status).toBe('AWAITING_PAYMENT');
      release();
      expect((await paying).status).toBeLessThan(300);
      const o = await saved(code);
      expect([o.status, o.payments[0].status]).toEqual(['PAID', 'PAID']);
    } finally {
      release();
      svc.fetchImpl = mp;
    }
  });

  it('não desconecta com Pix em aberto; depois de pago, libera', async () => {
    await prisma.payment.updateMany({ where: { tenantId, status: 'PENDING' }, data: { expiresAt: new Date(Date.now() - 3_600_000) } });
    const code = (await order('PIX')).body.trackingCode;
    const off = () => http().delete('/cardapio/payments/account').set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId);
    const no = await off();
    expect([no.status, no.body.message]).toEqual([409, expect.stringMatching(/em aberto/)]);
    approve(last(), true);
    await notify(last().id);
    expect((await saved(code)).status).toBe('PAID');
  });

  it('autorização retirada: o cliente vê mensagem simples, o dono vê o alerta e ele some quando o acesso volta', async () => {
    const svc = app.get(PaymentAccountsService);
    const status = async () => (await as(ownerToken).get('/cardapio/payments/account')).body;
    const version = (await prisma.paymentAccount.findUnique({ where: { tenantId } })).updatedAt;
    svc.fetchImpl = async () => ({ ok: false, status: 401, text: async () => '{"message":"invalid token"}' });
    try {
      const r = await order('PIX');
      expect(r.status).toBe(400);
      expect(r.body.message).toMatch(/fora do ar nesta loja/);
      expect(r.body.message).not.toMatch(/Mercado Pago|conexão/);
      const since = (await status()).accessDeniedAt;
      expect(Math.abs(Date.now() - new Date(since).getTime())).toBeLessThan(60_000);
      expect((await as(ownerToken).get('/dono/resumo')).body.alerts.map((a: { key: string }) => a.key)).toContain('pagamento');
      // Não mexe na data usada pelo link de reconexão.
      expect((await prisma.paymentAccount.findUnique({ where: { tenantId } })).updatedAt).toEqual(version);
    } finally {
      svc.fetchImpl = mp;
    }
    expect((await order('PIX')).status).toBe(201);
    expect((await status()).accessDeniedAt).toBeNull();
  });

  it('a rotina confere o acesso sozinha: avisa antes de um cliente tentar pagar e tira o aviso quando volta', async () => {
    const svc = app.get(PaymentAccountsService);
    const denied = async () => (await prisma.paymentAccount.findUniqueOrThrow({ where: { tenantId } })).accessErrorAt;
    svc.fetchImpl = async () => {
      throw new Error('sem rede');
    };
    await svc.checkAccess();
    expect(await denied()).toBeNull();
    svc.fetchImpl = async () => ({ ok: false, status: 401, text: async () => '{"message":"invalid token"}' });
    await svc.checkAccess();
    expect(await denied()).not.toBeNull();
    svc.fetchImpl = mp;
    await svc.checkAccess();
    expect(await denied()).toBeNull();
  });

  describe('troca de conta: nada pago na conta antiga se perde', () => {
    const off = () => http().delete('/cardapio/payments/account').set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId);
    const authorize = async () => {
      const link = new URL((await as(ownerToken).post('/cardapio/payments/account/mercadopago/link')).body.url);
      return http().get('/public/mercadopago/retorno').query({ state: link.searchParams.get('state')!, code: 'c' });
    };
    const settle = () => prisma.payment.updateMany({ where: { tenantId, status: 'PENDING' }, data: { status: 'EXPIRED' } });
    beforeEach(settle);
    afterEach(() => {
      sellerId = 555;
    });

    it('cartão em análise depois do prazo ainda segura a troca', async () => {
      const code = (await order('CREDIT_CARD')).body.trackingCode;
      await http().post(`/public/orders/${code}/pay-card`).send({ ...card, cardToken: 'token_do_cartao_em_analise' });
      await prisma.payment.updateMany({ where: { tenantId, status: 'PENDING' }, data: { expiresAt: new Date(Date.now() - 30 * 60_000) } });
      expect((await off()).status).toBe(409);
      approve(last(), true);
      await notify(last().id);
      expect((await saved(code)).status).toBe('PAID');
    });

    it('outra conta com Pix em aberto: a página de volta explica (não mostra erro cru); a mesma conta pode', async () => {
      const code = (await order('PIX')).body.trackingCode;
      const pix = last();
      sellerId = 777;
      const no = await authorize();
      expect(no.status).toBe(302);
      expect(decodeURIComponent(no.headers.location)).toContain('em+aberto');
      sellerId = 555;
      expect((await authorize()).headers.location).toContain('ok=1');
      approve(pix, true);
      await notify(pix.id);
      expect((await saved(code)).status).toBe('PAID');
    });

    it('pedido sendo criado no instante em que a conta sai não fica com um Pix que ninguém confere', async () => {
      const svc = app.get(PaymentAccountsService);
      const before = await prisma.order.count({ where: { tenantId } });
      svc.fetchImpl = async (u: string, init: { method: string }) => {
        const r = await mp(u, init as never);
        // O Pix nasceu na conta antiga e, antes de o pedido gravar, o dono desconecta.
        if (init.method === 'POST' && u.endsWith('/v1/payments')) {
          svc.fetchImpl = mp;
          expect((await off()).status).toBe(200);
        }
        return r;
      };
      const r = await order('PIX');
      svc.fetchImpl = mp;
      expect(r.status).toBe(409);
      expect(last().status).toBe('cancelled');
      expect(await prisma.order.count({ where: { tenantId } })).toBe(before);
      expect((await authorize()).headers.location).toContain('ok=1');
      expect((await order('PIX')).status).toBe(201);
    });

    it('Pix do caixa criado no instante em que a conta sai é cancelado', async () => {
      await as(ownerToken).post('/cardapio/pdv/caixa/abrir').send({ openingCents: 0 }).expect(201);
      const svc = app.get(PaymentAccountsService);
      const before = await prisma.pdvPixCharge.count({ where: { tenantId } });
      svc.fetchImpl = async (u: string, init: { method: string }) => {
        const r = await mp(u, init as never);
        if (init.method === 'POST' && u.endsWith('/v1/payments')) {
          svc.fetchImpl = mp;
          expect((await off()).status).toBe(200);
        }
        return r;
      };
      const r = await as(ownerToken).post('/cardapio/pdv/pix').send({ amountCents: 1500, document: '52998224725' });
      svc.fetchImpl = mp;
      expect(r.status).toBe(409);
      expect(last().status).toBe('cancelled');
      expect(await prisma.pdvPixCharge.count({ where: { tenantId } })).toBe(before);
      expect((await authorize()).headers.location).toContain('ok=1');
    });
  });
});
