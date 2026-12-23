import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';
process.env.PAYMENTS_FAKE_ENABLED = 'true';
delete process.env.FOCUS_NFE_TOKEN_HOMOLOG;
delete process.env.FOCUS_NFE_TOKEN_PROD;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaService } = require('../src/prisma/prisma.service');

/** Servidor falso no lugar da Focus NFe: guarda o que recebeu e responde como a Focus. */
type Seen = { method: string; url: string; auth: string; body: Record<string, unknown> | null };
const seen: Seen[] = [];
const notes = new Map<string, Record<string, unknown>>();
/** `lost`: a nota é autorizada, mas a resposta se perde. */
let mode: 'ok' | 'down' | 'reject' | 'lost' = 'ok';

function readBody(req: IncomingMessage) {
  return new Promise<string>((resolve) => {
    let s = '';
    req.on('data', (c) => (s += c));
    req.on('end', () => resolve(s));
  });
}

describe('NFC-e pela Focus NFe (e2e, Focus falsa)', () => {
  let app: INestApplication;
  let focus: Server;
  let prisma: InstanceType<typeof PrismaService>;
  let ownerToken: string;
  let tenantId: string;
  const ids: Record<string, string> = {};
  const http = () => request(app.getHttpServer());
  const owner = () => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
    patch: (url: string) => http().patch(url).set('Authorization', `Bearer ${ownerToken}`).set('x-tenant-id', tenantId),
  });

  beforeAll(async () => {
    focus = createServer(async (req, res) => {
      const raw = await readBody(req);
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
      seen.push({ method: req.method!, url: req.url!, auth: req.headers.authorization ?? '', body });
      const send = (status: number, json: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(json));
      };
      if (mode === 'down') return send(503, { mensagem: 'manutenção' });
      const u = new URL(req.url!, 'http://x');
      if (req.method === 'POST' && u.pathname === '/v2/nfce') {
        const ref = u.searchParams.get('ref')!;
        if (mode === 'reject') return send(200, { status: 'erro_autorizacao', status_sefaz: '778', mensagem_sefaz: 'Informado NCM inexistente' });
        const note = { status: 'autorizado', status_sefaz: '100', mensagem_sefaz: 'Autorizado o uso da NF-e', chave_nfe: `NFe5126121122233300018165001${String(body!.numero).padStart(9, '0')}1000000010`, protocolo: '151260000000001', qrcode_url: 'https://www.sefaz.mt.gov.br/nfce/consultanfce?p=CHAVE|2|2|1|HASH', url_consulta_nf: 'https://www.sefaz.mt.gov.br/nfce/consultanfce', caminho_danfe: `/arquivos_development/danfe-${ref}.html` };
        notes.set(ref, note);
        if (mode === 'lost') return send(503, { mensagem: 'sem resposta' });
        return send(201, note);
      }
      const m = u.pathname.match(/^\/v2\/nfce\/(.+)$/);
      if (m) {
        const note = notes.get(decodeURIComponent(m[1]));
        if (!note) return send(404, { codigo: 'nao_encontrado', mensagem: 'Nota fiscal não encontrada' });
        if (req.method === 'DELETE') {
          note.status = 'cancelado';
          return send(200, { status: 'cancelado', status_sefaz: '135', mensagem_sefaz: 'Evento registrado e vinculado a NF-e', protocolo: 'CANC1' });
        }
        return send(200, note);
      }
      send(404, { codigo: 'nao_encontrado' });
    });
    await new Promise<void>((r) => focus.listen(0, '127.0.0.1', r));
    process.env.FOCUS_NFE_URL_HOMOLOG = `http://127.0.0.1:${(focus.address() as AddressInfo).port}`;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Lanchonete da Focus' })).body.id;
    for (const m of ['cardapio', 'pdv']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Dona Focus', email: 'dono@focus.test', password: 'senha-forte-1', role: 'OWNER' });
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@focus.test', password: 'senha-forte-1' })).body.accessToken;
    await owner().get('/cardapio/store');
    // Pedido da loja só entra com a loja aberta.
    await prisma.store.update({ where: { tenantId }, data: { isOpen: true } });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
    ids.x = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'X-Burger', priceCents: 2500 })).body.id;
    await owner().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 0 });
  });

  afterAll(async () => {
    await app.close();
    await new Promise((r) => focus.close(r));
  });

  const sell = () => owner().post('/cardapio/pdv/vendas').send({ items: [{ productId: ids.x, quantity: 2 }], payments: [{ key: 'PIX', amountCents: 5000 }], kitchen: false, receipt: 'NFCE' });

  it('Focus sem token não libera a NFC-e; com o token da loja (cifrado) libera', async () => {
    const base = { enabled: true, cnpj: '11222333000181', stateRegistration: '131234567', uf: 'MT', legalName: 'Lanchonete da Focus LTDA' };
    const no = await owner().put('/cardapio/pdv/fiscal').send({ ...base, provider: 'focus' });
    expect(no.body).toMatchObject({ provider: 'focus', providerLabel: 'Focus NFe', missing: ['token da Focus NFe (homologação)'] });
    const ok = await owner().put('/cardapio/pdv/fiscal').send({ focusTokenHomolog: 'token-homolog-da-loja' });
    expect(ok.body).toMatchObject({ missing: [], focus: { hasHomologToken: true, hasProdToken: false } });
    expect(JSON.stringify(ok.body)).not.toContain('token-homolog-da-loja');
    const row = await prisma.fiscalSettings.findUniqueOrThrow({ where: { tenantId } });
    expect(row.focusTokenHomologEncrypted).toMatch(/^v1:/);
    // Produção pede o token de produção.
    const prod = await owner().put('/cardapio/pdv/fiscal').send({ environment: 'PRODUCAO' });
    expect(prod.body.missing).toEqual(['token da Focus NFe (produção)']);
    await owner().put('/cardapio/pdv/fiscal').send({ environment: 'HOMOLOGACAO' });
  });

  it('venda com NFC-e: manda para a Focus (token, ref, campos) e o cupom sai com a chave e o QR Code dela', async () => {
    const res = await sell();
    expect(res.status).toBe(201);
    expect(res.body.fiscalError).toBeNull();
    const post = seen.find((s) => s.method === 'POST')!;
    expect(post.auth).toBe(`Basic ${Buffer.from('token-homolog-da-loja:').toString('base64')}`);
    expect(post.url).toMatch(/^\/v2\/nfce\?ref=[\w-]+-H1-1$/);
    expect(post.body).toMatchObject({ cnpj_emitente: '11222333000181', numero: 1, serie: 1, consumidor_final: 1, informacoes_adicionais_contribuinte: 'Origem do pedido: PDV (balcão)', formas_pagamento: [{ forma_pagamento: '17', valor_pagamento: 50 }] });
    expect(post.body!.data_emissao).toMatch(/-03:00$/);
    expect((post.body!.items as Record<string, unknown>[])[0]).toMatchObject({ quantidade_tributavel: 2, unidade_tributavel: 'UN', valor_unitario_tributavel: 25 });
    expect(res.body.receipt.fiscal).toMatchObject({ status: 'AUTHORIZED', number: 1, protocol: '151260000000001', qrCodeUrl: expect.stringContaining('sefaz.mt.gov.br') });
    expect(res.body.receipt.fiscal.accessKey).toMatch(/^\d{44}$/);
    expect(res.body.receipt.origin).toBe('PDV (balcão)');
    ids.sale1 = res.body.orderId;
    const doc = await prisma.fiscalDocument.findFirstOrThrow({ where: { orderId: ids.sale1 } });
    expect(doc).toMatchObject({ provider: 'focus', danfeUrl: expect.stringMatching(/\/arquivos_development\/danfe-.+\.html$/) });
  });

  it('Focus fora do ar: a nota fica processando; ao tentar de novo, consulta e manda com a mesma referência', async () => {
    mode = 'down';
    const res = await sell();
    expect(res.status).toBe(201);
    expect(res.body.fiscalError).toMatch(/não respondeu/);
    const doc = await prisma.fiscalDocument.findFirstOrThrow({ where: { orderId: res.body.orderId } });
    expect(doc).toMatchObject({ status: 'PROCESSING', number: 2 });
    mode = 'ok';
    const again = await owner().post(`/cardapio/pdv/pedidos/${res.body.orderId}/nfce`).send({});
    expect(again.body).toMatchObject({ status: 'AUTHORIZED', number: 2, ref: doc.ref });
    expect(await prisma.fiscalDocument.count({ where: { orderId: res.body.orderId } })).toBe(1);
  });

  it('SEFAZ recusa: o caixa vê o motivo e pode emitir de novo com o mesmo número', async () => {
    mode = 'reject';
    const res = await sell();
    expect(res.body.fiscalError).toBe('778 - Informado NCM inexistente');
    mode = 'ok';
    const again = await owner().post(`/cardapio/pdv/pedidos/${res.body.orderId}/nfce`).send({});
    expect(again.body).toMatchObject({ status: 'AUTHORIZED', number: 3 });
  });

  it('cancelar a venda cancela a nota na Focus com a justificativa', async () => {
    const res = await owner().post(`/cardapio/pdv/vendas/${ids.sale1}/cancelar`).send({ reason: 'Cliente desistiu da compra' });
    expect(res.status).toBe(201);
    const del = seen.find((s) => s.method === 'DELETE')!;
    expect(del.body).toEqual({ justificativa: 'Cliente desistiu da compra' });
    expect(await prisma.fiscalDocument.findFirst({ where: { orderId: ids.sale1 }, select: { status: true } })).toEqual({ status: 'CANCELLED' });
  });

  it('cancelar pelo quadro de pedidos também cancela a NFC-e (e pede o motivo)', async () => {
    const sale = await owner().post('/cardapio/pdv/vendas').send({ items: [{ productId: ids.x, quantity: 1 }], payments: [{ key: 'PIX', amountCents: 2500 }], kitchen: true, receipt: 'NFCE' });
    expect(sale.status).toBe(201);
    const orderId = sale.body.orderId;
    expect(await prisma.fiscalDocument.findFirst({ where: { orderId }, select: { status: true } })).toEqual({ status: 'AUTHORIZED' });
    const deletes = seen.filter((s) => s.method === 'DELETE').length;

    // Motivo curto: a SEFAZ exige 15 letras; o pedido continua de pé.
    const curto = await owner().patch(`/cardapio/orders/${orderId}/status`).send({ status: 'CANCELLED', note: 'erro' });
    expect(curto.status).toBe(400);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).not.toBe('CANCELLED');

    const ok = await owner().patch(`/cardapio/orders/${orderId}/status`).send({ status: 'CANCELLED', note: 'Cliente desistiu no balcão' });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('CANCELLED');
    expect(seen.filter((s) => s.method === 'DELETE').length).toBe(deletes + 1);
    expect(await prisma.fiscalDocument.findFirst({ where: { orderId }, select: { status: true } })).toEqual({ status: 'CANCELLED' });

    // Nota de mais de 30 min (ex.: entrega devolvida): o pedido cancela assim mesmo e o histórico avisa que a nota vale.
    const old = await owner().post('/cardapio/pdv/vendas').send({ items: [{ productId: ids.x, quantity: 1 }], payments: [{ key: 'PIX', amountCents: 2500 }], kitchen: true, receipt: 'NFCE' });
    await prisma.fiscalDocument.updateMany({ where: { orderId: old.body.orderId }, data: { authorizedAt: new Date(Date.now() - 40 * 60_000) } });
    const late = await owner().patch(`/cardapio/orders/${old.body.orderId}/status`).send({ status: 'CANCELLED', note: 'devolvido' });
    expect(late.status).toBe(200);
    expect(late.body.status).toBe('CANCELLED');
    expect(seen.filter((s) => s.method === 'DELETE').length).toBe(deletes + 1);
    expect(await prisma.fiscalDocument.findFirst({ where: { orderId: old.body.orderId }, select: { status: true } })).toEqual({ status: 'AUTHORIZED' });
    const hist = await prisma.orderStatusHistory.findFirst({ where: { orderId: old.body.orderId, status: 'CANCELLED' } });
    expect(hist!.note).toMatch(/^devolvido · A NFC-e continua valendo/);
  });

  it('token geral de produção: só para loja liberada e com o CNPJ do cadastro da loja', async () => {
    const url = process.env.FOCUS_NFE_URL_HOMOLOG;
    process.env.FOCUS_NFE_TOKEN_PROD = 'token-geral-producao';
    process.env.FOCUS_NFE_URL_PROD = url;
    try {
      // Loja sem token próprio de produção e fora da lista: o token geral não vale.
      const prod = await owner().put('/cardapio/pdv/fiscal').send({ environment: 'PRODUCAO' });
      expect(prod.body.missing).toEqual(['token da Focus NFe (produção)']);
      expect(prod.body.focus.sharedProd).toBe(false);
      const blocked = await sell();
      expect(blocked.status).toBe(400);
      expect(blocked.body.message).toMatch(/NFC-e não está configurada/);

      // Loja liberada, mas o CNPJ digitado nos dados fiscais não é o do cadastro: não emite pelo token geral.
      process.env.FOCUS_NFE_SHARED_TENANTS = `outra-loja, ${tenantId}`;
      expect((await owner().get('/cardapio/pdv/fiscal')).body).toMatchObject({ missing: [], focus: { sharedProd: true } });
      const before = seen.length;
      const wrongCnpj = await sell();
      expect(wrongCnpj.body.fiscalError).toMatch(/CNPJ/);
      expect(seen.slice(before).some((r) => r.method === 'POST')).toBe(false);

      // Com o CNPJ do cadastro da loja (só a equipe altera), emite pelo token geral.
      // CNPJ próprio deste teste: outros e2e usam 11222333000181 no cadastro (o CNPJ da loja é único).
      await owner().put('/cardapio/pdv/fiscal').send({ cnpj: '45723174000110' });
      await prisma.tenant.update({ where: { id: tenantId }, data: { cnpj: '45723174000110' } });
      const ok = await sell();
      expect(ok.body.fiscalError).toBeNull();
      const post = seen.slice(before).find((r) => r.method === 'POST')!;
      expect(Buffer.from(post.auth.replace('Basic ', ''), 'base64').toString()).toBe('token-geral-producao:');
      expect(post.body!.cnpj_emitente).toBe('45723174000110');
    } finally {
      delete process.env.FOCUS_NFE_TOKEN_PROD;
      delete process.env.FOCUS_NFE_URL_PROD;
      delete process.env.FOCUS_NFE_SHARED_TENANTS;
      await owner().put('/cardapio/pdv/fiscal').send({ environment: 'HOMOLOGACAO' });
    }
  });

  it('nota autorizada com a resposta perdida: cancelar a venda cancela a nota também', async () => {
    const cancel = (id: string) => owner().post(`/cardapio/pdv/vendas/${id}/cancelar`).send({ reason: 'Cliente desistiu da compra agora' });
    const docOf = (orderId: string) => prisma.fiscalDocument.findFirstOrThrow({ where: { orderId } });
    mode = 'lost';
    const v = (await sell()).body;
    mode = 'ok';
    expect((await docOf(v.orderId)).status).toBe('PROCESSING');
    expect((await cancel(v.orderId)).status).toBeLessThan(300);
    const doc = await docOf(v.orderId);
    expect([doc.status, notes.get(doc.ref)!.status]).toEqual(['CANCELLED', 'cancelado']);

    // A Focus fora do ar não diz se autorizou: a venda espera. Quando volta e não conhece a nota, cancela.
    mode = 'down';
    const w = (await sell()).body;
    expect((await cancel(w.orderId)).status).toBe(409);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: w.orderId } })).status).not.toBe('CANCELLED');
    mode = 'ok';
    expect((await cancel(w.orderId)).status).toBe(409); // recém-emitida: ainda pode estar a caminho
    await prisma.fiscalDocument.updateMany({ where: { orderId: w.orderId }, data: { createdAt: new Date(Date.now() - 2 * 60_000) } });
    expect((await cancel(w.orderId)).status).toBeLessThan(300);
    expect((await docOf(w.orderId)).status).toBe('REJECTED');
  });
});
