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

describe('PDV: caixa, venda de balcão, cupom e NFC-e (e2e)', () => {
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
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Lanchonete do Balcão' })).body.id;
    for (const m of ['cardapio', 'pdv', 'salao', 'gestao']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    for (const [name, email, role] of [
      ['Dona Rosa', 'dono@pdv.test', 'OWNER'],
      ['Caio Brandão Lima', 'garcom@pdv.test', 'STAFF'],
    ]) {
      await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name, email, password: 'senha-forte-1', role });
    }
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@pdv.test', password: 'senha-forte-1' })).body.accessToken;
    waiterToken = (await http().post('/auth/login').send({ email: 'garcom@pdv.test', password: 'senha-forte-1' })).body.accessToken;

    await owner().get('/cardapio/store');
    // Pedido da loja só entra com a loja aberta.
    await prisma.store.update({ where: { tenantId }, data: { isOpen: true } });
    ids.cat = (await owner().post('/cardapio/categories').send({ name: 'Pratos' })).body.id;
    ids.prato = (await owner().post('/cardapio/products').send({ categoryId: ids.cat, name: 'Parmegiana', priceCents: 5000 })).body.id;
    ids.refri = (await owner().post('/cardapio/products').send({ categoryId: ids.cat, name: 'Refrigerante lata', priceCents: 700 })).body.id;
    await owner().put('/gestao/settings').send({ salesTaxBps: 600, pixFeeBps: 100, cardOnDeliveryFeeBps: 250, taxDueDay: 20 });
  });

  afterAll(async () => {
    await app.close();
  });

  const sync = () => app.get(GestaoSyncService).processPending(tenantId);

  it('sem caixa aberto não vende; abre com fundo de troco (um caixa por vez)', async () => {
    expect((await owner().get('/cardapio/pdv/caixa')).body.session).toBeNull();
    const sale = await waiter().post('/cardapio/pdv/vendas').send({ items: [{ productId: ids.refri, quantity: 1 }], payments: [{ key: 'PIX', amountCents: 700 }], kitchen: false, receipt: 'NAO_FISCAL' });
    expect(sale.status).toBe(409);
    expect(sale.body.message).toMatch(/Abra o caixa/);
    const open = await waiter().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 10000 });
    expect(open.status).toBe(201);
    expect(open.body).toMatchObject({ status: 'OPEN', openedByName: 'Caio Brandão', summary: { expectedCashCents: 10000 } });
    expect((await owner().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 0 })).status).toBe(409);
  });

  it('venda com dinheiro e troco, desconto e cupom não fiscal; vai para a cozinha', async () => {
    const res = await waiter().post('/cardapio/pdv/vendas').send({
      items: [{ productId: ids.prato, quantity: 1, optionIds: [] }, { productId: ids.refri, quantity: 2 }],
      payments: [{ key: 'CASH', amountCents: 6000, receivedCents: 10000 }],
      discountCents: 400,
      customerName: 'Joana',
      kitchen: true,
      receipt: 'NAO_FISCAL',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ totalCents: 6000, changeCents: 4000, fiscalError: null });
    expect(res.body.receipt).toMatchObject({ kind: 'NAO_FISCAL', origin: 'PDV (balcão)', totalCents: 6000, discountCents: 400, changeCents: 4000, payments: [{ label: 'Dinheiro', amountCents: 10000 }], customer: { name: 'Joana' } });
    ids.sale1 = res.body.orderId;
    const order = await prisma.order.findUnique({ where: { id: ids.sale1 } });
    expect(order).toMatchObject({ type: 'COUNTER', status: 'PAID', paymentMethod: 'CASH_ON_DELIVERY' });
    const kitchen = await owner().get('/cardapio/orders/board');
    expect(kitchen.body.some((o: { id: string }) => o.id === ids.sale1)).toBe(true);
  });

  it('confere os pagamentos: falta, sobra e CPF inválido', async () => {
    const short = await waiter().post('/cardapio/pdv/vendas').send({ items: [{ productId: ids.refri, quantity: 1 }], payments: [{ key: 'PIX', amountCents: 500 }], kitchen: false, receipt: 'NAO_FISCAL' });
    expect(short.status).toBe(400);
    expect(short.body.message).toMatch(/Falta receber R\$ 2,00/);
    const over = await waiter().post('/cardapio/pdv/vendas').send({ items: [{ productId: ids.refri, quantity: 1 }], payments: [{ key: 'CREDIT', amountCents: 900 }], kitchen: false, receipt: 'NAO_FISCAL' });
    expect(over.status).toBe(400);
    const cpf = await waiter().post('/cardapio/pdv/vendas').send({ items: [{ productId: ids.refri, quantity: 1 }], payments: [{ key: 'PIX', amountCents: 700 }], document: '111.111.111-11', kitchen: false, receipt: 'NAO_FISCAL' });
    expect(cpf.status).toBe(400);
  });

  it('NFC-e: só com os dados fiscais completos; produção fica bloqueada no emissor simulado', async () => {
    const no = await waiter().post('/cardapio/pdv/vendas').send({ items: [{ productId: ids.refri, quantity: 1 }], payments: [{ key: 'PIX', amountCents: 700 }], kitchen: false, receipt: 'NFCE' });
    expect(no.status).toBe(400);
    expect(no.body.message).toMatch(/Dados fiscais/);
    expect((await waiter().put('/cardapio/pdv/fiscal').send({ enabled: true })).status).toBe(403);
    expect((await owner().put('/cardapio/pdv/fiscal').send({ environment: 'PRODUCAO' })).status).toBe(400);
    const half = await owner().put('/cardapio/pdv/fiscal').send({ enabled: true, cnpj: '11222333000181' });
    expect(half.body.missing).toEqual(['inscrição estadual', 'UF']);
    const ok = await owner().put('/cardapio/pdv/fiscal').send({ stateRegistration: '123456789012', uf: 'SP', legalName: 'Lanchonete do Balcão LTDA', cscId: '000001', cscToken: 'ABCDEF1234567890XYZ', pdvReceipt: 'NFCE' });
    expect(ok.body).toMatchObject({ missing: [], hasCscToken: true, pdvReceipt: 'NFCE' });
    expect(ok.body.cscTokenEncrypted).toBeUndefined();
    expect((await waiter().get('/cardapio/pdv/caixa')).body.nfce).toEqual({ available: true, defaultReceipt: 'NFCE', environment: 'HOMOLOGACAO' });
  });

  it('venda dividida (Pix + débito) com NFC-e e CPF: nota autorizada, chave, QR Code e PDF', async () => {
    const res = await waiter().post('/cardapio/pdv/vendas').send({
      items: [{ productId: ids.refri, quantity: 2 }],
      payments: [{ key: 'PIX', amountCents: 400 }, { key: 'DEBIT', amountCents: 1000 }],
      document: '529.982.247-25',
      kitchen: false,
      receipt: 'NFCE',
    });
    expect(res.status).toBe(201);
    expect(res.body.fiscalError).toBeNull();
    const r = res.body.receipt;
    expect(r).toMatchObject({ kind: 'NFCE', test: true, customer: { document: '52998224725' }, payments: [{ label: 'Pix', amountCents: 400 }, { label: 'Débito', amountCents: 1000 }] });
    expect(r.fiscal).toMatchObject({ status: 'AUTHORIZED', series: 1, number: 1 });
    expect(r.fiscal.accessKey).toMatch(/^35\d{4}11222333000181650010000000011\d{9}$/);
    expect(r.fiscal.qrCodeUrl).toContain(`?p=${r.fiscal.accessKey}|2|2|1|`);
    ids.sale2 = res.body.orderId;
    expect(await prisma.order.findUnique({ where: { id: ids.sale2 }, select: { status: true } })).toEqual({ status: 'COMPLETED' });
    const doc = await prisma.fiscalDocument.findFirstOrThrow({ where: { orderId: ids.sale2 } });
    expect(doc.payload).toMatchObject({ informacoes_adicionais_contribuinte: 'Origem do pedido: PDV (balcão)', cpf_destinatario: '52998224725', formas_pagamento: [{ forma_pagamento: '17', valor_pagamento: 4 }, { forma_pagamento: '04', valor_pagamento: 10, tipo_integracao: 2 }] });

    // Emitir de novo devolve a mesma nota (sem número novo).
    const again = await waiter().post(`/cardapio/pdv/pedidos/${ids.sale2}/nfce`).send({});
    expect(again.body).toMatchObject({ number: 1, status: 'AUTHORIZED' });

    const pdf = await waiter().get(`/cardapio/pdv/pedidos/${ids.sale2}/cupom.pdf`).buffer(true).parse((res2, cb) => {
      const chunks: Buffer[] = [];
      res2.on('data', (c: Buffer) => chunks.push(c));
      res2.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    // O mesmo pedido pode sair como cupom não fiscal (reimpressão simples).
    expect((await waiter().get(`/cardapio/pdv/pedidos/${ids.sale2}/cupom?tipo=NAO_FISCAL`)).body.kind).toBe('NAO_FISCAL');
  });

  it('sangria e suprimento; financeiro lança cada pagamento no 1.8 Balcão pelo que entrou', async () => {
    expect((await waiter().post('/cardapio/pdv/caixa/movimento').send({ kind: 'SANGRIA', amountCents: 999999 })).status).toBe(400);
    await waiter().post('/cardapio/pdv/caixa/movimento').send({ kind: 'SANGRIA', amountCents: 5000, reason: 'Cofre' });
    const sup = await waiter().post('/cardapio/pdv/caixa/movimento').send({ kind: 'SUPRIMENTO', amountCents: 2000, reason: 'Moedas' });
    expect(sup.body.summary).toMatchObject({ openingCents: 10000, cashSalesCents: 6000, sangriaCents: 5000, suprimentoCents: 2000, expectedCashCents: 13000, salesCount: 2 });
    expect(sup.body.summary.byMethod).toEqual([
      { label: 'Dinheiro', pdvCents: 6000, salaoCents: 0, totalCents: 6000 },
      { label: 'Pix', pdvCents: 400, salaoCents: 0, totalCents: 400 },
      { label: 'Débito', pdvCents: 1000, salaoCents: 0, totalCents: 1000 },
    ]);

    await sync();
    type Entry = { externalKey: string; amountCents: number; paymentMethod: string; status: string; memo: boolean; description: string; account: { code: string } };
    const entries: Entry[] = await prisma.financialEntry.findMany({ where: { tenantId, source: 'cardapio', status: { not: 'CANCELLED' } }, include: { account: true } });
    const sales = entries.filter((e) => e.account.code === '1.8' && !e.memo);
    expect(sales.map((e) => [e.amountCents, e.paymentMethod, e.status]).sort()).toEqual([[1000, 'CARD_ON_DELIVERY', 'PAID'], [400, 'PIX', 'PAID'], [6000, 'CASH_ON_DELIVERY', 'PAID']].sort());
    const discount = entries.find((e) => e.externalKey === `order:${ids.sale1}:coupon`);
    expect(discount).toMatchObject({ amountCents: 400, memo: true, description: expect.stringContaining('Desconto no balcão') });
    expect(entries.find((e) => e.externalKey === `order:${ids.sale1}:tax`)?.amountCents).toBe(360);
  });

  it('cancelar venda: só dono/gerente; cancela a NFC-e e tira do caixa e do financeiro', async () => {
    expect((await waiter().post(`/cardapio/pdv/vendas/${ids.sale2}/cancelar`).send({ reason: 'Cliente desistiu da compra' })).status).toBe(403);
    expect((await owner().post(`/cardapio/pdv/vendas/${ids.sale2}/cancelar`).send({ reason: 'curto' })).status).toBe(400);
    const res = await owner().post(`/cardapio/pdv/vendas/${ids.sale2}/cancelar`).send({ reason: 'Cliente desistiu da compra' });
    expect(res.status).toBe(201);
    expect(await prisma.fiscalDocument.findFirst({ where: { orderId: ids.sale2 }, select: { status: true } })).toEqual({ status: 'CANCELLED' });
    expect((await waiter().get(`/cardapio/pdv/pedidos/${ids.sale2}/cupom`)).body.fiscal.status).toBe('CANCELLED');
    await sync();
    const left: { amountCents: number }[] = await prisma.financialEntry.findMany({ where: { tenantId, externalKey: { startsWith: 'pdvpay:' }, status: { not: 'CANCELLED' } } });
    expect(left.map((e) => e.amountCents)).toEqual([6000]);
    const list = await waiter().get('/cardapio/pdv/vendas');
    expect(list.body.find((s: { id: string }) => s.id === ids.sale2)).toMatchObject({ status: 'CANCELLED', receipt: 'NFCE', fiscalStatus: 'CANCELLED' });
  });

  it('rateio entre clientes: um cartão para cada, com o nome no cupom e no financeiro', async () => {
    const res = await waiter().post('/cardapio/pdv/vendas').send({
      items: [{ productId: ids.prato, quantity: 1 }],
      payments: [
        { key: 'CREDIT', amountCents: 1700, label: 'Ana' },
        { key: 'CREDIT', amountCents: 1650, label: 'Bia' },
        { key: 'DEBIT', amountCents: 1650, label: 'Caio' },
      ],
      kitchen: false,
      receipt: 'NAO_FISCAL',
    });
    expect(res.status).toBe(201);
    expect(res.body.receipt.payments.map((p: { label: string }) => p.label)).toEqual(['Crédito (Ana)', 'Crédito (Bia)', 'Débito (Caio)']);
    await sync();
    const rows: { counterparty: string | null; amountCents: number }[] = await prisma.financialEntry.findMany({
      where: { tenantId, externalKey: { startsWith: 'pdvpay:' }, account: { code: '1.8' }, description: { contains: `#${res.body.number}` } },
      orderBy: [{ amountCents: 'desc' }, { counterparty: 'asc' }],
    });
    expect(rows.map((r) => [r.counterparty, r.amountCents])).toEqual([['Ana', 1700], ['Bia', 1650], ['Caio', 1650]]);
    await owner().post(`/cardapio/pdv/vendas/${res.body.orderId}/cancelar`).send({ reason: 'Teste do rateio entre clientes' });
  });

  it('Pix com QR Code no caixa: a venda só fecha quando o Pix cai, e cada Pix serve para uma venda só', async () => {
    expect((await waiter().get('/cardapio/pdv/caixa')).body.pixQr).toBe(true);
    const pix = await waiter().post('/cardapio/pdv/pix').send({ amountCents: 700 });
    expect(pix.status).toBe(201);
    expect(pix.body).toMatchObject({ amountCents: 700, status: 'PENDING', test: true });
    expect(pix.body.pixCopyPaste).toBeTruthy();
    const sale = { items: [{ productId: ids.refri, quantity: 1 }], payments: [{ key: 'PIX', amountCents: 700 }], kitchen: false, receipt: 'NAO_FISCAL', pixChargeIds: [pix.body.id] };
    const early = await waiter().post('/cardapio/pdv/vendas').send(sale);
    expect(early.status).toBe(409);
    expect(early.body.message).toMatch(/ainda não caiu/);
    expect((await waiter().post(`/cardapio/pdv/pix/${pix.body.id}/simular`).send({})).body.status).toBe('PAID');
    expect((await waiter().get(`/cardapio/pdv/pix/${pix.body.id}`)).body.status).toBe('PAID');
    const ok = await waiter().post('/cardapio/pdv/vendas').send(sale);
    expect(ok.status).toBe(201);
    expect((await prisma.pdvPixCharge.findUnique({ where: { id: pix.body.id } }))?.orderId).toBe(ok.body.orderId);
    expect((await waiter().post('/cardapio/pdv/vendas').send(sale)).status).toBe(409);
    // Pix maior que a parte em Pix da venda não passa.
    const big = await waiter().post('/cardapio/pdv/pix').send({ amountCents: 5000 });
    await waiter().post(`/cardapio/pdv/pix/${big.body.id}/simular`).send({});
    expect((await waiter().post('/cardapio/pdv/vendas').send({ ...sale, pixChargeIds: [big.body.id] })).status).toBe(400);
    // Cancelar um Pix pendente.
    const other = await waiter().post('/cardapio/pdv/pix').send({ amountCents: 700 });
    expect((await waiter().post(`/cardapio/pdv/pix/${other.body.id}/cancelar`).send({})).status).toBe(201);
    expect((await waiter().get(`/cardapio/pdv/pix/${other.body.id}`)).body.status).toBe('EXPIRED');
    await sync();
  });

  it('nota passou de 30 minutos: não cancela pela SEFAZ e a venda continua', async () => {
    const res = await waiter().post('/cardapio/pdv/vendas').send({ items: [{ productId: ids.refri, quantity: 1 }], payments: [{ key: 'CREDIT', amountCents: 700 }], kitchen: false, receipt: 'NFCE' });
    expect(res.body.receipt.fiscal.number).toBe(2);
    await prisma.fiscalDocument.updateMany({ where: { orderId: res.body.orderId }, data: { authorizedAt: new Date(Date.now() - 31 * 60_000) } });
    const cancel = await owner().post(`/cardapio/pdv/vendas/${res.body.orderId}/cancelar`).send({ reason: 'Cliente desistiu da compra' });
    expect(cancel.status).toBe(409);
    expect(cancel.body.message).toMatch(/30 minutos/);
    expect(await prisma.order.findUnique({ where: { id: res.body.orderId }, select: { status: true } })).toEqual({ status: 'COMPLETED' });
  });

  it('fecha o caixa com a contagem da gaveta e mostra a diferença', async () => {
    const res = await waiter().post('/cardapio/pdv/caixa/fechar').send({ countedCents: 12950, notes: 'Faltou uma moeda' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'CLOSED', expectedCents: 13000, countedCents: 12950, differenceCents: -50, summary: { cancelledCount: 2, salesCount: 3 } });
    expect((await waiter().get('/cardapio/pdv/caixa')).body.session).toBeNull();
    const hist = await waiter().get('/cardapio/pdv/caixas');
    expect(hist.body[0]).toMatchObject({ id: res.body.id, differenceCents: -50 });
  });
  it('caixa de outro dia: não vende nem recebe até fechar e abrir o de hoje', async () => {
    const open = await owner().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 5000 });
    expect(open.status).toBe(201);
    const sale = () => ({ items: [{ productId: ids.refri, quantity: 1 }], payments: [{ key: 'CASH', amountCents: 700 }], kitchen: false, receipt: 'NAO_FISCAL', requestKey: 'venda-antes-do-dia-virar' });
    expect((await owner().post('/cardapio/pdv/vendas').send(sale())).status).toBe(201);
    // Pedido por telefone lançado antes: recebe no caixa depois.
    const phone = await owner().post('/cardapio/pdv/telefone/pedidos').send({ type: 'PICKUP', requestKey: 'fone-caixa-velho-1', customer: { name: 'João', phone: '(65) 99111-0000' }, items: [{ productId: ids.refri, quantity: 1 }], paymentMethod: 'CASH_ON_DELIVERY' });
    expect(phone.status).toBe(201);
    const table = (await owner().post('/cardapio/salao/tables').send({ name: 'Mesa do caixa velho' })).body;
    const round = await waiter().post(`/cardapio/salao/tables/${table.id}/orders`).send({ items: [{ productId: ids.refri, quantity: 1 }], people: 1 });
    expect(round.status).toBe(201);
    const debtor = await prisma.customer.create({ data: { tenantId, name: 'Devedor', phone: '65999990001' } });
    const debtOrder = await prisma.order.findUniqueOrThrow({ where: { id: phone.body.orderId } });
    await prisma.cashSession.update({ where: { id: open.body.id }, data: { openedAt: new Date(Date.now() - 2 * 86_400_000) } });
    expect((await owner().get('/cardapio/pdv/caixa')).body.session.stale).toBe(true);

    const denied = async (r: request.Test) => {
      const res = await r;
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/Feche esse caixa/);
    };
    await denied(owner().post('/cardapio/pdv/vendas').send({ ...sale(), requestKey: 'venda-com-caixa-velho' }));
    await denied(owner().post(`/cardapio/pdv/telefone/pedidos/${debtOrder.id}/receber`).send({ payments: [{ key: 'CASH', amountCents: 700 }], receipt: 'NAO_FISCAL' }));
    await denied(waiter().post(`/cardapio/salao/tabs/${round.body.tab.id}/payments`).send({ method: 'CASH_ON_DELIVERY', amountCents: 700 }));
    // Antes de cobrar do cliente: nem Pix na tela, nem cartão na maquininha.
    await denied(owner().post('/cardapio/pdv/pix').send({ amountCents: 700 }));
    await denied(owner().post('/cardapio/pdv/maquininha/cobrancas').send({ machineId: '00000000-0000-4000-8000-000000000000', amountCents: 700, kind: 'DEBIT' }));
    await denied(owner().post(`/cardapio/pdv/fiado/${debtor.id}/pagamentos`).send({ amountCents: 100, key: 'CASH', requestKey: 'fiado-caixa-velho-0001' }));
    // Venda que já entrou e foi mandada de novo devolve a mesma.
    expect((await owner().post('/cardapio/pdv/vendas').send(sale())).status).toBe(201);
    // Pedido novo de mesa também espera o caixa de hoje (decisão do Talles, 23/12/2026).
    await denied(waiter().post(`/cardapio/salao/tables/${table.id}/orders`).send({ items: [{ productId: ids.refri, quantity: 1 }] }));

    // Sangria e fechamento continuam, senão não dá para conferir a gaveta.
    expect((await owner().post('/cardapio/pdv/caixa/movimento').send({ kind: 'SANGRIA', amountCents: 1000 })).status).toBe(201);
    const closed = await owner().post('/cardapio/pdv/caixa/fechar').send({ countedCents: 4700 });
    expect(closed.status).toBe(201);
    expect(closed.body).toMatchObject({ expectedCents: 4700, differenceCents: 0 });
    await owner().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 5000 }).expect(201);
    expect((await owner().get('/cardapio/pdv/caixa')).body.session.stale).toBe(false);
    expect((await owner().post('/cardapio/pdv/vendas').send({ ...sale(), requestKey: 'venda-caixa-de-hoje' })).status).toBe(201);
    // Limpa o que ficou aberto, para os próximos testes começarem do caixa zerado.
    await prisma.order.deleteMany({ where: { id: debtOrder.id } });
    await prisma.tableTab.deleteMany({ where: { tenantId, tableId: table.id } });
    await owner().post('/cardapio/pdv/caixa/fechar').send({ countedCents: 5700 }).expect(201);
    await owner().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 5000 }).expect(201);
  });

  it('venda repetida pela tela (resposta perdida, duplo clique) não grava em dobro no caixa', async () => {
    const body = { items: [{ productId: ids.refri, quantity: 1 }], payments: [{ key: 'CASH', amountCents: 700, receivedCents: 1000 }], kitchen: false, receipt: 'NAO_FISCAL', requestKey: 'venda-repetida-0001' };
    const first = await waiter().post('/cardapio/pdv/vendas').send(body);
    expect(first.status).toBe(201);
    const again = await waiter().post('/cardapio/pdv/vendas').send(body);
    expect(again.status).toBe(201);
    expect(again.body).toMatchObject({ orderId: first.body.orderId, number: first.body.number, totalCents: 700, changeCents: 300 });
    // Ao mesmo tempo: só uma venda.
    const together = await Promise.all([1, 2, 3].map(() => waiter().post('/cardapio/pdv/vendas').send({ ...body, requestKey: 'venda-junta-0002' })));
    expect(together.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(new Set(together.map((r) => r.body.orderId)).size).toBe(1);
    expect(await prisma.order.count({ where: { tenantId, requestKey: { in: ['pdv:venda-repetida-0001', 'pdv:venda-junta-0002'] } } })).toBe(2);
    expect(await prisma.counterPayment.count({ where: { orderId: { in: [first.body.orderId, together[0].body.orderId] } } })).toBe(2);
    // Sem chave (tela antiga) continua funcionando como antes.
    const { requestKey: _k, ...old } = body;
    void _k;
    expect((await waiter().post('/cardapio/pdv/vendas').send(old)).status).toBe(201);
  });

  it('venda em dinheiro de um caixa já fechado: a devolução sai da gaveta de hoje como sangria', async () => {
    if (!(await owner().get('/cardapio/pdv/caixa')).body.session) await owner().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 0 }).expect(201);
    const sale = await owner().post('/cardapio/pdv/vendas').send({ items: [{ productId: ids.refri, quantity: 10 }], payments: [{ key: 'CASH', amountCents: 7000 }], kitchen: false, receipt: 'NAO_FISCAL' });
    expect(sale.status).toBe(201);
    const drawer = async () => (await owner().get('/cardapio/pdv/caixa')).body.session.summary.expectedCashCents as number;
    await owner().post('/cardapio/pdv/caixa/fechar').send({ countedCents: await drawer() }).expect(201);
    await owner().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 5000 }).expect(201);
    const cancel = () => owner().post(`/cardapio/pdv/vendas/${sale.body.orderId}/cancelar`).send({ reason: 'Cliente devolveu o produto hoje' });

    const no = await cancel();
    expect([no.status, no.body.message]).toEqual([409, expect.stringContaining('suprimento')]);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: sale.body.orderId } })).status).not.toBe('CANCELLED');

    await owner().post('/cardapio/pdv/caixa/movimento').send({ kind: 'SUPRIMENTO', amountCents: 3000, reason: 'Troco' }).expect(201);
    expect((await cancel()).status).toBeLessThan(300);
    expect(await drawer()).toBe(1000);
    expect(await prisma.cashMovement.findFirst({ where: { tenantId, kind: 'SANGRIA', amountCents: 7000 } })).toMatchObject({ reason: `Devolução da venda #${sale.body.number} (de um caixa já fechado)` });

    // Venda do próprio caixa aberto continua saindo sozinha, sem sangria.
    const now = await owner().post('/cardapio/pdv/vendas').send({ items: [{ productId: ids.refri, quantity: 1 }], payments: [{ key: 'CASH', amountCents: 700 }], kitchen: false, receipt: 'NAO_FISCAL' });
    expect(await drawer()).toBe(1700);
    await owner().post(`/cardapio/pdv/vendas/${now.body.orderId}/cancelar`).send({ reason: 'Venda lançada errada' });
    expect(await drawer()).toBe(1000);
  });

  it('cortesia (desconto de 100%): fecha sem receber nada; NFC-e e pagamento de R$ 0 em venda normal não passam', async () => {
    const body = { items: [{ productId: ids.refri, quantity: 1 }], discountCents: 700, payments: [{ key: 'CASH', amountCents: 0 }], kitchen: false, receipt: 'NAO_FISCAL' };
    const free = await owner().post('/cardapio/pdv/vendas').send(body);
    expect(free.status).toBe(201);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: free.body.orderId } })).toMatchObject({ totalCents: 0, discountCents: 700 });
    expect((await owner().post('/cardapio/pdv/vendas').send({ ...body, receipt: 'NFCE' })).body.message).toContain('cortesia');
    expect((await owner().post('/cardapio/pdv/vendas').send({ ...body, discountCents: 0 })).status).toBe(400);
    await app.get(GestaoSyncService).processPending(tenantId);
    expect(await prisma.domainEvent.count({ where: { tenantId, processedAt: null } })).toBe(0);
    expect((await owner().get('/cardapio/pdv/caixa')).body.session.summary.expectedCashCents).toBe(1000);
  });
});
