import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';
process.env.WHATSAPP_FAKE_ENABLED = 'true';
process.env.PUBLIC_API_URL = 'https://loja.delivery360.test/api';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { PrismaService } = require('../src/prisma/prisma.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { WhatsappService } = require('../src/whatsapp/whatsapp.service');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { FakeWhatsapp } = require('../src/whatsapp/whatsapp.provider');

describe('WhatsApp da loja: QR Code e status do pedido para o cliente (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let wa: InstanceType<typeof WhatsappService>;
  let ownerToken: string;
  let staffToken: string;
  let slug: string;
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
  const sent = () => FakeWhatsapp.sent as { instance: string; number: string; text: string }[];

  const newOrder = async (phone: string, type: 'DELIVERY' | 'PICKUP' = 'DELIVERY') => {
    const res = await http()
      .post(`/public/stores/${slug}/orders`)
      .send({
        type,
        customer: { name: 'Joana Silva', phone },
        address: type === 'DELIVERY' ? { zoneId: ids.zone, street: 'Rua A', number: '10' } : undefined,
        items: [{ productId: ids.product, quantity: 1 }],
        paymentMethod: 'CASH_ON_DELIVERY',
      });
    if (res.status !== 201) throw new Error(JSON.stringify(res.body));
    const id = (await prisma.order.findUniqueOrThrow({ where: { trackingCode: res.body.trackingCode } })).id;
    return { id, code: res.body.trackingCode as string, number: res.body.number as number };
  };
  const move = (id: string, status: string) => as(staffToken).patch(`/cardapio/orders/${id}/status`).send({ status });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    wa = app.get(WhatsappService);

    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const plans = (await http().get('/admin/plans').set('Authorization', `Bearer ${adminToken}`)).body;
    const essencial = plans.find((p: { name: string }) => p.name === 'Essencial');
    tenantId = (
      await http().post('/admin/tenants').set('Authorization', `Bearer ${adminToken}`).send({ name: 'Pizzaria Zap', planId: essencial.id })
    ).body.id;
    for (const [email, role] of [
      ['dono@zap.test', 'OWNER'],
      ['func@zap.test', 'STAFF'],
    ]) {
      await http().post(`/admin/tenants/${tenantId}/users`).set('Authorization', `Bearer ${adminToken}`).send({ name: role, email, password: 'senha-forte-1', role });
    }
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@zap.test', password: 'senha-forte-1' })).body.accessToken;
    staffToken = (await http().post('/auth/login').send({ email: 'func@zap.test', password: 'senha-forte-1' })).body.accessToken;

    slug = (await owner().get('/cardapio/store')).body.slug;
    const cat = (await owner().post('/cardapio/categories').send({ name: 'Pizzas' })).body.id;
    ids.product = (await owner().post('/cardapio/products').send({ categoryId: cat, name: 'Calabresa', priceCents: 4500 })).body.id;
    ids.zone = (await owner().post('/cardapio/zones').send({ name: 'Centro', feeCents: 500 })).body.id;
    await owner().put('/cardapio/store').send({ isOpen: true, paymentMethods: ['CASH_ON_DELIVERY'], estimatedMinutes: 40 });
  });

  afterAll(async () => {
    await app.close();
  });

  it('sem WhatsApp conectado nada é enviado; funcionário não conecta nem desconecta', async () => {
    const before = await newOrder('(11) 91111-0000');
    expect(await wa.processPending()).toBe(0);
    expect((await owner().get('/cardapio/whatsapp')).body).toMatchObject({ available: true, connected: false, status: null });
    expect((await as(staffToken).post('/cardapio/whatsapp/connect')).status).toBe(403);
    ids.before = before.id;
  });

  it('dono conecta pelo QR Code; o que aconteceu antes não vira mensagem atrasada', async () => {
    const qr = await owner().post('/cardapio/whatsapp/connect');
    if (qr.status !== 200) throw new Error(JSON.stringify(qr.body));
    expect(qr.status).toBe(200);
    expect(qr.body).toMatchObject({ connected: false, status: 'PENDING', pairingCode: 'TEST-1234' });
    expect(qr.body.qr).toMatch(/^data:image\/png;base64,/);

    // O painel consulta enquanto mostra o QR; o dono lê com o celular e conecta.
    const ok = await owner().get('/cardapio/whatsapp');
    expect(ok.body).toMatchObject({ connected: true, status: 'CONNECTED', phone: '5511999990000', notifyEnabled: true });

    expect(await wa.processPending()).toBe(0);
    expect(sent()).toHaveLength(0);

    expect((await owner().post('/cardapio/whatsapp/test')).body).toEqual({ sent: true });
    expect(sent().pop()).toMatchObject({ number: '5511999990000', text: expect.stringContaining('estão funcionando') });
  });

  it('entrega: aprovado, em preparo, aguarda o motoboy, a caminho, entregue — uma vez cada, em ordem, com o link do pedido', async () => {
    const o = await newOrder('(21) 98888-7777');
    expect(await wa.processPending()).toBe(1);
    for (const s of ['IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY', 'COMPLETED']) {
      expect((await move(o.id, s)).status).toBe(200);
      expect(await wa.processPending()).toBe(1);
    }
    expect(await wa.processPending()).toBe(0); // não manda de novo

    const msgs = sent().filter((m) => m.number === '5521988887777');
    expect(msgs.map((m) => m.text.split('\n')[0])).toEqual([
      `✅ *Pedido #${o.number} aprovado!*`,
      `👨‍🍳 *Pedido #${o.number} em preparo*`,
      `📦 *Pedido #${o.number} pronto!*`,
      `🛵 *Pedido #${o.number} a caminho!*`,
      `🎉 *Pedido #${o.number} entregue!*`,
    ]);
    expect(msgs[0].text).toContain('Oi, Joana!');
    expect(msgs[0].text).toContain('cerca de 40 minutos');
    expect(msgs[2].text).toContain('aguarda o motoboy');
    for (const m of msgs.slice(0, 4)) expect(m.text).toContain(`Acompanhar pedido: https://loja.delivery360.test/pedido/${o.code}`);
    expect(msgs[4].text).toContain(`https://loja.delivery360.test/pedido/${o.code}`);
    expect(msgs[4].text).toContain('Conta pra gente como foi');
    // A loja vê no pedido que cada aviso saiu.
    expect(await prisma.orderStatusHistory.count({ where: { orderId: o.id, notifyResult: 'SENT' } })).toBe(5);
  });

  it('pedido avançou antes do aviso: sai só a etapa atual e a loja vê o motivo das outras', async () => {
    const o = await newOrder('(21) 97777-1212');
    await move(o.id, 'IN_PREPARATION');
    await move(o.id, 'READY');
    expect(await wa.processPending()).toBe(1);
    expect(sent().filter((m) => m.number === '5521977771212').map((m) => m.text.split('\n')[0])).toEqual([`📦 *Pedido #${o.number} pronto!*`]);
    const rows = await prisma.orderStatusHistory.findMany({ where: { orderId: o.id }, orderBy: { createdAt: 'asc' } });
    expect(rows.map((r: { status: string; notifyResult: string | null }) => [r.status, r.notifyResult])).toEqual([['PAID', 'SKIPPED'], ['IN_PREPARATION', 'SKIPPED'], ['READY', 'SENT']]);
    expect(rows[0].notifyNote).toContain('já tinha avançado');
  });

  it('mesma etapa registrada de novo (reprocessamento): não repete o aviso', async () => {
    const o = await newOrder('(21) 96666-1313');
    await move(o.id, 'IN_PREPARATION');
    expect(await wa.processPending()).toBe(1);
    await prisma.orderStatusHistory.create({ data: { orderId: o.id, status: 'IN_PREPARATION', note: 'repetido' } });
    expect(await wa.processPending()).toBe(0);
    const again = await prisma.orderStatusHistory.findFirstOrThrow({ where: { orderId: o.id, note: 'repetido' } });
    expect(again).toMatchObject({ notifyResult: 'SKIPPED', notifyNote: expect.stringContaining('já tinha sido avisada') });
    expect(sent().filter((m) => m.number === '5521966661313')).toHaveLength(1);
  });

  it('retirada: avisa que está pronto para retirar no balcão, com o link', async () => {
    const o = await newOrder('(11) 97777-1111', 'PICKUP');
    await move(o.id, 'IN_PREPARATION');
    await move(o.id, 'READY');
    await wa.processPending();
    const last = sent().filter((m) => m.number === '5511977771111').at(-1)!.text;
    expect(last).toContain('pronto para retirar no balcão');
    expect(last).toContain(`Acompanhar pedido: https://loja.delivery360.test/pedido/${o.code}`);
    await move(o.id, 'COMPLETED');
    await wa.processPending();
    expect(sent().filter((m) => m.number === '5511977771111').at(-1)!.text).toContain('Seu pedido foi retirado.');
  });

  it('motoboy: ao atribuir recebe o link do app (cliente não recebe nada); o cliente recebe a caminho (com o nome dele) e entregue', async () => {
    const courier = await owner().post('/entregas/couriers').send({ name: 'Carlos Moto', phone: '(65) 99911-2233' });
    if (courier.status !== 201) throw new Error(JSON.stringify(courier.body));
    const o = await newOrder('(65) 99860-0403');
    await wa.processPending();
    await move(o.id, 'IN_PREPARATION');
    await wa.processPending();
    await move(o.id, 'READY');
    await wa.processPending();
    const before = sent().filter((m) => m.number === '5565998600403').length;

    // O painel sabe que o WhatsApp está conectado (sem alerta).
    expect((await owner().get('/entregas/overview')).body.whatsapp).toMatchObject({ connected: true, notifyEnabled: true });

    const batch = await as(staffToken).post('/entregas/batches').send({ courierId: courier.body.id, orderIds: [o.id] });
    expect(batch.status).toBe(201);
    expect(batch.body.courierNotice).toBe('SENT');
    const link = sent().filter((m) => m.number === '5565999112233').at(-1)!;
    expect(link.text).toContain(`O pedido #${o.number} foi atribuído`);
    expect(link.text).toContain(`https://loja.delivery360.test/entregador/${courier.body.accessToken}`);
    // Atribuir não é etapa: o cliente não recebe aviso.
    await wa.processPending();
    expect(sent().filter((m) => m.number === '5565998600403')).toHaveLength(before);

    // Motoboy confirma a retirada (toque duplo) e entrega com o código (4 últimos números do telefone).
    const token = courier.body.accessToken;
    const [p1, p2] = await Promise.all([
      http().post(`/public/courier/${token}/pickup`).send({ orderIds: [o.id] }),
      http().post(`/public/courier/${token}/pickup`).send({ orderIds: [o.id] }),
    ]);
    expect([p1.status, p2.status]).toEqual([200, 200]);
    await wa.processPending();
    const done = await http().post(`/public/courier/${token}/orders/${o.id}/deliver`).send({ code: '0403', receiverName: 'Flavio' });
    expect(done.status).toBeLessThan(300);

    await wa.processPending();
    const msgs = sent().filter((m) => m.number === '5565998600403').map((m) => m.text);
    expect(msgs.map((m) => m.split('\n')[0])).toEqual([
      `✅ *Pedido #${o.number} aprovado!*`,
      `👨‍🍳 *Pedido #${o.number} em preparo*`,
      `📦 *Pedido #${o.number} pronto!*`,
      `🛵 *Pedido #${o.number} a caminho!*`,
      `🎉 *Pedido #${o.number} entregue!*`,
    ]);
    expect(msgs[3]).toContain('a caminho com Carlos');
  });

  it('motoboy sem WhatsApp da loja: a atribuição vale e o painel avisa', async () => {
    const courier = (await owner().post('/entregas/couriers').send({ name: 'Bia', phone: '(65) 98877-6655' })).body;
    const o = await newOrder('(65) 97777-0000');
    await move(o.id, 'IN_PREPARATION');
    await move(o.id, 'READY');
    FakeWhatsapp.failSend = true;
    const instance = [...FakeWhatsapp.instances.keys()][0];
    FakeWhatsapp.instances.delete(instance); // instância sumiu do servidor (caso da troca de servidor)
    try {
      const batch = await as(staffToken).post('/entregas/batches').send({ courierId: courier.id, orderIds: [o.id] });
      expect(batch.status).toBe(201);
      expect(batch.body.courierNotice).toBe('NO_WHATSAPP');
      expect((await owner().get('/entregas/overview')).body.whatsapp).toMatchObject({ connected: false });
    } finally {
      FakeWhatsapp.failSend = false;
      FakeWhatsapp.instances.set(instance, 'open');
    }
    expect((await owner().get('/cardapio/whatsapp')).body).toMatchObject({ connected: true }); // painel confere e volta a conectado
    await wa.processPending();
  });

  it('WhatsApp caiu: o aviso volta para a fila e sai quando reconecta, só a etapa atual e sem perder a ordem', async () => {
    const o = await newOrder('(11) 96666-2222');
    FakeWhatsapp.failSend = true;
    expect(await wa.processPending()).toBe(0);
    await move(o.id, 'IN_PREPARATION');
    expect(await wa.processPending()).toBe(0);
    expect(await prisma.orderStatusHistory.count({ where: { orderId: o.id, notifiedAt: null } })).toBe(1);
    FakeWhatsapp.failSend = false;
    expect(await wa.processPending()).toBe(1);
    expect(sent().filter((m) => m.number === '5511966662222').map((m) => m.text.split('\n')[0])).toEqual([`👨‍🍳 *Pedido #${o.number} em preparo*`]);
  });

  it('falha que não passa: tenta até o limite, registra "não saiu" e o rastreio continua avançando', async () => {
    const o = await newOrder('(11) 95555-3333');
    await move(o.id, 'IN_PREPARATION');
    FakeWhatsapp.failSend = true;
    try {
      for (let i = 0; i < 6; i++) await wa.processPending();
    } finally {
      FakeWhatsapp.failSend = false;
    }
    const row = await prisma.orderStatusHistory.findFirstOrThrow({ where: { orderId: o.id, status: 'IN_PREPARATION' } });
    expect(row).toMatchObject({ notifyResult: 'FAILED', notifyAttempts: 5, notifyNote: expect.stringContaining('Não saiu') });
    expect(await wa.processPending()).toBe(0); // desistiu: não tenta mais
    await move(o.id, 'READY');
    expect((await http().get(`/public/orders/${o.code}`)).body.status).toBe('READY');
    expect(await wa.processPending()).toBe(1); // a etapa seguinte sai normalmente
    // A loja vê o resultado de cada aviso no detalhe do pedido.
    const detail = await as(staffToken).get(`/cardapio/orders/${o.id}/detail`);
    const history = detail.body.statusHistory as { status: string; notifyResult: string | null }[];
    expect(history.find((h) => h.status === 'IN_PREPARATION')?.notifyResult).toBe('FAILED');
    expect(history.find((h) => h.status === 'READY')?.notifyResult).toBe('SENT');
  });

  it('outra loja usa a conexão desta (WHATSAPP_SHARED_CONNECTIONS) e desconectar lá não derruba esta', async () => {
    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const plans = (await http().get('/admin/plans').set('Authorization', `Bearer ${adminToken}`)).body;
    const plan = plans.find((p: { name: string }) => p.name === 'Essencial');
    const other = (await http().post('/admin/tenants').set('Authorization', `Bearer ${adminToken}`).send({ name: 'Loja Emprestada', planId: plan.id })).body.id;
    await http().post(`/admin/tenants/${other}/users`).set('Authorization', `Bearer ${adminToken}`).send({ name: 'Dono', email: 'dono@emprestada.test', password: 'senha-forte-1', role: 'OWNER' });
    const otherToken = (await http().post('/auth/login').send({ email: 'dono@emprestada.test', password: 'senha-forte-1' })).body.accessToken;
    const otherAs = (m: 'get' | 'delete', url: string) => http()[m](url).set('Authorization', `Bearer ${otherToken}`).set('x-tenant-id', other);
    const otherSlug = (await otherAs('get', '/cardapio/store')).body.slug;

    expect(await wa.applySharedConnections(JSON.stringify({ [otherSlug]: slug }))).toBe(1);
    expect(await wa.applySharedConnections(JSON.stringify({ [otherSlug]: slug }))).toBe(0); // repetir não muda nada
    expect((await otherAs('get', '/cardapio/whatsapp')).body).toMatchObject({ connected: true, phone: '5511999990000' });
    const mine = await prisma.whatsappAccount.findUniqueOrThrow({ where: { tenantId } });
    const lent = await prisma.whatsappAccount.findUniqueOrThrow({ where: { tenantId: other } });
    expect(lent.instanceName).toBe(mine.instanceName);
    expect(lent.createdAt.getTime()).toBeGreaterThan(mine.createdAt.getTime());

    // Loja de teste com o número emprestado: não manda mensagem para qualquer telefone digitado num pedido.
    const before = sent().length;
    expect(await wa.sendStoreText(other, '(11) 97777-1111', 'Seu pedido saiu')).toBe('NO_WHATSAPP');
    await expect(wa.sendFromStore(other, '5511977771111', 'código 1234')).rejects.toThrow('não consegue mandar');
    expect(sent().length).toBe(before);
    // Só para os números de teste liberados.
    process.env.WHATSAPP_SHARED_TEST_PHONES = '(11) 97777-1111, 11 96666-2222';
    try {
      expect(await wa.sendStoreText(other, '(11) 97777-1111', 'Seu pedido saiu')).toBe('SENT');
      expect(await wa.sendStoreText(other, '(11) 95555-0000', 'Seu pedido saiu')).toBe('NO_WHATSAPP');
    } finally {
      delete process.env.WHATSAPP_SHARED_TEST_PHONES;
    }
    // A loja dona do número continua mandando para qualquer cliente.
    expect(await wa.sendStoreText(tenantId, '(11) 95555-0000', 'Seu pedido saiu')).toBe('SENT');

    // A conta da loja que usa pode ser mais antiga que a da dona (Fornalha x Lobão): quem manda é a variável.
    await prisma.whatsappAccount.update({ where: { tenantId: other }, data: { createdAt: new Date(mine.createdAt.getTime() - 86_400_000) } });
    process.env.WHATSAPP_SHARED_CONNECTIONS = JSON.stringify({ [otherSlug]: slug });
    try {
      expect(await wa.sendStoreText(tenantId, '(11) 95555-0000', 'Seu pedido saiu')).toBe('SENT');
      expect(await wa.sendStoreText(other, '(11) 95555-0000', 'Seu pedido saiu')).toBe('NO_WHATSAPP');
      // Aviso de etapa da dona sai de verdade, sem ser pulado.
      const mineSent = sent().length;
      await newOrder('(11) 95555-7777');
      expect(await wa.processPending()).toBeGreaterThan(0);
      expect(sent().length).toBeGreaterThan(mineSent);
    } finally {
      delete process.env.WHATSAPP_SHARED_CONNECTIONS;
    }

    // Desconectar na loja que usa só solta ela; a dona continua conectada no servidor.
    await otherAs('delete', '/cardapio/whatsapp');
    expect(FakeWhatsapp.instances.get(mine.instanceName)).toBe('open');
    expect((await owner().get('/cardapio/whatsapp')).body).toMatchObject({ connected: true });
  });

  it('dono desliga os avisos ou desconecta: para de enviar', async () => {
    expect((await owner().put('/cardapio/whatsapp').send({ notifyEnabled: false })).body).toMatchObject({ notifyEnabled: false });
    await newOrder('(11) 95555-3333');
    expect(await wa.processPending()).toBe(0);
    await owner().put('/cardapio/whatsapp').send({ notifyEnabled: true });

    expect((await as(staffToken).delete('/cardapio/whatsapp')).status).toBe(403);
    expect((await owner().delete('/cardapio/whatsapp')).body).toMatchObject({ connected: false, status: null });
    await newOrder('(11) 94444-4444');
    expect(await wa.processPending()).toBe(0);
  });
});
