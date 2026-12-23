import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { fakeStone } from './fake-stone';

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
const { PdvStoneService } = require('../src/cardapio/pdv-stone.service');

const KEY = 'sk_lojaprincipal0001';
const KEY2 = 'sk_outraloja00000002';

/** Maquininha Stone (Connect) no caixa: conta, máquinas, cobrança, aviso, partes, estorno na máquina e isolamento. */
describe('Maquininha Stone no PDV (e2e)', () => {
  let app: INestApplication;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let prisma: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let service: any;
  let tenantId: string;
  let otherId: string;
  let ownerToken: string;
  let staffToken: string;
  let managerToken: string;
  let productId: string;
  let machineId: string;
  let hook: { url: string; user: string; password: string };
  const stone = fakeStone([KEY, KEY2]);
  const http = () => request(app.getHttpServer());
  const as = (token: string, tenant = () => tenantId) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenant()),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenant()),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenant()),
  });
  const owner = () => as(ownerToken);
  const staff = () => as(staffToken);
  const other = () => as(ownerToken, () => otherId);
  const S = '/cardapio/pdv/stone';
  const C = '/cardapio/pdv/maquininha/cobrancas';
  const charge = (amountCents = 2600, kind = 'CREDIT', more = {}) => staff().post(C).send({ machineId, amountCents, kind, ...more });
  const status = async (id: string) => (service.lastCheck.clear(), (await staff().get(`${C}/${id}`)).body);
  const open = async () => (service.lastCheck.clear(), (await staff().get(C)).body);
  const notify = (orderId: string, type = 'charge.paid', tenant = tenantId, password = hook.password) =>
    http().post(`/public/webhooks/stone/${tenant}`).auth('restora360', password).send({ type, data: { id: 'ch_x', order: { id: orderId, code: stone.get(orderId)?.code } } });
  const sell = (payments: object[], pointChargeIds: string[], more = {}) => staff().post('/cardapio/pdv/vendas').send({ items: [{ productId, quantity: 1 }], kitchen: false, receipt: 'NAO_FISCAL', payments, pointChargeIds, ...more });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    service = app.get(PdvStoneService);
    service.fetchImpl = stone.fetchImpl;
    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Lanchonete da Stone' })).body.id;
    otherId = (await admin(http().post('/admin/tenants')).send({ name: 'Segunda Loja da Stone' })).body.id;
    for (const id of [tenantId, otherId]) {
      for (const m of ['cardapio', 'pdv', 'gestao']) await admin(http().put(`/admin/tenants/${id}/modules/${m}`)).send({ active: true });
      await admin(http().post(`/admin/tenants/${id}/users`)).send({ name: 'Dona', email: 'dono@stone.test', password: 'senha-forte-1', role: 'OWNER' });
    }
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Caixa', email: 'caixa@stone.test', password: 'senha-forte-1', role: 'STAFF' });
    await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name: 'Gerente', email: 'gerente@stone.test', password: 'senha-forte-1', role: 'MANAGER' });
    const login = async (email: string) => (await http().post('/auth/login').send({ email, password: 'senha-forte-1' })).body.accessToken;
    ownerToken = await login('dono@stone.test');
    staffToken = await login('caixa@stone.test');
    managerToken = await login('gerente@stone.test');
    await owner().get('/cardapio/store');
    // Pedido da loja só entra com a loja aberta.
    await prisma.store.update({ where: { tenantId }, data: { isOpen: true } });
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
    productId = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'X-Tudo', priceCents: 2600 })).body.id;
    await staff().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 0 }).expect(201);
  });
  afterAll(() => app.close());

  it('conta: só o dono mexe, a chave é conferida, fica cifrada e começa desligada', async () => {
    expect((await owner().get(S)).body).toMatchObject({ connected: false, status: 'DISABLED', machines: [] });
    expect((await staff().put(S).send({ secretKey: KEY })).status).toBe(403);
    expect((await as(managerToken).put(S).send({ secretKey: KEY })).status).toBe(403);
    expect((await owner().put(S).send({ secretKey: 'pk_errada00000' })).status).toBe(400);
    expect((await owner().put(S).send({ secretKey: 'sk_naoexiste0000' })).status).toBe(409);
    const r = await owner().put(S).send({ secretKey: KEY, stoneCode: '123456' });
    expect(r.body).toMatchObject({ connected: true, status: 'DISABLED', mode: 'LIST', keyLast4: '0001', stoneCode: '123456' });
    expect(JSON.stringify(r.body)).not.toContain(KEY);
    hook = r.body.webhook;
    expect(hook.url).toContain(`/public/webhooks/stone/${tenantId}`);
    expect((await as(managerToken).get(S)).body.webhook).toBeNull();
    expect((await prisma.stoneAccount.findUnique({ where: { tenantId } })).secretEncrypted).not.toContain(KEY);
    expect(JSON.stringify(await prisma.auditLog.findMany({ where: { tenantId, action: 'stone.settings' } }))).not.toContain(KEY);
  });

  it('máquina: cadastra, liga no PDV e some dele quando desliga', async () => {
    expect((await owner().put(S).send({ status: 'ACTIVE' })).status).toBe(400);
    expect((await owner().post(`${S}/maquininhas`).send({ name: 'Balcão', serial: '6c123456' })).body.machines).toMatchObject([{ name: 'Balcão', serial: '6C123456' }]);
    expect((await owner().post(`${S}/maquininhas`).send({ name: 'Outra', serial: '6C123456' })).status).toBe(409);
    const machines = async () => (await staff().get('/cardapio/pdv/caixa')).body.machines;
    expect(await machines()).toEqual([]);
    machineId = (await owner().get(S)).body.machines[0].id;
    expect((await charge()).status).toBe(409);
    await owner().put(S).send({ status: 'TESTING' }).expect(200);
    expect(await machines()).toEqual([{ id: machineId, name: 'Balcão', provider: 'stone' }]);
  });

  it('aprovado: aviso repetido confirma uma vez só, fecha o pedido e vira uma venda', async () => {
    const c = await charge();
    expect(c.status).toBe(201);
    expect(c.body).toMatchObject({ status: 'PENDING', provider: 'stone', ticket: stone.last().poi_payment_settings.display_name });
    expect(stone.last()).toMatchObject({ code: c.body.id, closed: false, amount: 2600, poi_payment_settings: { visible: true, devices_serial_number: ['6C123456'] } });
    expect(stone.last().poi_payment_settings.payment_setup).toBeUndefined();
    // Aviso antes de pagar não aprova nada.
    await notify(stone.last().id).expect(200);
    expect((await sell([{ key: 'CREDIT', amountCents: 2600 }], [c.body.id])).status).toBe(409);
    const paid = stone.pay(stone.last().id, 2600);
    await Promise.all([1, 2, 3].map(() => notify(stone.last().id).expect(200)));
    expect(await status(c.body.id)).toMatchObject({ status: 'PAID', kind: 'CREDIT', cardBrand: 'Visa', amountCents: 2600, extra: [] });
    expect(await prisma.pointCharge.count({ where: { tenantId, externalChargeId: paid.id } })).toBe(1);
    expect(await prisma.pointCharge.findUnique({ where: { id: c.body.id } })).toMatchObject({ nsu: paid.code, authCode: paid.metadata!.authorization_code });
    expect(stone.last().closed).toBe(true);
    const sold = await sell([{ key: 'CREDIT', amountCents: 2600 }], [c.body.id]);
    expect(sold.status).toBe(201);
    expect((await sell([{ key: 'CREDIT', amountCents: 2600 }], [c.body.id])).body.message).toContain('já foi usada');
    expect((await prisma.order.findUnique({ where: { id: sold.body.orderId } })).platformFeeCents ?? 0).toBe(0);
    expect((await owner().get(S)).body.lastWebhookAt).not.toBeNull();
  });

  it('aviso sem a senha certa, ou com a senha de outra loja, é recusado', async () => {
    const id = stone.last().id;
    expect((await notify(id, 'charge.paid', tenantId, 'errada')).status).toBe(401);
    expect((await http().post(`/public/webhooks/stone/${tenantId}`).send({})).status).toBe(401);
    expect((await notify(id, 'charge.paid', otherId)).status).toBe(401);
    // Venda avulsa na máquina, sem pedido nosso: aceita e ignora.
    await http().post(`/public/webhooks/stone/${tenantId}`).auth('restora360', hook.password).send({ type: 'charge.paid', data: { id: 'ch_9', order: { id: 'or_Avulsa1', code: 'ABC' } } }).expect(200);
  });

  it('sem aviso, a consulta confirma; quem pagou no débito fica no débito, mesmo sem as cobranças no pedido', async () => {
    stone.state.hideCharges = true;
    const c = await charge();
    stone.pay(stone.last().id, 2600, 'Debit');
    expect(await status(c.body.id)).toMatchObject({ status: 'PAID', kind: 'DEBIT' });
    stone.state.hideCharges = false;
    expect((await sell([{ key: 'CREDIT', amountCents: 2600 }], [c.body.id])).status).toBe(400);
    expect((await sell([{ key: 'DEBIT', amountCents: 2600 }], [c.body.id])).status).toBe(201);
  });

  it('pago em partes: espera completar e cada cartão vira uma linha', async () => {
    const c = await charge();
    stone.pay(stone.last().id, 1000, 'Debit');
    expect(await status(c.body.id)).toMatchObject({ status: 'PENDING', receivedCents: 1000, amountCents: 2600 });
    stone.pay(stone.last().id, 1600, 'Credit');
    const v = await status(c.body.id);
    expect(v).toMatchObject({ status: 'PAID', amountCents: 1000, kind: 'DEBIT', extra: [{ amountCents: 1600, kind: 'CREDIT' }] });
    expect((await sell([{ key: 'DEBIT', amountCents: 1000 }, { key: 'CREDIT', amountCents: 1600 }], [v.id, v.extra[0].id])).status).toBe(201);
    expect(await open()).toEqual([]);
  });

  it('entrou só uma parte: encerrar fica com o que foi pago e o resto é cobrado por fora', async () => {
    const c = await charge();
    stone.pay(stone.last().id, 1000);
    await status(c.body.id);
    expect((await staff().post(`${C}/${c.body.id}/cancelar`).send({})).body).toMatchObject({ status: 'PAID', amountCents: 1000 });
    expect(stone.last().closed).toBe(true);
    expect((await sell([{ key: 'CREDIT', amountCents: 1000 }, { key: 'CASH', amountCents: 1600 }], [c.body.id])).status).toBe(201);
  });

  it('valor maior que o da venda não entra na venda', async () => {
    const c = await charge();
    stone.pay(stone.last().id, 3000);
    expect(await status(c.body.id)).toMatchObject({ status: 'PAID', amountCents: 3000 });
    expect((await sell([{ key: 'CREDIT', amountCents: 2600 }], [c.body.id])).status).toBe(400);
    stone.refund(stone.last().id, stone.last().charges[0].id);
    expect((await staff().post(`${C}/${c.body.id}/conferir`).send({})).body.status).toBe('REFUNDED');
    expect(await open()).toEqual([]);
  });

  it('cancelar tira da máquina; pago no mesmo instante vale o pagamento', async () => {
    const a = await charge();
    expect((await staff().post(`${C}/${a.body.id}/cancelar`).send({})).body.status).toBe('CANCELLED');
    expect(stone.last().closed).toBe(true);
    // O pedido demora a sair da máquina e o cliente paga depois do cancelamento: aparece como pago sem venda.
    stone.pay(stone.last().id, 2600);
    expect(await open()).toMatchObject([{ id: a.body.id, status: 'PAID' }]);
    stone.refund(stone.last().id, stone.last().charges[0].id);
    await notify(stone.last().id, 'charge.refunded').expect(200);
    const b = await charge();
    stone.state.payOnClose = true;
    expect((await staff().post(`${C}/${b.body.id}/cancelar`).send({})).body.status).toBe('PAID');
    stone.state.payOnClose = false;
    expect((await owner().post(`${C}/${b.body.id}/devolver`).send({})).body.message).toContain('própria maquininha');
    stone.refund(stone.last().id, stone.last().charges[0].id);
    await notify(stone.last().id, 'charge.refunded').expect(200);
    // Aviso de pago atrasado, depois do estorno: não volta a pago.
    await notify(stone.last().id).expect(200);
    expect((await status(b.body.id)).status).toBe('REFUNDED');
  });

  it('resposta perdida: fica verificando, acha o pedido e não cria outro', async () => {
    const before = stone.all().length;
    stone.state.dropCreate = true;
    const requestKey = 'tentativa-1234567890';
    const c = await charge(2600, 'CREDIT', { requestKey });
    stone.state.dropCreate = false;
    expect(c.body.status).toBe('PENDING');
    // O navegador manda de novo (não recebeu a resposta) e dois cliques juntos: a mesma cobrança.
    const again = await Promise.all([charge(2600, 'CREDIT', { requestKey }), charge(2600, 'CREDIT', { requestKey })]);
    expect(again.map((r) => r.body.id)).toEqual([c.body.id, c.body.id]);
    expect(stone.all()).toHaveLength(before + 1);
    expect(await status(c.body.id)).toMatchObject({ status: 'PENDING', message: expect.stringContaining('Na lista') });
    expect((await staff().post(`${C}/${c.body.id}/cancelar`).send({})).body.status).toBe('CANCELLED');
  });

  it('Stone fora do ar: verificando até ter certeza; depois de 1 minuto sem o pedido, libera', async () => {
    stone.state.down = true;
    const c = await charge();
    expect(c.body).toMatchObject({ status: 'PENDING', message: expect.stringContaining('Verificando') });
    expect((await staff().post(`${C}/${c.body.id}/cancelar`).send({})).status).toBe(409);
    stone.state.down = false;
    expect((await status(c.body.id)).status).toBe('PENDING');
    expect((await staff().post(`${C}/${c.body.id}/cancelar`).send({})).status).toBe(409);
    await prisma.pointCharge.update({ where: { id: c.body.id }, data: { createdAt: new Date(Date.now() - 90_000) } });
    expect(await status(c.body.id)).toMatchObject({ status: 'FAILED', message: expect.stringContaining('não chegou') });
    stone.state.reject = true;
    expect((await charge()).status).toBe(400);
    stone.state.reject = false;
    expect(await open()).toEqual([]);
  });

  it('pago, mas a Stone falhou ao fechar: tira da lista da máquina depois', async () => {
    const c = await charge();
    const order = stone.last();
    stone.pay(order.id, 2600);
    stone.state.failClose = true;
    expect((await status(c.body.id)).status).toBe('PAID');
    expect(order.closed).toBe(false);
    stone.state.failClose = false;
    expect(await open()).toHaveLength(1);
    expect(order.closed).toBe(true);
    expect((await sell([{ key: 'CREDIT', amountCents: 2600 }], [c.body.id])).status).toBe(201);
  });

  it('estorno: venda cancelada cobra o estorno na máquina; estorno sem cancelar a venda também avisa', async () => {
    const make = async () => {
      const c = await charge();
      const order = stone.last();
      stone.pay(order.id, 2600);
      await notify(order.id).expect(200);
      const sold = await sell([{ key: 'CREDIT', amountCents: 2600 }], [c.body.id]);
      return { id: c.body.id as string, order, sale: sold.body as { orderId: string; number: number } };
    };
    const cancel = (id: string) => owner().post(`/cardapio/pdv/vendas/${id}/cancelar`).send({ reason: 'cliente desistiu da compra', refundCard: true });
    const a = await make();
    expect((await staff().get('/cardapio/pdv/vendas')).body[0]).toMatchObject({ machineCents: 0, stoneCents: 2600 });
    expect((await cancel(a.sale.orderId)).status).toBe(201);
    expect(await open()).toMatchObject([{ id: a.id, alert: 'REFUND_ON_MACHINE', saleNumber: a.sale.number }]);
    stone.refund(a.order.id, a.order.charges[0].id);
    await notify(a.order.id, 'charge.refunded').expect(200);
    expect(await open()).toEqual([]);

    const b = await make();
    stone.refund(b.order.id, b.order.charges[0].id);
    await notify(b.order.id, 'charge.refunded').expect(200);
    expect(await open()).toMatchObject([{ id: b.id, alert: 'REFUNDED_SALE_OPEN', saleNumber: b.sale.number }]);
    expect((await cancel(b.sale.orderId)).status).toBe(201);
    expect(await open()).toEqual([]);
  });

  it('modo direto manda a forma para a tela da máquina', async () => {
    await owner().put(S).send({ mode: 'DIRECT', status: 'ACTIVE' }).expect(200);
    const c = await charge(2600, 'DEBIT');
    expect(stone.last().poi_payment_settings.payment_setup).toEqual({ type: 'debit', installments: 1, installment_type: 'merchant' });
    expect((await owner().put(S).send({ secretKey: KEY2 })).status).toBe(409);
    expect((await owner().post(`${S}/desconectar`).send({})).status).toBe(409);
    expect((await owner().post(`${S}/maquininhas/${machineId}/remover`).send({})).status).toBe(409);
    await staff().post(`${C}/${c.body.id}/cancelar`).send({}).expect(201);
  });

  it('duas lojas da mesma dona não se misturam', async () => {
    await other().put(S).send({ secretKey: KEY2 }).expect(200);
    await other().post(`${S}/maquininhas`).send({ name: 'Balcão 2', serial: '6C999999' }).expect(201);
    await other().put(S).send({ status: 'ACTIVE' }).expect(200);
    const c = await charge();
    expect((await other().get(`${C}/${c.body.id}`)).status).toBe(404);
    expect((await other().post(`${C}/${c.body.id}/cancelar`).send({})).status).toBe(404);
    expect((await other().post(C).send({ machineId, amountCents: 100, kind: 'CREDIT' })).status).toBe(409);
    expect((await other().get(C)).body).toEqual([]);
    // Aviso legítimo da outra loja apontando para o pedido desta: nada muda aqui.
    const otherHook = (await other().get(S)).body.webhook;
    stone.pay(stone.last().id, 2600);
    await notify(stone.last().id, 'charge.paid', otherId, otherHook.password).expect(200);
    expect((await prisma.pointCharge.findUnique({ where: { id: c.body.id } })).status).toBe('PENDING');
    expect((await status(c.body.id)).status).toBe('PAID');
    stone.refund(stone.last().id, stone.last().charges[0].id);
    await staff().post(`${C}/${c.body.id}/conferir`).send({}).expect(201);
  });

  it('tirar a última máquina desliga a Stone do PDV; desconectar esquece a chave', async () => {
    expect((await owner().post(`${S}/maquininhas/${machineId}/remover`).send({})).body).toMatchObject({ status: 'DISABLED', machines: [] });
    expect((await staff().get('/cardapio/pdv/caixa')).body.machines).toEqual([]);
    expect((await owner().post(`${S}/desconectar`).send({})).body).toMatchObject({ connected: false });
    expect((await prisma.pointCharge.count({ where: { tenantId, status: 'PAID' } }))).toBeGreaterThan(0);
  });
});
