import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import crypto from 'node:crypto';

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
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PaymentAccountsService } = require('../src/payments/payment-accounts.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { OrdersService: Orders } = require('../src/cardapio/orders.service');

describe('Cardápio, loja online e pedidos (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let adminToken: string;
  let ownerToken: string;
  let staffToken: string;
  let tenantId: string;
  let slug: string;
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

  const orderBody = (over: Record<string, unknown> = {}) => ({
    type: 'DELIVERY',
    customer: { name: 'Maria Cliente', phone: '(11) 98765-4321' },
    address: { zoneId: ids.centro, street: 'Rua das Flores', number: '100' },
    items: [{ productId: ids.pizza, quantity: 2, optionIds: [ids.catupiry, ids.bacon] }],
    paymentMethod: 'PIX',
    ...over,
  });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const plans = (await http().get('/admin/plans').set('Authorization', `Bearer ${adminToken}`)).body;
    const essencial = plans.find((p: { name: string }) => p.name === 'Gestão 360');
    tenantId = (
      await http().post('/admin/tenants').set('Authorization', `Bearer ${adminToken}`).send({ name: 'Pizzaria Bella Napoli', planId: essencial.id })
    ).body.id;
    for (const [email, role] of [
      ['dono@bella.test', 'OWNER'],
      ['func@bella.test', 'STAFF'],
    ]) {
      await http()
        .post(`/admin/tenants/${tenantId}/users`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: role, email, password: 'senha-forte-1', role });
    }
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@bella.test', password: 'senha-forte-1' })).body.accessToken;
    staffToken = (await http().post('/auth/login').send({ email: 'func@bella.test', password: 'senha-forte-1' })).body.accessToken;
  });

  afterAll(async () => {
    await app.close();
  });

  it('cria a loja com endereço a partir do nome, fechada', async () => {
    const res = await owner().get('/cardapio/store');
    expect(res.status).toBe(200);
    expect(res.body.slug).toBe('pizzaria-bella-napoli');
    expect(res.body.isOpen).toBe(false);
    slug = res.body.slug;
  });

  it('monta o cardápio: categoria, produto, grupos e adicionais, bairro', async () => {
    ids.cat = (await owner().post('/cardapio/categories').send({ name: 'Pizzas' })).body.id;
    const pizza = await owner().post('/cardapio/products').send({ categoryId: ids.cat, name: 'Calabresa', priceCents: 4500 });
    expect(pizza.status).toBe(201);
    ids.pizza = pizza.body.id;

    ids.borda = (await owner().post(`/cardapio/products/${ids.pizza}/groups`).send({ name: 'Borda', minSelect: 1, maxSelect: 1 })).body.id;
    ids.tradicional = (await owner().post(`/cardapio/groups/${ids.borda}/options`).send({ name: 'Tradicional', priceCents: 0 })).body.id;
    ids.catupiry = (await owner().post(`/cardapio/groups/${ids.borda}/options`).send({ name: 'Catupiry', priceCents: 800 })).body.id;
    ids.extras = (await owner().post(`/cardapio/products/${ids.pizza}/groups`).send({ name: 'Extras', minSelect: 0, maxSelect: 3 })).body.id;
    ids.bacon = (await owner().post(`/cardapio/groups/${ids.extras}/options`).send({ name: 'Bacon', priceCents: 500 })).body.id;

    ids.centro = (await owner().post('/cardapio/zones').send({ name: 'Centro', feeCents: 600 })).body.id;

    const menu = await owner().get('/cardapio/menu');
    expect(menu.body[0].products[0].optionGroups.map((g: { name: string }) => g.name)).toEqual(['Borda', 'Extras']);
  });

  it('grupo com mínimo maior que o máximo é recusado', async () => {
    const res = await owner().post(`/cardapio/products/${ids.pizza}/groups`).send({ name: 'X', minSelect: 3, maxSelect: 1 });
    expect(res.status).toBe(400);
  });

  it('copiar grupo de outro produto: cópia independente, com todos os adicionais', async () => {
    const outra = (await owner().post('/cardapio/products').send({ categoryId: ids.cat, name: 'Portuguesa', priceCents: 4800 })).body.id;
    await owner().patch(`/cardapio/options/${ids.bacon}`).send({ costCents: 150, pdvCode: 'BAC' });
    // Funcionário não copia; mesmo produto é recusado.
    expect((await as(staffToken).post(`/cardapio/products/${outra}/groups/copy`).send({ groupId: ids.extras })).status).toBe(403);
    expect((await owner().post(`/cardapio/products/${ids.pizza}/groups/copy`).send({ groupId: ids.extras })).status).toBe(400);

    const res = await owner().post(`/cardapio/products/${outra}/groups/copy`).send({ groupId: ids.extras });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ name: 'Extras', minSelect: 0, maxSelect: 3, productId: outra });
    expect(res.body.id).not.toBe(ids.extras);
    expect(res.body.options).toHaveLength(1);
    expect(res.body.options[0]).toMatchObject({ name: 'Bacon', priceCents: 500, costCents: 150, pdvCode: 'BAC', available: true });
    expect(res.body.options[0].id).not.toBe(ids.bacon);

    // Mudar a cópia não mexe no original.
    await owner().patch(`/cardapio/options/${res.body.options[0].id}`).send({ priceCents: 700 });
    const original = await prisma.option.findUnique({ where: { id: ids.bacon } });
    expect(original.priceCents).toBe(500);

    await owner().patch(`/cardapio/options/${ids.bacon}`).send({ costCents: 0, pdvCode: '' });
    await owner().delete(`/cardapio/products/${outra}`);
  });

  it('funcionário não altera o cardápio, mas pode marcar esgotado', async () => {
    expect((await as(staffToken).patch(`/cardapio/products/${ids.pizza}`).send({ priceCents: 1 })).status).toBe(403);
    expect((await as(staffToken).patch(`/cardapio/products/${ids.pizza}/available`).send({ available: false })).status).toBe(200);
    await owner().patch(`/cardapio/products/${ids.pizza}/available`).send({ available: true });
  });

  it('outro restaurante não enxerga nem altera este cardápio', async () => {
    const other = (await http().post('/admin/tenants').set('Authorization', `Bearer ${adminToken}`).send({ name: 'Outro Restaurante' })).body.id;
    await http().put(`/admin/tenants/${other}/modules/cardapio`).set('Authorization', `Bearer ${adminToken}`).send({ active: true });
    const res = await http()
      .patch(`/cardapio/products/${ids.pizza}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .set('x-tenant-id', other)
      .send({ priceCents: 1 });
    expect(res.status).toBe(404);
  });

  it('loja fechada mostra o cardápio, mas não aceita pedido', async () => {
    const menu = await http().get(`/public/stores/${slug}`);
    expect(menu.status).toBe(200);
    expect(menu.body.store.isOpen).toBe(false);
    expect(menu.body.categories[0].products[0].name).toBe('Calabresa');
    const res = await http().post(`/public/stores/${slug}/orders`).send(orderBody());
    expect(res.status).toBe(400);
    expect(res.body.message).toContain('fechada');
  });

  it('pedido PIX: preço calculado no servidor, aguarda pagamento', async () => {
    await owner().put('/cardapio/store').send({ isOpen: true, minOrderCents: 3000, paymentMethods: ['PIX', 'CASH_ON_DELIVERY'] });
    const res = await http()
      .post(`/public/stores/${slug}/orders`)
      .send({ ...orderBody(), totalCents: 1, priceCents: 1 }); // campos extras do cliente são recusados
    expect(res.status).toBe(400);

    const ok = await http().post(`/public/stores/${slug}/orders`).send(orderBody());
    expect(ok.status).toBe(201);
    expect(ok.body.status).toBe('AWAITING_PAYMENT');
    expect(ok.body.subtotalCents).toBe((4500 + 800 + 500) * 2);
    expect(ok.body.deliveryFeeCents).toBe(600);
    expect(ok.body.totalCents).toBe(11600 + 600);
    expect(ok.body.number).toBe(1);
    expect(ok.body.payment.pixCopyPaste).toContain('BR.GOV.BCB.PIX');
    expect(ok.body.payment.canSimulate).toBe(true);
    ids.code = ok.body.trackingCode;
  });

  it('pedido aguardando pagamento não aparece para o restaurante', async () => {
    const list = await owner().get('/cardapio/orders');
    expect(list.body).toEqual([]);
  });

  it('pagamento confirmado: pedido vai para Pago e gera evento para a Gestão', async () => {
    const res = await http().post(`/public/orders/${ids.code}/simulate-payment`);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('PAID');
    expect(res.body.payment.pixCopyPaste).toBeNull();
    expect(res.body.history.map((h: { status: string }) => h.status)).toEqual(['AWAITING_PAYMENT', 'PAID']);

    const again = await http().post(`/public/orders/${ids.code}/simulate-payment`);
    expect(again.status).toBe(404); // nada pendente: não paga duas vezes

    const events = await prisma.domainEvent.findMany({ where: { tenantId, type: 'pedido.recebido' } });
    expect(events).toHaveLength(1);
    expect(events[0].payload).toMatchObject({ totalCents: 12200, paymentMethod: 'PIX' });

    const list = await owner().get('/cardapio/orders');
    expect(list.body.map((o: { number: number }) => o.number)).toEqual([1]);
  });

  it('pagamento na entrega entra direto como recebido; retirada sem taxa', async () => {
    const res = await http()
      .post(`/public/stores/${slug}/orders`)
      .send(orderBody({ type: 'PICKUP', address: undefined, paymentMethod: 'CASH_ON_DELIVERY', changeForCents: 20000, items: [{ productId: ids.pizza, quantity: 1, optionIds: [ids.tradicional] }] }));
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('PAID');
    expect(res.body.deliveryFeeCents).toBe(0);
    expect(res.body.number).toBe(2);
    expect(res.body.payment.canSimulate).toBe(false);
  });

  it('valida adicionais, pedido mínimo, forma de pagamento e telefone', async () => {
    const post = (b: Record<string, unknown>) => http().post(`/public/stores/${slug}/orders`).send(orderBody(b));
    expect((await post({ items: [{ productId: ids.pizza, quantity: 1 }] })).body.message).toContain('Borda');
    await owner().put('/cardapio/store').send({ minOrderCents: 50000 });
    expect((await post({})).body.message).toContain('pedido mínimo é de R$ 500,00');
    await owner().put('/cardapio/store').send({ minOrderCents: 3000 });
    expect((await post({ paymentMethod: 'CARD_ON_DELIVERY' })).body.message).toContain('Forma de pagamento');
    expect((await post({ customer: { name: 'X Y', phone: '1234' } })).body.message).toContain('telefone');
  });

  it('PIX vencido cancela o pedido', async () => {
    const res = await http().post(`/public/stores/${slug}/orders`).send(orderBody());
    await prisma.payment.updateMany({ where: { order: { trackingCode: res.body.trackingCode } }, data: { expiresAt: new Date(Date.now() - 1000) } });
    const track = await http().get(`/public/orders/${res.body.trackingCode}`);
    expect(track.body.status).toBe('CANCELLED');
    expect(track.body.payment.status).toBe('EXPIRED');
    expect((await http().post(`/public/orders/${res.body.trackingCode}/simulate-payment`)).status).toBe(404);
  });

  describe('Pix vencido: confere no Asaas antes de cancelar', () => {
    // Gateway de mentira no lugar do Asaas da loja: diz se a cobrança foi paga e registra os cancelamentos.
    let charge: { paid: boolean; pending?: boolean; fail?: boolean; cancelFails?: boolean; payOnCancel?: boolean };
    const cancelled: string[] = [];
    const gateway = {
      name: 'asaas',
      requiresDocument: false,
      chargeStatus: async () => {
        if (charge.fail) throw new Error('Asaas fora do ar');
        return { paid: charge.paid, pending: charge.pending, feeCents: charge.paid ? 99 : undefined };
      },
      cancelCharge: async (id: string) => {
        if (charge.payOnCancel) charge.paid = true; // o cliente pagou no meio do caminho
        if (charge.cancelFails || charge.payOnCancel) throw new Error('Asaas recusou o cancelamento');
        cancelled.push(id);
      },
    };
    let spy: jest.SpyInstance;
    let stub = false;
    beforeAll(() => {
      const accounts = app.get(PaymentAccountsService);
      const real = accounts.gatewayFor.bind(accounts);
      // O pedido nasce com o Pix de teste; a conferência do vencido fala com o gateway de mentira.
      spy = jest.spyOn(accounts, 'gatewayFor').mockImplementation(async (...args: unknown[]) => (stub ? gateway : real(args[0] as string)));
    });
    afterAll(() => spy.mockRestore());

    /** Pedido Pix com a cobrança "no Asaas", vencida há `ago` ms. */
    const stalePix = async (externalId: string, ago = 1000) => {
      stub = false;
      const res = await http().post(`/public/stores/${slug}/orders`).send(orderBody());
      expect(res.status).toBe(201);
      stub = true;
      await prisma.payment.updateMany({
        where: { order: { trackingCode: res.body.trackingCode } },
        data: { provider: 'asaas', externalId, expiresAt: new Date(Date.now() - ago) },
      });
      return res.body.trackingCode as string;
    };
    const track = async (code: string) => (await http().get(`/public/orders/${code}`)).body;

    it('cliente pagou e o aviso não chegou: o pedido entra como pago, sem cancelar a cobrança', async () => {
      charge = { paid: true };
      const code = await stalePix('pay_pago_sem_aviso');
      const t = await track(code);
      expect(t.status).toBe('PAID');
      expect(t.payment.status).toBe('PAID');
      expect(cancelled).not.toContain('pay_pago_sem_aviso');
      const pay = await prisma.payment.findFirstOrThrow({ where: { externalId: 'pay_pago_sem_aviso' } });
      expect(pay.feeCents).toBe(99);
    });

    it('não pagou: cancela a cobrança no Asaas e depois o pedido', async () => {
      charge = { paid: false };
      const code = await stalePix('pay_nao_pago');
      const t = await track(code);
      expect(t.status).toBe('CANCELLED');
      expect(t.payment.status).toBe('EXPIRED');
      expect(cancelled).toContain('pay_nao_pago');
    });

    it('pagou entre a consulta e o cancelamento: o pedido entra como pago', async () => {
      charge = { paid: false, payOnCancel: true };
      const code = await stalePix('pay_no_meio');
      expect((await track(code)).status).toBe('PAID');
    });

    it('Asaas fora do ar ou cartão em análise: espera; depois de 24 h sem resposta, cancela', async () => {
      charge = { paid: false, fail: true };
      const code = await stalePix('pay_asaas_fora');
      expect((await track(code)).status).toBe('AWAITING_PAYMENT');

      charge = { paid: false, pending: true };
      expect((await track(code)).status).toBe('AWAITING_PAYMENT');

      charge = { paid: false, cancelFails: true };
      expect((await track(code)).status).toBe('AWAITING_PAYMENT');

      // A rotina do minuto também espera.
      expect(await app.get(Orders).expireStale()).toBe(0);
      expect((await track(code)).status).toBe('AWAITING_PAYMENT');

      await prisma.payment.updateMany({ where: { externalId: 'pay_asaas_fora' }, data: { expiresAt: new Date(Date.now() - 25 * 3_600_000) } });
      charge = { paid: false, fail: true };
      expect((await track(code)).status).toBe('CANCELLED');
    });
  });

  it('código de acompanhamento errado não revela nada', async () => {
    expect((await http().get('/public/orders/naoexiste123')).status).toBe(404);
  });

  it('pedido repetido pelo checkout (resposta perdida, toque duplo) devolve o mesmo pedido e o mesmo Pix', async () => {
    const body = orderBody({ requestKey: 'checkout-repetido-0001' });
    const a = await http().post(`/public/stores/${slug}/orders`).send(body);
    const b = await http().post(`/public/stores/${slug}/orders`).send(body);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(b.body.trackingCode).toBe(a.body.trackingCode);
    expect(b.body.payment.pixCopyPaste).toBe(a.body.payment.pixCopyPaste);
    const together = await Promise.all([1, 2, 3].map(() => http().post(`/public/stores/${slug}/orders`).send(orderBody({ requestKey: 'checkout-junto-0002' }))));
    expect(together.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(new Set(together.map((r) => r.body.trackingCode)).size).toBe(1);
    // A chave vale para o mesmo telefone: outra pessoa com a mesma chave faz o próprio pedido.
    const other = await http().post(`/public/stores/${slug}/orders`).send(orderBody({ requestKey: 'checkout-repetido-0001', customer: { name: 'Outra Pessoa', phone: '(11) 91234-0000' } }));
    expect(other.status).toBe(201);
    expect(other.body.trackingCode).not.toBe(a.body.trackingCode);
  });

  it('painel: pedido segue o fluxo de status e o cliente acompanha', async () => {
    const created = await http().post(`/public/stores/${slug}/orders`).send(orderBody({ paymentMethod: 'CASH_ON_DELIVERY' }));
    const code = created.body.trackingCode;
    const board = await as(staffToken).get('/cardapio/orders/board');
    expect(board.status).toBe(200);
    const order = board.body.find((o: { trackingCode: string }) => o.trackingCode === code);
    expect(order.status).toBe('PAID');
    expect(order.items[0].options.length).toBe(2);
    expect(board.body.some((o: { status: string }) => o.status === 'AWAITING_PAYMENT')).toBe(false);

    const move = (to: string, who = staffToken) => as(who).patch(`/cardapio/orders/${order.id}/status`).send({ status: to });
    expect((await move('COMPLETED')).status).toBe(409);
    expect((await move('IN_PREPARATION')).status).toBe(200);
    expect((await move('OUT_FOR_DELIVERY')).status).toBe(200);
    expect((await http().get(`/public/orders/${code}`)).body.status).toBe('OUT_FOR_DELIVERY');
    expect((await move('COMPLETED')).status).toBe(200);
    expect((await move('IN_PREPARATION')).status).toBe(409);

    const history = (await http().get(`/public/orders/${code}`)).body.history.map((h: { status: string }) => h.status);
    expect(history).toEqual(['PAID', 'IN_PREPARATION', 'OUT_FOR_DELIVERY', 'COMPLETED']);
    const events = await prisma.domainEvent.findMany({ where: { tenantId, type: 'pedido.status' } });
    expect(events.length).toBe(3);
  });

  it('loja nova: capa, mais pedidos, nota média e dados para pedir de novo', async () => {
    // Imagem: link completo ou arquivo do próprio site (fotos da loja modelo); nada de javascript: ou espaços.
    expect((await owner().put('/cardapio/store').send({ coverUrl: '/vitrine/fornalha/capa.webp' })).status).toBe(200);
    expect((await owner().put('/cardapio/store').send({ coverUrl: 'javascript:alert(1)' })).status).toBe(400);
    expect((await owner().put('/cardapio/store').send({ coverUrl: '//evil.example/x.png' })).status).toBe(400);
    expect((await owner().put('/cardapio/store').send({ coverUrl: 'https://img.exemplo.com/capa.jpg' })).status).toBe(200);
    const menu = (await http().get(`/public/stores/${slug}`)).body;
    expect(menu.store.coverUrl).toBe('https://img.exemplo.com/capa.jpg');
    // Pedidos feitos acima: a pizza é o item mais pedido; menos de 3 avaliações não mostram nota.
    expect(menu.topProductIds[0]).toBe(ids.pizza);
    expect(menu.store.rating).toBeNull();

    const created = await http().post(`/public/stores/${slug}/orders`).send(orderBody({ paymentMethod: 'CASH_ON_DELIVERY' }));
    const track = (await http().get(`/public/orders/${created.body.trackingCode}`)).body;
    expect(track.items[0].productId).toBe(ids.pizza);
    expect(track.items[0].options.map((o: { optionId: string }) => o.optionId).sort()).toEqual([ids.catupiry, ids.bacon].sort());
  });

  it('preço de/por: loja mostra o riscado, pedido cobra a promoção e o DRE separa o desconto', async () => {
    const bad = await owner().patch(`/cardapio/products/${ids.pizza}`).send({ promoPriceCents: 4500 });
    expect(bad.status).toBe(400);
    const ends = new Date(Date.now() + 86_400_000).toISOString();
    expect((await owner().patch(`/cardapio/products/${ids.pizza}`).send({ promoPriceCents: 3990, promoEndsAt: ends })).status).toBe(200);

    const menu = (await http().get(`/public/stores/${slug}`)).body;
    const pizza = menu.categories[0].products.find((p: { id: string }) => p.id === ids.pizza);
    expect(pizza).toMatchObject({ priceCents: 3990, listPriceCents: 4500 });
    expect(pizza.promoPriceCents).toBeUndefined();

    // 2 pizzas com catupiry e bacon: (39,90 + 8 + 5) × 2 = 105,80; economia (45,00 − 39,90) × 2 = 10,20.
    const created = await http().post(`/public/stores/${slug}/orders`).send(orderBody({ paymentMethod: 'CASH_ON_DELIVERY' }));
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ subtotalCents: 10580, promoDiscountCents: 1020 });
    const order = await prisma.order.findUniqueOrThrow({ where: { trackingCode: created.body.trackingCode }, include: { items: true } });
    expect(order.items[0]).toMatchObject({ unitPriceCents: 5290, listUnitPriceCents: 5800 });

    await app.get(GestaoSyncService).processPending(tenantId);
    const entries: { externalKey: string; amountCents: number; status: string; memo: boolean; account: { code: string } }[] = await prisma.financialEntry.findMany({ where: { tenantId, externalKey: { startsWith: `order:${order.id}:` } }, include: { account: true } });
    const by = (k: string) => entries.find((e: { externalKey: string }) => e.externalKey === `order:${order.id}:${k}`);
    // Caixa: a venda é o que o cliente pagou. Preço cheio e desconto ficam só no DRE (memo).
    expect(by('sale')).toMatchObject({ amountCents: order.totalCents, memo: false });
    expect(by('gross')).toMatchObject({ amountCents: 1020, memo: true, account: { code: '1.2' } });
    expect(by('promo')).toMatchObject({ amountCents: 1020, status: 'OPEN', memo: true });
    expect(by('promo')!.account.code).toBe('2.4');
    const receivables = (await owner().get('/gestao/entries?type=RECEIVABLE')).body.items as { description: string; amountCents: number }[];
    expect(receivables.filter((e) => e.description.includes(`#${order.number}`)).map((e) => e.amountCents)).toEqual([order.totalCents]);
    const payables = (await owner().get('/gestao/entries?type=PAYABLE')).body.items as { description: string }[];
    expect(payables.some((e) => e.description.startsWith('Preço promocional'))).toBe(false);
    expect((await owner().post(`/gestao/entries/${(await prisma.financialEntry.findFirstOrThrow({ where: { externalKey: `order:${order.id}:promo` } })).id}/pay`).send({})).status).toBe(409);

    // Promoção vencida: volta o preço normal.
    await owner().patch(`/cardapio/products/${ids.pizza}`).send({ promoEndsAt: new Date(Date.now() - 1000).toISOString(), promoStartsAt: new Date(Date.now() - 86_400_000).toISOString() });
    const again = (await http().get(`/public/stores/${slug}`)).body.categories[0].products.find((p: { id: string }) => p.id === ids.pizza);
    expect(again).toMatchObject({ priceCents: 4500, listPriceCents: null });
    expect((await owner().patch(`/cardapio/products/${ids.pizza}`).send({ promoPriceCents: null, promoStartsAt: null, promoEndsAt: null })).status).toBe(200);
  });

  it('cupons: cadastro, prévia no carrinho, pedido com desconto, limite por cliente e DRE', async () => {
    expect((await as(staffToken).post('/cardapio/coupons').send({ code: 'X10', type: 'PERCENT', value: 1000 })).status).toBe(403);
    expect((await owner().post('/cardapio/coupons').send({ code: 'TUDO', type: 'PERCENT', value: 20_000 })).status).toBe(400);
    const created = await owner()
      .post('/cardapio/coupons')
      .send({ code: 'bemvindo10', type: 'PERCENT', value: 1000, maxDiscountCents: 1000, public: true, description: 'Para a primeira pizza' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ code: 'BEMVINDO10', maxUsesPerCustomer: 1 });
    expect((await owner().post('/cardapio/coupons').send({ code: 'BEMVINDO10', type: 'FIXED', value: 500 })).status).toBe(409);
    const frete = await owner().post('/cardapio/coupons').send({ code: 'FRETE', type: 'FREE_DELIVERY', value: 0, minOrderCents: 5000 });
    expect(frete.status).toBe(201);

    const menu = (await http().get(`/public/stores/${slug}`)).body;
    expect(menu.coupons).toEqual([expect.objectContaining({ code: 'BEMVINDO10', label: '10% off até R$ 10,00' })]);

    // 2 pizzas com catupiry e bacon = 116,00; 10% seria 11,60, mas o teto é 10,00. Entrega 6,00.
    const quote = await http().post(`/public/stores/${slug}/quote`).send({ ...orderBody(), zoneId: ids.centro, couponCode: ' bemvindo10 ', customer: undefined, address: undefined });
    expect(quote.status).toBe(200);
    expect(quote.body).toMatchObject({ subtotalCents: 11600, deliveryFeeCents: 600, discountCents: 1000, totalCents: 11200, coupon: { code: 'BEMVINDO10' } });
    expect((await http().post(`/public/stores/${slug}/quote`).send({ type: 'DELIVERY', items: orderBody().items, couponCode: 'NAOEXISTE' })).status).toBe(400);

    // Entrega grátis antes de escolher o bairro: ainda sem taxa; depois, desconta a taxa.
    const noZone = (await http().post(`/public/stores/${slug}/quote`).send({ type: 'DELIVERY', items: orderBody().items, couponCode: 'FRETE' })).body;
    expect(noZone).toMatchObject({ zonePending: true, deliveryFeeCents: 0, discountCents: 0 });
    const withZone = (await http().post(`/public/stores/${slug}/quote`).send({ type: 'DELIVERY', zoneId: ids.centro, items: orderBody().items, couponCode: 'FRETE' })).body;
    expect(withZone).toMatchObject({ deliveryFeeCents: 600, discountCents: 600, totalCents: 11600 });

    const phone = '(11) 91111-2222';
    const order = await http()
      .post(`/public/stores/${slug}/orders`)
      .send(orderBody({ paymentMethod: 'CASH_ON_DELIVERY', couponCode: 'BEMVINDO10', customer: { name: 'Ana', phone } }));
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ discountCents: 1000, couponCode: 'BEMVINDO10', totalCents: 11200 });

    const again = await http()
      .post(`/public/stores/${slug}/orders`)
      .send(orderBody({ paymentMethod: 'CASH_ON_DELIVERY', couponCode: 'BEMVINDO10', customer: { name: 'Ana', phone } }));
    expect(again.status).toBe(400);
    expect(again.body.message).toContain('já usou');

    const row = await prisma.order.findUniqueOrThrow({ where: { trackingCode: order.body.trackingCode } });
    await app.get(GestaoSyncService).processPending(tenantId);
    const entries: { externalKey: string; amountCents: number; account: { code: string } }[] = await prisma.financialEntry.findMany({
      where: { tenantId, externalKey: { startsWith: `order:${row.id}:` } },
      include: { account: true },
    });
    const by = (k: string) => entries.find((e) => e.externalKey === `order:${row.id}:${k}`);
    expect(by('sale')).toMatchObject({ amountCents: 11200 });
    expect(by('gross')).toMatchObject({ amountCents: 1000 });
    expect(by('coupon')).toMatchObject({ amountCents: 1000, account: { code: '2.4' } });

    const list = (await owner().get('/cardapio/coupons')).body;
    expect(list.find((c: { code: string }) => c.code === 'BEMVINDO10')).toMatchObject({ uses: 1, discountGivenCents: 1000, salesCents: 11200 });

    // Cupom de produto: desconto só sobre a pizza; sem ela no carrinho, explica.
    const refri = (await owner().post('/cardapio/products').send({ categoryId: ids.cat, name: 'Refri lata', priceCents: 600 })).body.id;
    expect((await owner().post('/cardapio/coupons').send({ code: 'PIZZA20', type: 'PERCENT', value: 2000, productIds: [crypto.randomUUID()] })).status).toBe(400);
    const pz = await owner().post('/cardapio/coupons').send({ code: 'PIZZA20', type: 'PERCENT', value: 2000, productIds: [ids.pizza], public: true });
    expect(pz.status).toBe(201);
    expect((await http().get(`/public/stores/${slug}`)).body.coupons.find((c: { code: string }) => c.code === 'PIZZA20').label).toBe('20% off em Calabresa');
    const mix = [
      { productId: ids.pizza, quantity: 1, optionIds: [ids.tradicional] },
      { productId: refri, quantity: 2 },
    ];
    const pq = (await http().post(`/public/stores/${slug}/quote`).send({ type: 'DELIVERY', zoneId: ids.centro, items: mix, couponCode: 'PIZZA20' })).body;
    expect(pq).toMatchObject({ subtotalCents: 5700, discountCents: 900 });
    const onlyRefri = await http().post(`/public/stores/${slug}/quote`).send({ type: 'DELIVERY', zoneId: ids.centro, items: [{ productId: refri, quantity: 5 }], couponCode: 'PIZZA20' });
    expect(onlyRefri.body.message).toBe('Este cupom vale só para Calabresa. Coloque no carrinho para usar.');
    await owner().delete(`/cardapio/products/${refri}`);

    // Impulso Restora360 (criado pela equipe no cadastro do restaurante): sem código, entra sozinho,
    // soma com o cupom do restaurante, e o restaurante não mexe nem paga.
    const staff = as(adminToken);
    const d360 = await staff.post('/cardapio/coupons').send({ type: 'FIXED', value: 800, productIds: [ids.pizza], maxUsesPerCustomer: null });
    expect(d360.status).toBe(201);
    expect(d360.body).toMatchObject({ fundedBy: 'PLATFORM', public: false });
    expect(d360.body.code).toMatch(/^IMPULSO-/);
    expect((await owner().post('/cardapio/coupons').send({ type: 'FIXED', value: 800 })).status).toBe(400);
    expect((await owner().patch(`/cardapio/coupons/${d360.body.id}`).send({ active: false })).status).toBe(403);
    expect((await owner().delete(`/cardapio/coupons/${d360.body.id}`)).status).toBe(403);

    const offers = (await http().get(`/public/stores/${slug}`)).body;
    expect(offers.offers).toEqual([expect.objectContaining({ label: 'R$ 8,00 off em Calabresa', productIds: [ids.pizza] })]);
    expect(offers.coupons.map((c: { code: string }) => c.code)).not.toContain(d360.body.code);
    const auto = (await http().post(`/public/stores/${slug}/quote`).send({ type: 'DELIVERY', zoneId: ids.centro, items: orderBody().items })).body;
    expect(auto).toMatchObject({ discountCents: 0, platformDiscountCents: 800, totalCents: 11600 + 600 - 800 });
    expect((await http().post(`/public/stores/${slug}/quote`).send({ type: 'DELIVERY', items: orderBody().items, couponCode: d360.body.code })).status).toBe(400);

    // Cupom do restaurante (10% até R$ 10) + impulso (R$ 8) no mesmo pedido.
    const boosted = await http()
      .post(`/public/stores/${slug}/orders`)
      .send(orderBody({ paymentMethod: 'CASH_ON_DELIVERY', couponCode: 'BEMVINDO10', customer: { name: 'Bia', phone: '(11) 93333-4444' } }));
    expect(boosted.status).toBe(201);
    expect(boosted.body).toMatchObject({ discountCents: 1000, platformDiscountCents: 800, totalCents: 11600 + 600 - 1000 - 800 });
    const bRow = await prisma.order.findUniqueOrThrow({ where: { trackingCode: boosted.body.trackingCode } });
    await app.get(GestaoSyncService).processPending(tenantId);
    const bEntries: { externalKey: string; amountCents: number; type: string; status: string; counterparty: string | null; account: { code: string } }[] =
      await prisma.financialEntry.findMany({ where: { tenantId, externalKey: { startsWith: `order:${bRow.id}:` } }, include: { account: true } });
    const bBy = (k: string) => bEntries.find((e) => e.externalKey === `order:${bRow.id}:${k}`);
    expect(bBy('sale')).toMatchObject({ amountCents: bRow.totalCents });
    expect(bBy('gross')).toMatchObject({ amountCents: 1000 });
    expect(bBy('coupon')).toMatchObject({ amountCents: 1000, account: { code: '2.4' } });
    expect(bBy('coupon360')).toMatchObject({ type: 'RECEIVABLE', amountCents: 800, status: 'OPEN', counterparty: 'Restora360', account: { code: '1.2' } });
    const boostRow = (await owner().get('/cardapio/coupons')).body.find((c: { id: string }) => c.id === d360.body.id);
    expect(boostRow).toMatchObject({ uses: 1, discountGivenCents: 800 });
    expect((await staff.delete(`/cardapio/coupons/${d360.body.id}`)).body).toEqual({ deleted: false, deactivated: true });

    // Cupom já usado não é apagado, só desativado; o que nunca foi usado some.
    expect((await owner().delete(`/cardapio/coupons/${created.body.id}`)).body).toEqual({ deleted: false, deactivated: true });
    expect((await owner().delete(`/cardapio/coupons/${frete.body.id}`)).body).toEqual({ deleted: true, deactivated: false });
    const off = await http().post(`/public/stores/${slug}/quote`).send({ type: 'DELIVERY', zoneId: ids.centro, items: orderBody().items, couponCode: 'BEMVINDO10' });
    expect(off.body.message).toContain('não está mais valendo');
  });

  it('cupom com limite de uso: pedidos enviados ao mesmo tempo não passam do limite', async () => {
    expect((await owner().post('/cardapio/coupons').send({ code: 'UNICO15', type: 'FIXED', value: 1500, maxUses: 1, maxUsesPerCustomer: null })).status).toBe(201);
    const body = (i: number) =>
      orderBody({ type: 'PICKUP', address: undefined, paymentMethod: 'CASH_ON_DELIVERY', couponCode: 'UNICO15', customer: { name: `Cliente ${i}`, phone: `(11) 97000-000${i}` }, items: [{ productId: ids.pizza, quantity: 1, optionIds: [ids.tradicional] }] });
    const all = await Promise.all([1, 2, 3, 4, 5].map((i) => http().post(`/public/stores/${slug}/orders`).send(body(i))));
    const ok = all.filter((r) => r.status === 201);
    expect(ok).toHaveLength(1);
    for (const r of all.filter((x) => x.status !== 201)) {
      expect(r.status).toBe(409);
      expect(r.body.message).toContain('limite de uso');
    }
    const coupon = await prisma.coupon.findFirstOrThrow({ where: { code: 'UNICO15' } });
    expect(await prisma.order.count({ where: { couponId: coupon.id } })).toBe(1);
  });

  it('campanhas da rede: banner da Restora360 em todas as lojas, cupom com custo dividido e saída só do que custa', async () => {
    const staff = as(adminToken);
    const suffix = crypto.randomUUID().slice(0, 6).toUpperCase();
    const code = `REDE${suffix}`;
    const img = 'https://cdn.delivery360.test/banner.png';
    expect((await owner().post('/admin/campaigns').send({ title: 'X', imageUrl: img })).status).toBe(403);

    const network = await staff.post('/admin/campaigns').send({ title: 'Peça pela Restora360', subtitle: 'Seu delivery favorito', imageUrl: img });
    expect(network.status).toBe(201);
    expect(network.body).toMatchObject({ couponCode: null, tenantIds: [], platformShareBps: 10000 });
    // Código igual ao cupom próprio da loja participante é recusado.
    expect((await staff.post('/admin/campaigns').send({ title: 'Choque', imageUrl: img, tenantIds: [tenantId], couponCode: 'PIZZA20', value: 1000 })).status).toBe(409);
    const store = await staff.post('/admin/campaigns').send({
      title: 'Semana da pizza',
      imageUrl: img,
      tenantIds: [tenantId],
      couponCode: code.toLowerCase(),
      type: 'PERCENT',
      value: 2000,
      maxDiscountCents: 3000,
      platformShareBps: 5000,
    });
    expect(store.status).toBe(201);
    expect(store.body).toMatchObject({ couponCode: code, platformShareBps: 5000 });
    // O restaurante não cria cupom com o código da campanha.
    expect((await owner().post('/cardapio/coupons').send({ code, type: 'FIXED', value: 500 })).status).toBe(409);

    const banners = (await http().get(`/public/stores/${slug}`)).body.banners.filter((b: { id: string }) => [network.body.id, store.body.id].includes(b.id));
    expect(banners).toEqual([
      expect.objectContaining({ id: network.body.id, network: true, couponCode: null }),
      expect.objectContaining({ id: store.body.id, network: false, couponCode: code, label: '20% off até R$ 30,00' }),
    ]);

    // 2 pizzas = 116,00; 20% = 23,20 (metade da Restora360, metade do restaurante).
    const q = (await http().post(`/public/stores/${slug}/quote`).send({ type: 'DELIVERY', zoneId: ids.centro, items: orderBody().items, couponCode: code })).body;
    expect(q).toMatchObject({ discountCents: 2320, platformDiscountCents: 0, totalCents: 11600 + 600 - 2320, coupon: { code } });
    const order = await http()
      .post(`/public/stores/${slug}/orders`)
      .send(orderBody({ paymentMethod: 'CASH_ON_DELIVERY', couponCode: code, customer: { name: 'Caio', phone: '(11) 95555-6666' } }));
    expect(order.status).toBe(201);
    const row = await prisma.order.findUniqueOrThrow({ where: { trackingCode: order.body.trackingCode } });
    expect(row).toMatchObject({ campaignId: store.body.id, couponId: null, couponFundedBy: 'MIXED', discountCents: 2320, couponPlatformCents: 1160 });

    await app.get(GestaoSyncService).processPending(tenantId);
    const entries: { externalKey: string; amountCents: number; counterparty: string | null; account: { code: string } }[] = await prisma.financialEntry.findMany({
      where: { tenantId, externalKey: { startsWith: `order:${row.id}:` } },
      include: { account: true },
    });
    const by = (k: string) => entries.find((e) => e.externalKey === `order:${row.id}:${k}`);
    expect(by('sale')).toMatchObject({ amountCents: row.totalCents });
    expect(by('gross')).toMatchObject({ amountCents: 1160 });
    expect(by('coupon')).toMatchObject({ amountCents: 1160, account: { code: '2.4' } });
    expect(by('coupon360')).toMatchObject({ amountCents: 1160, counterparty: 'Restora360', account: { code: '1.2' } });

    // Painel do restaurante: vê as campanhas; só pode sair da que custa para ele.
    const mine = (await owner().get('/cardapio/campaigns')).body;
    expect(mine.find((c: { id: string }) => c.id === network.body.id)).toMatchObject({ participating: true, canOptOut: false });
    expect(mine.find((c: { id: string }) => c.id === store.body.id)).toMatchObject({ participating: true, canOptOut: true, platformShareBps: 5000 });
    expect((await owner().put(`/cardapio/campaigns/${network.body.id}/participation`).send({ participating: false })).status).toBe(403);
    expect((await as(staffToken).put(`/cardapio/campaigns/${store.body.id}/participation`).send({ participating: false })).status).toBe(403);
    expect((await owner().put(`/cardapio/campaigns/${store.body.id}/participation`).send({ participating: false })).body).toEqual({ participating: false });
    const after = (await http().get(`/public/stores/${slug}`)).body.banners.map((b: { id: string }) => b.id);
    expect(after).toContain(network.body.id);
    expect(after).not.toContain(store.body.id);
    expect((await http().post(`/public/stores/${slug}/quote`).send({ type: 'DELIVERY', items: orderBody().items, couponCode: code })).status).toBe(400);
    expect((await owner().put(`/cardapio/campaigns/${store.body.id}/participation`).send({ participating: true })).status).toBe(200);

    const list = (await staff.get('/admin/campaigns')).body;
    expect(list.campaigns.find((c: { id: string }) => c.id === store.body.id)).toMatchObject({ uses: 1, discountGivenCents: 2320, platformCostCents: 1160 });
    expect(list.tenants).toEqual(expect.arrayContaining([expect.objectContaining({ id: tenantId })]));

    expect((await staff.delete(`/admin/campaigns/${store.body.id}`)).body).toEqual({ deleted: false, deactivated: true });
    expect((await staff.delete(`/admin/campaigns/${network.body.id}`)).body).toEqual({ deleted: true, deactivated: false });
    await prisma.campaign.deleteMany({ where: { id: store.body.id } });
  });

  it('preparos: blend do hambúrguer dá o custo por unidade e a ficha técnica do lanche acompanha', async () => {
    const blend = {
      name: 'Hambúrguer da casa',
      yieldQty: 100,
      yieldLabel: 'hambúrguer de 100 g',
      inputs: [
        { name: 'Coxão duro', qty: 6, unit: 'KG', priceCents: 4299 },
        { name: 'Ponta de peito', qty: 4, unit: 'KG', priceCents: 3799 },
      ],
    };
    expect((await as(staffToken).post('/cardapio/preparos').send(blend)).status).toBe(403);
    expect((await owner().post('/cardapio/preparos').send({ ...blend, yieldQty: 0 })).status).toBe(400);
    const prep = await owner().post('/cardapio/preparos').send(blend);
    expect(prep.status).toBe(201);
    expect(prep.body.unitCostCents).toBe(410);

    const cat = (await owner().post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
    const lanche = await owner()
      .post('/cardapio/products')
      .send({
        categoryId: cat,
        name: 'X-Duplo',
        priceCents: 3500,
        // o custo enviado é ignorado: vale o do preparo (2 × R$ 4,10)
        costItems: [{ name: 'Hambúrguer da casa', kind: 'INGREDIENT', costCents: 1, prepId: prep.body.id, prepQty: 2 }, { name: 'Pão', kind: 'INGREDIENT', costCents: 150 }],
      });
    expect(lanche.status).toBe(201);
    expect(lanche.body.costItems[0]).toMatchObject({ costCents: 820, prepId: prep.body.id, prepQty: 2 });

    // carne subiu: o lanche acompanha
    const caro = { ...blend, inputs: [{ ...blend.inputs[0], priceCents: 5000 }, blend.inputs[1]] };
    expect((await owner().put(`/cardapio/preparos/${prep.body.id}`).send(caro)).body.unitCostCents).toBe(452);
    const list = (await owner().get('/cardapio/preparos')).body;
    expect(list.find((p: { id: string }) => p.id === prep.body.id).usedBy).toBe(1);
    let saved = await prisma.product.findUnique({ where: { id: lanche.body.id } });
    expect((saved!.costItems as { costCents: number }[])[0].costCents).toBe(904);

    // apagar o preparo: o lanche fica com o último custo, como item comum
    expect((await owner().delete(`/cardapio/preparos/${prep.body.id}`)).status).toBe(204);
    saved = await prisma.product.findUnique({ where: { id: lanche.body.id } });
    expect((saved!.costItems as { costCents: number; prepId?: string }[])[0]).toEqual({ name: 'Hambúrguer da casa', kind: 'INGREDIENT', costCents: 904 });
  });

  it('combos: cria com produtos do cardápio e item só do combo, loja mostra a economia, pedido e CMV', async () => {
    const combosCat = (await owner().post('/cardapio/categories').send({ name: 'Combos' })).body.id;
    const coca = (await owner().post('/cardapio/products').send({ categoryId: ids.cat, name: 'Coca 2L', priceCents: 1400, costItems: [{ name: 'Coca', kind: 'INGREDIENT', costCents: 700 }] })).body.id;
    const guarana = (await owner().post('/cardapio/products').send({ categoryId: ids.cat, name: 'Guaraná 2L', priceCents: 1200 })).body.id;
    await owner().patch(`/cardapio/products/${ids.pizza}`).send({ costItems: [{ name: 'Massa e recheio', kind: 'INGREDIENT', costCents: 1500 }] });

    expect((await as(staffToken).post('/cardapio/combos').send({ categoryId: combosCat, name: 'X', priceCents: 100, steps: [] })).status).toBe(403);
    const bad = await owner().post('/cardapio/combos').send({ categoryId: combosCat, name: 'X', priceCents: 100, steps: [{ name: 'Pizza', minSelect: 2, maxSelect: 2, options: [{ productId: ids.pizza }] }] });
    expect(bad.status).toBe(400);

    const created = await owner()
      .post('/cardapio/combos')
      .send({
        categoryId: combosCat,
        name: 'Combo Família',
        priceCents: 5200,
        steps: [
          { name: 'Escolha a pizza', minSelect: 1, maxSelect: 1, options: [{ productId: ids.pizza }] },
          { name: 'Bebida', minSelect: 1, maxSelect: 1, options: [{ productId: coca }, { productId: guarana }] },
          { name: 'Sobremesa', minSelect: 1, maxSelect: 1, options: [{ name: 'Brownie da casa', costCents: 300 }] },
        ],
      });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ isCombo: true, name: 'Combo Família' });
    const [pizzaStep, drinkStep, dessertStep] = created.body.optionGroups;
    expect(drinkStep.options.map((o: { name: string }) => o.name)).toEqual(['Coca 2L', 'Guaraná 2L']);

    // Combo dentro de combo é recusado.
    const nested = await owner().post('/cardapio/combos').send({ categoryId: combosCat, name: 'Y', priceCents: 100, steps: [{ name: 'Combo', minSelect: 1, maxSelect: 1, options: [{ productId: created.body.id }] }] });
    expect(nested.status).toBe(400);

    // Combo novo não pode "pegar" etapa ou opção de outro combo (nem de outro restaurante) pelo id.
    const stolenStep = await owner().post('/cardapio/combos').send({ categoryId: combosCat, name: 'Z', priceCents: 100, steps: [{ id: drinkStep.id, name: 'Roubada', minSelect: 1, maxSelect: 1, options: [{ name: 'Nada' }] }] });
    expect(stolenStep.status).toBe(400);
    const stolenOption = await owner().post('/cardapio/combos').send({ categoryId: combosCat, name: 'Z', priceCents: 100, steps: [{ name: 'Etapa', minSelect: 1, maxSelect: 1, options: [{ id: drinkStep.options[0].id, name: 'Preço novo', priceCents: 1 }] }] });
    expect(stolenOption.status).toBe(400);
    const untouched = await prisma.optionGroup.findUniqueOrThrow({ where: { id: drinkStep.id }, include: { options: true } });
    expect(untouched.name).toBe('Bebida');
    expect(untouched.options).toHaveLength(2);
    // Opção de uma etapa mandada em outra etapa do mesmo combo: recusada (seria apagada da etapa de origem).
    const moved = await owner().put(`/cardapio/combos/${created.body.id}`).send({ categoryId: combosCat, name: 'Combo Família', priceCents: 5200, steps: [{ id: dessertStep.id, name: 'Sobremesa', minSelect: 1, maxSelect: 1, options: [{ id: drinkStep.options[0].id, name: 'Movida' }] }] });
    expect(moved.status).toBe(400);
    expect((await prisma.option.findUniqueOrThrow({ where: { id: drinkStep.options[0].id } })).groupId).toBe(drinkStep.id);

    // Loja: separado sairia pizza 45,00 + guaraná 12,00 (o mais barato) = 57,00 > 52,00.
    let menu = (await http().get(`/public/stores/${slug}`)).body;
    const combo = menu.categories.flatMap((c: { products: unknown[] }) => c.products).find((p: { id: string }) => p.id === created.body.id);
    expect(combo).toMatchObject({ isCombo: true, priceCents: 5200, comboSeparateCents: 5700 });
    expect(combo.costItems).toBeUndefined();
    expect(combo.optionGroups[1].options[0]).toMatchObject({ productId: coca, available: true });
    // Peça também: com ficha técnica e sem escolha obrigatória, a Coca vem antes do Guaraná (sem ficha).
    expect(menu.upsellProductIds.indexOf(coca)).toBeLessThan(menu.upsellProductIds.indexOf(guarana));
    expect(menu.upsellProductIds).not.toContain(created.body.id);

    // Produto esgotado some do combo (fica indisponível na etapa).
    await owner().patch(`/cardapio/products/${coca}/available`).send({ available: false });
    menu = (await http().get(`/public/stores/${slug}`)).body;
    const again = menu.categories.flatMap((c: { products: unknown[] }) => c.products).find((p: { id: string }) => p.id === created.body.id);
    expect(again.optionGroups[1].options[0]).toMatchObject({ available: false });
    const sold = await http()
      .post(`/public/stores/${slug}/orders`)
      .send(orderBody({ paymentMethod: 'CASH_ON_DELIVERY', items: [{ productId: created.body.id, quantity: 1, optionIds: [pizzaStep.options[0].id, drinkStep.options[0].id, dessertStep.options[0].id] }] }));
    expect(sold.status).toBe(400);
    await owner().patch(`/cardapio/products/${coca}/available`).send({ available: true });

    const order = await http()
      .post(`/public/stores/${slug}/orders`)
      .send(orderBody({ paymentMethod: 'CASH_ON_DELIVERY', items: [{ productId: created.body.id, quantity: 2, optionIds: [pizzaStep.options[0].id, drinkStep.options[0].id, dessertStep.options[0].id] }] }));
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalCents: 10400 });
    expect(order.body.items[0].options.map((o: { name: string }) => o.name)).toEqual([pizzaStep.options[0].name, 'Coca 2L', 'Brownie da casa']);
    const row = await prisma.order.findUniqueOrThrow({ where: { trackingCode: order.body.trackingCode }, include: { items: true } });
    // CMV teórico: pizza 15,00 + coca 7,00 + brownie 3,00.
    expect(row.items[0].unitCostCents).toBe(2500);

    // Edição mantém os ids das opções que ficaram e tira o guaraná.
    const edited = await owner()
      .put(`/cardapio/combos/${created.body.id}`)
      .send({
        categoryId: combosCat,
        name: 'Combo Família',
        priceCents: 4990,
        steps: [
          { id: pizzaStep.id, name: 'Escolha a pizza', minSelect: 1, maxSelect: 1, options: [{ id: pizzaStep.options[0].id, productId: ids.pizza }] },
          { id: drinkStep.id, name: 'Bebida', minSelect: 1, maxSelect: 1, options: [{ id: drinkStep.options[0].id, productId: coca }] },
        ],
      });
    expect(edited.status).toBe(200);
    expect(edited.body.priceCents).toBe(4990);
    expect(edited.body.optionGroups).toHaveLength(2);
    expect(edited.body.optionGroups[1].options).toEqual([expect.objectContaining({ id: drinkStep.options[0].id, linkedProductId: coca })]);

    await owner().delete(`/cardapio/products/${created.body.id}`);
    await owner().delete(`/cardapio/products/${coca}`);
    await owner().delete(`/cardapio/products/${guarana}`);
    await owner().patch(`/cardapio/products/${ids.pizza}`).send({ costItems: [] });
  });

  it('Pix pelo Asaas: dono conecta a conta, cliente paga com CPF e o webhook confirma sozinho', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { PaymentAccountsService } = require('../src/payments/payment-accounts.service');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { OrdersService } = require('../src/cardapio/orders.service');
    process.env.PUBLIC_API_URL = 'https://loja.delivery360.test/api/';

    // Asaas de mentira (a API real não é chamada nos testes).
    const calls: { method: string; path: string; body?: Record<string, unknown>; key: string }[] = [];
    const paidCharges = new Set<string>();
    let qrDown = false;
    let n = 0;
    const accounts = app.get(PaymentAccountsService);
    accounts.fetchImpl = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
      const path = url.replace(/^https:\/\/[^/]+\/v3/, '');
      const body = init.body ? JSON.parse(init.body) : undefined;
      calls.push({ method: init.method, path, body, key: init.headers.access_token });
      const reply = (status: number, json: unknown) => ({ ok: status < 300, status, text: async () => JSON.stringify(json) });
      if (init.headers.access_token.startsWith('$aact_ruim')) return reply(401, {});
      if (path === '/myAccount/commercialInfo/') return reply(200, { name: 'Bella Napoli LTDA', tradingName: 'Pizzaria Bella Napoli' });
      if (path.startsWith('/pix/addressKeys')) return reply(200, { data: init.headers.access_token.startsWith('$aact_sem_pix') ? [] : [{ id: 'chave_1', type: 'EVP', status: 'ACTIVE' }] });
      if (path.endsWith('/pixQrCode') && qrDown) return reply(400, { errors: [{ description: 'Não existe chave Pix cadastrada.' }] });
      if (init.method === 'POST' && path === '/webhooks') return reply(200, { id: `wh_${++n}` });
      if (init.method === 'PUT' && path.startsWith('/webhooks/')) return reply(200, { id: path.split('/')[2] });
      if (init.method === 'DELETE') return reply(200, { deleted: true });
      if (path.startsWith('/customers?')) return reply(200, { data: [] });
      if (init.method === 'POST' && path === '/customers') return reply(200, { id: `cus_${++n}` });
      if (init.method === 'POST' && path === '/payments') { const id = `pay_${++n}`; return reply(200, { id, status: 'PENDING', value: body.value, billingType: 'PIX', invoiceUrl: `https://sandbox.asaas.com/i/${id}` }); }
      if (path.endsWith('/pixQrCode')) return reply(200, { encodedImage: 'iVBORw0KGgo=', payload: `00020126pix${path}` });
      if (init.method === 'GET' && /^\/payments\/[^/]+$/.test(path)) {
        const id = path.split('/')[2];
        return reply(200, { id, status: paidCharges.has(id) ? 'RECEIVED' : 'PENDING', value: 5, netValue: 5 });
      }
      return reply(404, { errors: [{ description: 'rota desconhecida' }] });
    };
    const key = '$aact_FALSA_SO_PARA_TESTE_0000000000000000000000ZTk1';

    expect((await owner().get('/cardapio/payments/account')).body).toMatchObject({ connected: false, testPixAvailable: true, webhookUrlConfigured: true });
    expect((await as(staffToken).put('/cardapio/payments/account/asaas').send({ apiKey: key, sandbox: true })).status).toBe(403);
    const bad = await owner().put('/cardapio/payments/account/asaas').send({ apiKey: '$aact_ruim_0000000000000000000000', sandbox: true });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toContain('Chave da API do Asaas inválida');

    // Conta sem chave Pix ativa: não conecta (o cliente ficaria sem QR Code).
    const noPix = await owner().put('/cardapio/payments/account/asaas').send({ apiKey: '$aact_sem_pix_000000000000000000000', sandbox: true });
    expect(noPix.status).toBe(400);
    expect(noPix.body.message).toContain('não tem chave Pix ativa');
    expect(await prisma.paymentAccount.findUnique({ where: { tenantId } })).toBeNull();
    expect(calls.some((c) => c.method === 'POST' && c.path === '/webhooks')).toBe(false);

    const connected = await owner().put('/cardapio/payments/account/asaas').send({ apiKey: key, sandbox: true });
    expect(connected.status).toBe(200);
    expect(connected.body).toMatchObject({ connected: true, provider: 'asaas', sandbox: true, apiKeyLast4: 'ZTk1', accountName: 'Pizzaria Bella Napoli', webhookActive: true });
    expect(JSON.stringify(connected.body)).not.toContain(key);
    const hook = calls.find((c) => c.method === 'POST' && c.path === '/webhooks')!;
    expect(hook.body).toMatchObject({ url: `https://loja.delivery360.test/api/public/webhooks/asaas/${tenantId}`, email: 'dono@bella.test', events: expect.arrayContaining(['PAYMENT_RECEIVED', 'PAYMENT_CONFIRMED', 'PAYMENT_REFUNDED', 'PAYMENT_CHARGEBACK_REQUESTED']) });
    const stored = await prisma.paymentAccount.findUniqueOrThrow({ where: { tenantId } });
    expect(stored.apiKeyEncrypted).not.toContain('FALSA');
    expect(stored.webhookToken).toBe(hook.body!.authToken);

    const menu = (await http().get(`/public/stores/${slug}`)).body;
    expect(menu.store).toMatchObject({ pixNeedsDocument: true, paymentMethods: expect.arrayContaining(['PIX']) });

    const phone = '(11) 97777-0000';
    const noDoc = await http().post(`/public/stores/${slug}/orders`).send(orderBody({ customer: { name: 'Lia', phone } }));
    expect(noDoc.status).toBe(400);
    expect(noDoc.body.message).toContain('CPF');
    expect((await http().post(`/public/stores/${slug}/orders`).send(orderBody({ customer: { name: 'Lia', phone, document: '529.982.247-24' } }))).status).toBe(400);
    const order = await http().post(`/public/stores/${slug}/orders`).send(orderBody({ customer: { name: 'Lia', phone, document: '529.982.247-25' } }));
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ status: 'AWAITING_PAYMENT', payment: { status: 'PENDING', pixQrImage: 'iVBORw0KGgo=', canSimulate: false } });
    expect(order.body.payment.pixCopyPaste).toMatch(/^00020126pix/);
    const pay = await prisma.payment.findFirstOrThrow({ where: { order: { trackingCode: order.body.trackingCode } } });
    expect(pay).toMatchObject({ provider: 'asaas' });
    expect(calls.find((c) => c.method === 'POST' && c.path === '/payments')!.body).toMatchObject({ billingType: 'PIX', value: order.body.totalCents / 100 });
    expect((await http().post(`/public/orders/${order.body.trackingCode}/simulate-payment`)).status).toBe(404);

    // Webhook: só com o token desta conta.
    const event = { event: 'PAYMENT_RECEIVED', payment: { id: pay.externalId, value: order.body.totalCents / 100, netValue: order.body.totalCents / 100 - 0.99 } };
    const hookUrl = `/public/webhooks/asaas/${tenantId}`;
    expect((await http().post(hookUrl).send(event)).status).toBe(401);
    expect((await http().post(hookUrl).set('asaas-access-token', 'x'.repeat(43)).send(event)).status).toBe(401);
    expect((await http().post(`/public/webhooks/asaas/${crypto.randomUUID()}`).set('asaas-access-token', stored.webhookToken).send(event)).status).toBe(401);
    expect((await http().post(hookUrl).set('asaas-access-token', stored.webhookToken).send(event)).status).toBe(200);
    expect((await http().post(hookUrl).set('asaas-access-token', stored.webhookToken).send({ ...event, event: 'PAYMENT_CONFIRMED' })).status).toBe(200);
    expect((await http().get(`/public/orders/${order.body.trackingCode}`)).body).toMatchObject({ status: 'PAID', payment: { status: 'PAID', pixQrImage: null } });
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: pay.id } })).toMatchObject({ status: 'PAID', feeCents: 99 });
    expect(await prisma.customer.findFirstOrThrow({ where: { tenantId, phone: '11977770000' } })).toMatchObject({ document: '52998224725' });

    // Gorjeta: gerar um Pix novo cancela o anterior no Asaas (senão o cliente ainda poderia pagar o antigo).
    const paidId = pay.orderId;
    const courier = await prisma.courier.create({ data: { tenantId, name: 'Beto', phone: '11900000000', accessToken: `tk-${crypto.randomUUID()}` } });
    await prisma.deliveryAttempt.create({ data: { tenantId, orderId: paidId, courierId: courier.id, outcome: 'DELIVERED', courierName: 'Beto' } });
    await prisma.order.update({ where: { id: paidId }, data: { status: 'COMPLETED', deliveredAt: new Date() } });
    const tip1 = await http().post(`/public/orders/${order.body.trackingCode}/tip`).send({ amountCents: 500 });
    expect(tip1.status).toBe(200);
    const firstTip = await prisma.tip.findUniqueOrThrow({ where: { orderId: paidId } });
    expect((await http().post(`/public/orders/${order.body.trackingCode}/tip`).send({ amountCents: 800 })).status).toBe(200);
    expect(calls).toContainEqual(expect.objectContaining({ method: 'DELETE', path: `/payments/${firstTip.externalId}` }));
    expect(await prisma.tip.findUniqueOrThrow({ where: { orderId: paidId } })).toMatchObject({ amountCents: 800, status: 'PENDING' });
    // O Pix de R$ 8 já foi pago no Asaas (o aviso ainda não chegou): pedir outro dá a baixa nele em vez de trocar o registro.
    const secondTip = await prisma.tip.findUniqueOrThrow({ where: { orderId: paidId } });
    paidCharges.add(secondTip.externalId!);
    const again = await http().post(`/public/orders/${order.body.trackingCode}/tip`).send({ amountCents: 1000 });
    expect(again.status).toBe(409);
    expect(await prisma.tip.findUniqueOrThrow({ where: { orderId: paidId } })).toMatchObject({ externalId: secondTip.externalId, amountCents: 800, status: 'PAID' });

    // Pix que saiu sem QR (chave Pix sumiu no Asaas): mostra a fatura e, ao atualizar a página, busca o QR de novo.
    qrDown = true;
    const noQr = await http().post(`/public/stores/${slug}/orders`).send(orderBody({ customer: { name: 'Lia', phone, document: '52998224725' } }));
    expect(noQr.status).toBe(201);
    expect(noQr.body.payment).toMatchObject({ status: 'PENDING', pixCopyPaste: null });
    qrDown = false;
    app.get(OrdersService).pixRefillAt.clear(); // a página tenta no máximo a cada 20 s
    const refilled = (await http().get(`/public/orders/${noQr.body.trackingCode}`)).body;
    expect(refilled.payment.pixCopyPaste).toMatch(/^00020126pix/);
    expect(await prisma.payment.findFirstOrThrow({ where: { order: { trackingCode: noQr.body.trackingCode } } })).toMatchObject({ pixQrImage: 'iVBORw0KGgo=' });

    // Mesmo cliente de novo: não cadastra no Asaas outra vez. Pix vencido: pedido cancelado e cobrança apagada no Asaas.
    const before = calls.filter((c) => c.method === 'POST' && c.path === '/customers').length;
    const late = await http().post(`/public/stores/${slug}/orders`).send(orderBody({ customer: { name: 'Lia', phone, document: '52998224725' } }));
    expect(late.status).toBe(201);
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/customers').length).toBe(before);
    const latePay = await prisma.payment.findFirstOrThrow({ where: { order: { trackingCode: late.body.trackingCode } } });
    await prisma.payment.update({ where: { id: latePay.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await app.get(OrdersService).expireStale();
    expect((await http().get(`/public/orders/${late.body.trackingCode}`)).body.status).toBe('CANCELLED');
    expect(calls).toContainEqual(expect.objectContaining({ method: 'DELETE', path: `/payments/${latePay.externalId}` }));

    // Pago mesmo assim (antes de a cobrança sumir): o Asaas avisa "recebido" e "confirmado"; a nota para devolver sai uma vez só.
    const lateEvent = { event: 'PAYMENT_RECEIVED', payment: { id: latePay.externalId, value: late.body.totalCents / 100, netValue: late.body.totalCents / 100 } };
    for (const ev of ['PAYMENT_RECEIVED', 'PAYMENT_CONFIRMED', 'PAYMENT_RECEIVED']) {
      expect((await http().post(hookUrl).set('asaas-access-token', stored.webhookToken).send({ ...lateEvent, event: ev })).status).toBe(200);
    }
    expect(await prisma.orderStatusHistory.count({ where: { orderId: latePay.orderId, note: { contains: 'depois do prazo' } } })).toBe(1);
    // A loja devolveu esse Pix pelo Asaas: só anota (não havia venda lançada).
    expect((await http().post(hookUrl).set('asaas-access-token', stored.webhookToken).send({ ...lateEvent, event: 'PAYMENT_REFUNDED' })).status).toBe(200);
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: latePay.id } })).toMatchObject({ status: 'REFUNDED' });
    expect(await prisma.orderStatusHistory.count({ where: { orderId: latePay.orderId, note: 'Devolvido ao cliente pelo Asaas' } })).toBe(1);

    // Estorno e chargeback: a venda paga deixa de contar como receita (devolução 2.5, já paga).
    const sync = app.get(GestaoSyncService);
    const paidOrder = async () => {
      const o = await http().post(`/public/stores/${slug}/orders`).send(orderBody({ customer: { name: 'Lia', phone, document: '52998224725' } }));
      expect(o.status).toBe(201);
      const pp = await prisma.payment.findFirstOrThrow({ where: { order: { trackingCode: o.body.trackingCode } } });
      const ev = { payment: { id: pp.externalId, value: o.body.totalCents / 100, netValue: o.body.totalCents / 100 } };
      const send = (event: string) => http().post(hookUrl).set('asaas-access-token', stored.webhookToken).send({ ...ev, event });
      expect((await send('PAYMENT_RECEIVED')).status).toBe(200);
      await sync.processPending(tenantId);
      return { pp, send, total: o.body.totalCents as number };
    };
    const entry = (orderId: string, k: string) => prisma.financialEntry.findUnique({ where: { tenantId_externalKey: { tenantId, externalKey: `order:${orderId}:${k}` } }, include: { account: true } });

    const r = await paidOrder();
    for (let i = 0; i < 2; i++) expect((await r.send('PAYMENT_REFUNDED')).status).toBe(200); // aviso repetido não duplica
    await sync.processPending(tenantId);
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: r.pp.id } })).toMatchObject({ status: 'REFUNDED' });
    expect(await entry(r.pp.orderId, 'sale')).toMatchObject({ status: 'PAID', amountCents: r.total });
    const refund = await entry(r.pp.orderId, 'refund');
    expect(refund).toMatchObject({ type: 'PAYABLE', status: 'PAID', amountCents: r.total, account: { code: '2.5' } });
    expect(refund!.description).toContain('Estorno ao cliente pelo Asaas');
    expect(await prisma.domainEvent.count({ where: { tenantId, type: 'pedido.estornado', payload: { path: ['orderId'], equals: r.pp.orderId } } })).toBe(1);
    // A loja cancela o pedido depois: não lança uma segunda devolução.
    await owner().patch(`/cardapio/orders/${r.pp.orderId}/status`).send({ status: 'CANCELLED' });
    await sync.processPending(tenantId);
    expect(await prisma.financialEntry.count({ where: { tenantId, externalKey: { startsWith: `order:${r.pp.orderId}:` }, account: { code: '2.5' } } })).toBe(1);

    // Pedido cancelado antes (devolução em aberto) e depois estornado no Asaas: a devolução fica paga.
    const c = await paidOrder();
    await owner().patch(`/cardapio/orders/${c.pp.orderId}/status`).send({ status: 'CANCELLED' });
    await sync.processPending(tenantId);
    expect(await entry(c.pp.orderId, 'refund')).toMatchObject({ status: 'OPEN' });
    await c.send('PAYMENT_REFUNDED');
    await sync.processPending(tenantId);
    expect(await entry(c.pp.orderId, 'refund')).toMatchObject({ status: 'PAID', amountCents: c.total });

    // Chargeback: entra como devolução; se a loja ganha a disputa, o dinheiro volta e a devolução some.
    const cb = await paidOrder();
    await cb.send('PAYMENT_CHARGEBACK_REQUESTED');
    await cb.send('PAYMENT_CHARGEBACK_DISPUTE');
    await sync.processPending(tenantId);
    expect(await entry(cb.pp.orderId, 'chargeback')).toMatchObject({ status: 'PAID', amountCents: cb.total, account: { code: '2.5' } });
    expect(await prisma.orderStatusHistory.count({ where: { orderId: cb.pp.orderId, note: 'Chargeback em disputa no Asaas' } })).toBe(1);
    await cb.send('PAYMENT_AWAITING_CHARGEBACK_REVERSAL');
    await sync.processPending(tenantId);
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: cb.pp.id } })).toMatchObject({ status: 'PAID' });
    expect(await entry(cb.pp.orderId, 'chargeback')).toMatchObject({ status: 'CANCELLED' });

    // Estorno parcial: só anota (a loja confere o valor).
    const part = await paidOrder();
    await part.send('PAYMENT_PARTIALLY_REFUNDED');
    expect(await prisma.payment.findUniqueOrThrow({ where: { id: part.pp.id } })).toMatchObject({ status: 'PAID' });
    expect(await prisma.orderStatusHistory.count({ where: { orderId: part.pp.orderId, note: { contains: 'Estorno parcial' } } })).toBe(1);

    // Contas conectadas antes: os avisos de estorno entram no webhook que já existe.
    expect(await accounts.upgradeWebhooks()).toEqual({ total: 1, ok: 1 });
    expect(calls).toContainEqual(expect.objectContaining({ method: 'PUT', path: '/webhooks/wh_1', body: { events: expect.arrayContaining(['PAYMENT_REFUNDED', 'PAYMENT_AWAITING_CHARGEBACK_REVERSAL']) } }));

    // Desconectar: tira o webhook do Asaas e a loja volta ao Pix de teste.
    // Com cobrança em aberto não desconecta: o cliente pagaria e o pedido não confirmaria.
    expect((await owner().delete('/cardapio/payments/account')).status).toBe(409);
    // Passar do prazo não basta (cartão em análise ainda pode ser aprovado): só libera quando a rotina encerra a cobrança.
    await prisma.payment.updateMany({ where: { tenantId, provider: 'asaas', status: 'PENDING' }, data: { status: 'EXPIRED' } });
    const off = await owner().delete('/cardapio/payments/account');
    expect(off.body).toMatchObject({ connected: false });
    expect(calls).toContainEqual(expect.objectContaining({ method: 'DELETE', path: '/webhooks/wh_1' }));
    expect((await http().get(`/public/stores/${slug}`)).body.store.pixNeedsDocument).toBe(false);
    expect((await http().post(hookUrl).set('asaas-access-token', stored.webhookToken).send(event)).status).toBe(401);
    delete process.env.PUBLIC_API_URL;
  });

  it('cartão online: só aparece com o cartão ligado na loja; o cliente digita o cartão na loja (checkout transparente) e o Asaas aprova', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { PaymentAccountsService } = require('../src/payments/payment-accounts.service');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { OrdersService } = require('../src/cardapio/orders.service');
    process.env.PUBLIC_API_URL = 'https://loja.delivery360.test/api';

    // Cartão desligado na loja: não aparece e o pedido é recusado.
    expect((await http().get(`/public/stores/${slug}`)).body.store.paymentMethods).not.toContain('CREDIT_CARD');
    expect((await http().post(`/public/stores/${slug}/orders`).send(orderBody({ paymentMethod: 'CREDIT_CARD' }))).status).toBe(400);
    await owner().put('/cardapio/store').send({ paymentMethods: ['PIX', 'CREDIT_CARD', 'CASH_ON_DELIVERY'] });
    expect((await http().get(`/public/stores/${slug}`)).body.store.paymentMethods).toContain('CREDIT_CARD');

    // Sem conta conectada: cartão de teste, digitado na própria loja.
    const card = { holderName: 'RUI TESTE', number: '4539 6560 4839 2220', expiryMonth: '12', expiryYear: '2035', ccv: '123', email: 'rui@teste.com', postalCode: '01310-100', addressNumber: '100' };
    const test = await http().post(`/public/stores/${slug}/orders`).send(orderBody({ paymentMethod: 'CREDIT_CARD' }));
    expect(test.status).toBe(201);
    expect(test.body).toMatchObject({ status: 'AWAITING_PAYMENT', paymentMethod: 'CREDIT_CARD', payment: { status: 'PENDING', pixCopyPaste: null, cardForm: true, canSimulate: false } });
    expect(test.body.payment).not.toHaveProperty('checkoutUrl');
    const payUrl = (code: string) => `/public/orders/${code}/pay-card`;
    const declined = await http().post(payUrl(test.body.trackingCode)).send({ ...card, number: '4916561358240741' });
    expect(declined.status).toBe(400);
    expect(declined.body.message).toContain('Pagamento não aprovado');
    const bad = await http().post(payUrl(test.body.trackingCode)).send({ ...card, number: '12', ccv: 'x' });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).not.toContain('4539');
    const expired = await http().post(payUrl(test.body.trackingCode)).send({ ...card, expiryYear: '2020' });
    expect(expired.body.message).toContain('vencido');
    const ok = await http().post(payUrl(test.body.trackingCode)).send(card);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ status: 'PAID', payment: { status: 'PAID', cardForm: false } });
    expect((await http().post(payUrl(test.body.trackingCode)).send(card)).status).toBe(404); // não cobra duas vezes

    const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
    let n = 100;
    app.get(PaymentAccountsService).fetchImpl = async (url: string, init: { method: string; body?: string }) => {
      const path = url.replace(/^https:\/\/[^/]+\/v3/, '');
      const body = init.body ? JSON.parse(init.body) : undefined;
      calls.push({ method: init.method, path, body });
      const reply = (status: number, json: unknown) => ({ ok: status < 300, status, text: async () => JSON.stringify(json) });
      if (path === '/myAccount/commercialInfo/') return reply(200, { tradingName: 'Bella' });
      if (path.startsWith('/pix/addressKeys')) return reply(200, { data: [{ id: 'chave_1', status: 'ACTIVE' }] });
      if (init.method === 'POST' && path === '/webhooks') return reply(200, { id: `wh_${++n}` });
      if (init.method === 'DELETE') return reply(200, { deleted: true });
      if (path.startsWith('/customers?')) return reply(200, { data: [{ id: 'cus_card' }] });
      if (init.method === 'POST' && path === '/payments') {
        const id = `pay_${++n}`;
        return reply(200, { id, status: 'PENDING', value: body.value, billingType: body.billingType, invoiceUrl: `https://sandbox.asaas.com/i/${id}` });
      }
      // Conferência antes de expirar: cobrança ainda não paga.
      if (init.method === 'GET' && /^\/payments\/[^/]+$/.test(path)) return reply(200, { id: path.split('/')[2], status: 'PENDING', value: 50 });
      const payCard = path.match(/^\/payments\/([^/]+)\/payWithCreditCard$/);
      if (init.method === 'POST' && payCard) {
        if (body.creditCard.number === '5184019740373151') return reply(400, { errors: [{ description: 'Transação não autorizada.' }] });
        const value = 50;
        return reply(200, { id: payCard[1], status: 'CONFIRMED', value, netValue: 48.02, billingType: 'CREDIT_CARD' });
      }
      return reply(404, { errors: [{ description: 'rota desconhecida' }] });
    };
    await owner().put('/cardapio/payments/account/asaas').send({ apiKey: '$aact_cartao_000000000000000000000000', sandbox: true });
    const stored = await prisma.paymentAccount.findUniqueOrThrow({ where: { tenantId } });

    const noDoc = await http().post(`/public/stores/${slug}/orders`).send(orderBody({ paymentMethod: 'CREDIT_CARD' }));
    expect(noDoc.status).toBe(400);
    expect(noDoc.body.message).toContain('CPF válido para pagar com cartão');
    const order = await http()
      .post(`/public/stores/${slug}/orders`)
      .send(orderBody({ paymentMethod: 'CREDIT_CARD', customer: { name: 'Rui', phone: '(11) 96666-0000', document: '52998224725' } }));
    expect(order.status).toBe(201);
    const pay = await prisma.payment.findFirstOrThrow({ where: { order: { trackingCode: order.body.trackingCode } } });
    expect(order.body.payment).toMatchObject({ status: 'PENDING', pixCopyPaste: null, cardForm: true, canSimulate: false });
    expect(JSON.stringify(order.body)).not.toContain('asaas.com');
    expect(calls.find((c) => c.method === 'POST' && c.path === '/payments')!.body).toMatchObject({ billingType: 'CREDIT_CARD', customer: 'cus_card' });
    expect(calls.some((c) => c.path.endsWith('/pixQrCode'))).toBe(false);
    expect(pay.expiresAt!.getTime() - Date.now()).toBeGreaterThan(29 * 60_000);
    // Ainda não pago: não aparece para a cozinha.
    expect((await owner().get('/cardapio/orders')).body.some((o: { trackingCode: string }) => o.trackingCode === order.body.trackingCode)).toBe(false);

    // Checkout transparente: recusado continua pendente (o cliente tenta outro cartão); aprovado entra na hora.
    const transparent = await http()
      .post(`/public/stores/${slug}/orders`)
      .send(orderBody({ paymentMethod: 'CREDIT_CARD', customer: { name: 'Ana', phone: '(11) 95555-0000', document: '52998224725' } }));
    const tPay = await prisma.payment.findFirstOrThrow({ where: { order: { trackingCode: transparent.body.trackingCode } } });
    const refused = await http().post(payUrl(transparent.body.trackingCode)).send({ ...card, number: '5184019740373151' });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toBe('Pagamento não aprovado: Transação não autorizada.');
    expect((await http().get(`/public/orders/${transparent.body.trackingCode}`)).body.payment).toMatchObject({ status: 'PENDING', cardForm: true });
    const approved = await http().post(payUrl(transparent.body.trackingCode)).set('X-Forwarded-For', '200.100.50.25').send(card);
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ status: 'PAID', payment: { status: 'PAID' } });
    const sent = calls.filter((c) => c.path === `/payments/${tPay.externalId}/payWithCreditCard`).at(-1)!.body!;
    expect(sent).toMatchObject({
      creditCard: { holderName: 'RUI TESTE', number: '4539656048392220', expiryMonth: '12', expiryYear: '2035', ccv: '123' },
      creditCardHolderInfo: { cpfCnpj: '52998224725', email: 'rui@teste.com', postalCode: '01310100', addressNumber: '100', mobilePhone: '11955550000' },
    });
    expect(typeof sent.remoteIp).toBe('string');
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: tPay.id } })).feeCents).toBe(198);
    // Nada do cartão fica gravado.
    const saved = JSON.stringify(await prisma.payment.findMany({ where: { orderId: tPay.orderId } }));
    expect(saved).not.toContain('4539656048392220');
    expect(saved).not.toContain('"123"');
    // O webhook que chega depois não duplica.
    expect((await http().post(`/public/webhooks/asaas/${tenantId}`).set('asaas-access-token', stored.webhookToken).send({ event: 'PAYMENT_CONFIRMED', payment: { id: tPay.externalId, value: 50, netValue: 48.02 } })).status).toBe(200);
    expect(await prisma.domainEvent.count({ where: { tenantId, type: 'pedido.recebido', payload: { path: ['orderId'], equals: tPay.orderId } } })).toBe(1);

    // Cartão em análise no Asaas: confirma pelo webhook (PAYMENT_CONFIRMED) e depois o dinheiro cai (PAYMENT_RECEIVED): entra uma vez só, com a taxa.
    const hookUrl = `/public/webhooks/asaas/${tenantId}`;
    const total = order.body.totalCents / 100;
    const event = { event: 'PAYMENT_CONFIRMED', payment: { id: pay.externalId, value: total, netValue: Math.round((total * 0.9701 - 0.49) * 100) / 100 } };
    expect((await http().post(hookUrl).set('asaas-access-token', stored.webhookToken).send(event)).status).toBe(200);
    expect((await http().post(hookUrl).set('asaas-access-token', stored.webhookToken).send({ ...event, event: 'PAYMENT_RECEIVED' })).status).toBe(200);
    expect((await http().get(`/public/orders/${order.body.trackingCode}`)).body).toMatchObject({ status: 'PAID', payment: { status: 'PAID', cardForm: false } });
    const paid = await prisma.payment.findUniqueOrThrow({ where: { id: pay.id } });
    expect(paid.feeCents).toBe(Math.round((total - event.payment.netValue) * 100));
    const orderId = (await prisma.order.findUniqueOrThrow({ where: { trackingCode: order.body.trackingCode } })).id;
    expect(await prisma.domainEvent.count({ where: { tenantId, type: 'pedido.recebido', payload: { path: ['orderId'], equals: orderId } } })).toBe(1);

    // Cartão não pago no prazo: pedido cancelado e cobrança apagada no Asaas.
    const late = await http()
      .post(`/public/stores/${slug}/orders`)
      .send(orderBody({ paymentMethod: 'CREDIT_CARD', customer: { name: 'Rui', phone: '(11) 96666-0000', document: '52998224725' } }));
    const latePay = await prisma.payment.findFirstOrThrow({ where: { order: { trackingCode: late.body.trackingCode } } });
    await prisma.payment.update({ where: { id: latePay.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await app.get(OrdersService).expireStale();
    const lateOrder = (await http().get(`/public/orders/${late.body.trackingCode}`)).body;
    expect(lateOrder.status).toBe('CANCELLED');
    expect(calls).toContainEqual(expect.objectContaining({ method: 'DELETE', path: `/payments/${latePay.externalId}` }));
    expect(await prisma.orderStatusHistory.findFirst({ where: { order: { trackingCode: late.body.trackingCode }, status: 'CANCELLED' } })).toMatchObject({ note: 'Cartão não pago no prazo' });

    await owner().delete('/cardapio/payments/account');
    await owner().put('/cardapio/store').send({ paymentMethods: ['PIX', 'CASH_ON_DELIVERY'] });
    delete process.env.PUBLIC_API_URL;
  });

  it('cancelar: só dono ou gerente; pedido de outro restaurante dá 404', async () => {
    const created = await http().post(`/public/stores/${slug}/orders`).send(orderBody({ paymentMethod: 'CASH_ON_DELIVERY' }));
    const id = (await prisma.order.findUniqueOrThrow({ where: { trackingCode: created.body.trackingCode } })).id;
    expect((await as(staffToken).patch(`/cardapio/orders/${id}/status`).send({ status: 'CANCELLED' })).status).toBe(403);
    expect((await owner().patch(`/cardapio/orders/${id}/status`).send({ status: 'CANCELLED', note: 'Cliente desistiu' })).status).toBe(200);
    expect((await http().get(`/public/orders/${created.body.trackingCode}`)).body.status).toBe('CANCELLED');

    const other = await prisma.tenant.create({ data: { name: 'Outro' } });
    const foreign = await http()
      .patch(`/cardapio/orders/${id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .set('x-tenant-id', other.id)
      .send({ status: 'IN_PREPARATION' });
    expect([403, 404]).toContain(foreign.status);
  });

  it('impressão: só a primeira tela imprime automaticamente', async () => {
    const created = await http().post(`/public/stores/${slug}/orders`).send(orderBody({ paymentMethod: 'CASH_ON_DELIVERY' }));
    const id = (await prisma.order.findUniqueOrThrow({ where: { trackingCode: created.body.trackingCode } })).id;
    expect((await as(staffToken).post(`/cardapio/orders/${id}/printed`)).body).toEqual({ first: true });
    expect((await owner().post(`/cardapio/orders/${id}/printed`)).body).toEqual({ first: false });
  });

  it('desligar o módulo Cardápio tira a loja do ar', async () => {
    await http().put(`/admin/tenants/${tenantId}/modules/cardapio`).set('Authorization', `Bearer ${adminToken}`).send({ active: false });
    expect((await http().get(`/public/stores/${slug}`)).status).toBe(404);
    expect((await owner().get('/cardapio/menu')).status).toBe(403);
    await http().put(`/admin/tenants/${tenantId}/modules/cardapio`).set('Authorization', `Bearer ${adminToken}`).send({ active: true });
    expect((await http().get(`/public/stores/${slug}`)).status).toBe(200);
  });
  it('foto do adicional: aparece na loja online; link inválido é recusado; null apaga', async () => {
    const res = await owner().patch(`/cardapio/options/${ids.catupiry}`).send({ imageUrl: 'https://cdn.exemplo.com/borda-catupiry.webp' });
    expect(res.status).toBe(200);
    const opt = () =>
      http()
        .get(`/public/stores/${slug}`)
        .then((r) => r.body.categories.flatMap((c: { products: { optionGroups: { options: { id: string; imageUrl: string | null }[] }[] }[] }) => c.products.flatMap((p) => p.optionGroups.flatMap((g) => g.options))).find((o: { id: string }) => o.id === ids.catupiry));
    expect((await opt()).imageUrl).toBe('https://cdn.exemplo.com/borda-catupiry.webp');
    expect((await owner().patch(`/cardapio/options/${ids.catupiry}`).send({ imageUrl: 'javascript:alert(1)' })).status).toBe(400);
    expect((await owner().patch(`/cardapio/options/${ids.catupiry}`).send({ imageUrl: null })).status).toBe(200);
    expect((await opt()).imageUrl).toBeNull();
  });

  it('ordem do cardápio: setas gravam a ordem de categorias e produtos de uma vez; a loja online segue', async () => {
    const bebidas = (await owner().post('/cardapio/categories').send({ name: 'Bebidas da ordem' })).body.id;
    const prod = async (name: string) => (await owner().post('/cardapio/products').send({ categoryId: bebidas, name, priceCents: 800 })).body.id;
    const agua = await prod('Água');
    const suco = await prod('Suco');
    const refri = await prod('Refri');

    // produtos: Refri, Água, Suco
    const res = await owner().put(`/cardapio/categories/${bebidas}/products/order`).send({ ids: [refri, agua, suco] });
    expect(res.status).toBe(200);
    const cat = res.body.find((x: { id: string }) => x.id === bebidas);
    expect(cat.products.map((p: { name: string }) => p.name)).toEqual(['Refri', 'Água', 'Suco']);

    // categorias: Bebidas antes de todas
    const all = (await owner().get('/cardapio/menu')).body.map((x: { id: string }) => x.id);
    const order = [bebidas, ...all.filter((id: string) => id !== bebidas)];
    expect((await owner().put('/cardapio/categories/order').send({ ids: order })).status).toBe(200);
    const store = (await http().get(`/public/stores/${slug}`)).body;
    const cats = store.categories;
    expect(cats[0].name).toBe('Bebidas da ordem');
    expect(cats[0].products.map((p: { name: string }) => p.name)).toEqual(['Refri', 'Água', 'Suco']);

    // lista incompleta ou com produto de outra categoria: pede para recarregar
    expect((await owner().put(`/cardapio/categories/${bebidas}/products/order`).send({ ids: [refri, agua] })).status).toBe(409);
    expect((await owner().put(`/cardapio/categories/${bebidas}/products/order`).send({ ids: [refri, agua, ids.pizza] })).status).toBe(409);
    expect((await owner().put('/cardapio/categories/order').send({ ids: order.slice(1) })).status).toBe(409);
    // funcionário não muda a ordem
    expect((await as(staffToken).put('/cardapio/categories/order').send({ ids: order })).status).toBe(403);

    // volta a ordem original para os outros testes
    await owner().put('/cardapio/categories/order').send({ ids: [...all.filter((id: string) => id !== bebidas), bebidas] });
  });

  it('horário automático: abre e fecha pelo relógio; fechar agora vale até o fim do turno; feriado fecha', async () => {
    const allDay = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, opens: '00:00', closes: '23:59' }));
    const today = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
    const minute = new Date(Date.now() - 3 * 3600_000).toISOString().slice(11, 16);
    // perto da virada do dia o teste pularia o turno: ignora esse minuto
    if (minute >= '23:58') return;

    expect((await owner().put('/cardapio/store').send({ hoursEnabled: true })).status).toBe(400); // sem horário cadastrado
    expect((await owner().put('/cardapio/store').send({ openingHours: [{ weekday: 1, opens: '10:00', closes: '10:00' }] })).status).toBe(400);
    const on = await owner().put('/cardapio/store').send({ hoursEnabled: true, isOpen: false, openingHours: allDay });
    expect(on.status).toBe(200);
    // ligou o automático e já está no horário: "fechar agora" fechou até 23:59
    expect(on.body.hours).toMatchObject({ auto: true, open: false, closedEarly: true });
    expect((await http().get(`/public/stores/${slug}`)).body.store.isOpen).toBe(false);

    // reabrir dentro do horário
    const reopen = await owner().put('/cardapio/store').send({ isOpen: true });
    expect(reopen.body.hours).toMatchObject({ open: true, closedEarly: false });
    expect((await http().get(`/public/stores/${slug}`)).body.store.isOpen).toBe(true);
    expect((await http().post(`/public/stores/${slug}/orders`).send(orderBody({ paymentMethod: 'CASH_ON_DELIVERY' }))).status).toBe(201);

    // feriado hoje: fechado e não aceita pedido; abrir no botão é recusado
    const holiday = await owner().put('/cardapio/store').send({ hoursExceptions: [{ date: today, closed: true }] });
    expect(holiday.body.hours).toMatchObject({ open: false, closedEarly: false });
    expect(holiday.body.hours.opensAt).not.toBeNull();
    const pub = (await http().get(`/public/stores/${slug}`)).body.store;
    expect(pub).toMatchObject({ isOpen: false, opensAt: holiday.body.hours.opensAt });
    expect((await http().post(`/public/stores/${slug}/orders`).send(orderBody({ paymentMethod: 'CASH_ON_DELIVERY' }))).status).toBe(400);
    expect((await owner().put('/cardapio/store').send({ isOpen: true })).status).toBe(400);

    // desligar o automático volta ao botão
    await owner().put('/cardapio/store').send({ hoursEnabled: false, hoursExceptions: [], isOpen: true });
    expect((await http().get(`/public/stores/${slug}`)).body.store.isOpen).toBe(true);
  });

  it('cupom de 100% com Pix ou cartão: o pedido entra direto, sem cobrança de R$ 0,00', async () => {
    const total = await owner().post('/cardapio/coupons').send({ code: 'CORTESIA', type: 'PERCENT', value: 10_000, maxUsesPerCustomer: 9 });
    expect(total.status).toBe(201);
    await owner().put('/cardapio/store').send({ paymentMethods: ['PIX', 'CREDIT_CARD', 'CASH_ON_DELIVERY'] }).expect(200);
    for (const [i, paymentMethod] of ['PIX', 'CREDIT_CARD'].entries()) {
      const res = await http().post(`/public/stores/${slug}/orders`).send(orderBody({ type: 'PICKUP', address: undefined, paymentMethod, couponCode: 'CORTESIA', customer: { name: 'Convidada', phone: `(11) 97777-000${i}` } }));
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ status: 'PAID', totalCents: 0, payment: { status: 'PAID', pixCopyPaste: null, cardForm: false } });
      const order = await prisma.order.findUniqueOrThrow({ where: { trackingCode: res.body.trackingCode }, include: { payments: true } });
      expect(order.payments).toHaveLength(1);
      expect(order.payments[0]).toMatchObject({ provider: 'offline', externalId: null, amountCents: 0 });
      expect((await owner().get('/cardapio/orders/board')).body.map((o: { id: string }) => o.id)).toContain(order.id);

      // Cancelado: nada foi pago, nada a devolver.
      await owner().patch(`/cardapio/orders/${order.id}/status`).send({ status: 'CANCELLED' }).expect(200);
      await owner().get('/gestao/summary');
      expect(await prisma.financialEntry.findFirst({ where: { tenantId, externalKey: `order:${order.id}:refund` } })).toBeNull();
    }
  });
});
