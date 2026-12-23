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

type BoardOrder = {
  id: string;
  status: string;
  items: { name: string; station: string | null; options: { name: string; station: string | null }[] }[];
  stations: { station: string; readyAt: string | null; printedAt: string | null; printCount: number; printError: string | null }[];
};

describe('Produção: cozinha e bar no monitor e nas impressoras (e2e)', () => {
  let app: INestApplication;
  let prisma: InstanceType<typeof PrismaService>;
  let ownerToken: string;
  let staffToken: string;
  let tenantId: string;
  const ids: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const as = (token: string) => ({
    get: (url: string) => http().get(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
    patch: (url: string) => http().patch(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
  });
  const owner = () => as(ownerToken);
  const staff = () => as(staffToken);
  const board = async (q = ''): Promise<BoardOrder[]> => (await staff().get(`/cardapio/orders/board${q}`)).body;
  const find = async (id: string) => (await board()).find((o) => o.id === id)!;
  const sell = async (items: { productId: string; quantity: number; optionIds?: string[] }[], total: number) => {
    const res = await staff().post('/cardapio/pdv/vendas').send({ items, payments: [{ key: 'PIX', amountCents: total }], kitchen: true, receipt: 'NAO_FISCAL' });
    expect(res.status).toBe(201);
    return res.body.orderId as string;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Lobão Burger Teste' })).body.id;
    for (const m of ['cardapio', 'pdv', 'salao', 'gestao']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    for (const [name, email, role] of [
      ['Lobão', 'dono@producao.test', 'OWNER'],
      ['Chapeiro', 'cozinha@producao.test', 'STAFF'],
    ]) {
      await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name, email, password: 'senha-forte-1', role });
    }
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@producao.test', password: 'senha-forte-1' })).body.accessToken;
    staffToken = (await http().post('/auth/login').send({ email: 'cozinha@producao.test', password: 'senha-forte-1' })).body.accessToken;

    await owner().get('/cardapio/store');
    // Pedido da loja só entra com a loja aberta.
    await prisma.store.update({ where: { tenantId }, data: { isOpen: true } });
    ids.lanches = (await owner().post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
    ids.bebidas = (await owner().post('/cardapio/categories').send({ name: 'Bebidas' })).body.id;
    ids.combos = (await owner().post('/cardapio/categories').send({ name: 'Combos' })).body.id;
    ids.burger = (await owner().post('/cardapio/products').send({ categoryId: ids.lanches, name: 'X-Lobão', priceCents: 3000 })).body.id;
    ids.coca = (await owner().post('/cardapio/products').send({ categoryId: ids.bebidas, name: 'Coca lata', priceCents: 700 })).body.id;
    ids.milk = (await owner().post('/cardapio/products').send({ categoryId: ids.bebidas, name: 'Milk-shake', priceCents: 1800 })).body.id;
    const g = (await owner().post(`/cardapio/products/${ids.burger}/groups`).send({ name: 'Adicionais', minSelect: 0, maxSelect: 3 })).body;
    ids.bacon = (await owner().post(`/cardapio/groups/${g.id}/options`).send({ name: 'Bacon', priceCents: 500 })).body.id;
    const combo = await owner().post('/cardapio/combos').send({
      categoryId: ids.combos,
      name: 'Combo Lobão',
      priceCents: 3500,
      steps: [
        { name: 'Lanche', minSelect: 1, maxSelect: 1, options: [{ productId: ids.burger }] },
        { name: 'Bebida', minSelect: 1, maxSelect: 1, options: [{ productId: ids.coca }] },
      ],
    });
    expect(combo.status).toBe(201);
    ids.combo = combo.body.id;
    ids.comboBurger = combo.body.optionGroups[0].options[0].id;
    ids.comboCoca = combo.body.optionGroups[1].options[0].id;
    await staff().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 0 });
  });

  afterAll(async () => {
    await app.close();
  });

  it('padrão "Tudo para a cozinha": hambúrguer e refrigerante continuam juntos na cozinha', async () => {
    const cfg = (await staff().get('/cardapio/producao')).body;
    expect(cfg).toMatchObject({ productionMode: 'KITCHEN_ONLY', kitchenOutput: 'BOTH', barOutput: 'MONITOR' });
    const id = await sell([{ productId: ids.burger, quantity: 1 }, { productId: ids.coca, quantity: 1 }], 3700);
    const o = await find(id);
    expect(o.items.map((i) => i.station)).toEqual(['KITCHEN', 'KITCHEN']);
    expect(o.stations.map((s) => s.station)).toEqual(['KITCHEN']);
  });

  it('só dono e gerente configuram; categoria Bebidas no bar e exceção por produto', async () => {
    expect((await staff().put('/cardapio/producao').send({ productionMode: 'SPLIT' })).status).toBe(403);
    expect((await owner().put('/cardapio/producao').send({ productionMode: 'XPTO' })).status).toBe(400);
    const res = await owner().put('/cardapio/producao').send({ productionMode: 'SPLIT', barOutput: 'BOTH', barPrinterModel: 'generica-58' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ productionMode: 'SPLIT', barOutput: 'BOTH', barPrinterModel: 'generica-58', barWidthMm: 58 });
    expect((await owner().put(`/cardapio/producao/categorias/${ids.bebidas}`).send({ station: 'BAR' })).status).toBe(200);
    // Milk-shake é bebida, mas é feito na cozinha.
    expect((await owner().put(`/cardapio/producao/produtos/${ids.milk}`).send({ station: 'KITCHEN' })).status).toBe(200);
    expect((await owner().put(`/cardapio/producao/produtos/${ids.milk}`).send({ station: 'SALAO' })).status).toBe(400);
  });

  it('pedido já liberado não muda quando a regra muda', async () => {
    const before = (await board()).filter((o) => o.status === 'PAID');
    expect(before.every((o) => o.stations.length === 1 && o.stations[0].station === 'KITCHEN')).toBe(true);
  });

  it('modo separado: hambúrguer na cozinha, refrigerante no bar; bar pronto não fecha o pedido', async () => {
    const id = await sell([{ productId: ids.burger, quantity: 2, optionIds: [ids.bacon] }, { productId: ids.coca, quantity: 1 }, { productId: ids.milk, quantity: 1 }], 2 * 3500 + 700 + 1800);
    ids.split = id;
    const o = await find(id);
    expect(o.items.map((i) => [i.name, i.station])).toEqual([['X-Lobão', 'KITCHEN'], ['Coca lata', 'BAR'], ['Milk-shake', 'KITCHEN']]);
    expect(o.stations.map((s) => s.station).sort()).toEqual(['BAR', 'KITCHEN']);

    const bar = await staff().post(`/cardapio/orders/${id}/estacoes/bar/pronto`);
    expect(bar.status).toBe(200);
    expect(bar.body.status).toBe('IN_PREPARATION');
    // Aviso "pronto" no WhatsApp do cliente sai da etapa READY do histórico: só uma estação pronta não cria.
    expect(await prisma.orderStatusHistory.count({ where: { orderId: id, status: 'READY' } })).toBe(0);
    const kitchen = await staff().post(`/cardapio/orders/${id}/estacoes/KITCHEN/pronto`);
    expect(kitchen.body.status).toBe('READY');
    await staff().post(`/cardapio/orders/${id}/estacoes/KITCHEN/pronto`); // toque repetido
    expect(await prisma.orderStatusHistory.count({ where: { orderId: id, status: 'READY' } })).toBe(1);

    // Venda única: um pedido, um total, um pagamento.
    const order = await prisma.order.findUniqueOrThrow({ where: { id }, include: { payments: true, items: true } });
    expect(order.totalCents).toBe(9500);
    expect(order.items).toHaveLength(3);
    expect(await prisma.order.count({ where: { tenantId, number: order.number } })).toBe(1);
  });

  it('desfazer pronto só enquanto o pedido inteiro não terminou', async () => {
    const id = await sell([{ productId: ids.burger, quantity: 1 }, { productId: ids.coca, quantity: 1 }], 3700);
    await staff().post(`/cardapio/orders/${id}/estacoes/BAR/pronto`);
    const undo = await staff().post(`/cardapio/orders/${id}/estacoes/BAR/desfazer-pronto`);
    expect(undo.status).toBe(200);
    expect(undo.body.stations.find((s: { station: string }) => s.station === 'BAR').readyAt).toBeNull();
    expect((await staff().post(`/cardapio/orders/${ids.split}/estacoes/BAR/desfazer-pronto`)).status).toBe(409);
  });

  it('pedido só de bebida vai só para o bar (sem comanda vazia na cozinha)', async () => {
    const id = await sell([{ productId: ids.coca, quantity: 3 }], 2100);
    const o = await find(id);
    expect(o.stations.map((s) => s.station)).toEqual(['BAR']);
    expect((await staff().post(`/cardapio/orders/${id}/estacoes/KITCHEN/imprimir`).send({})).status).toBe(404);
  });

  it('combo: o refrigerante do combo vai para o bar e o lanche fica na cozinha', async () => {
    const id = await sell([{ productId: ids.combo, quantity: 2, optionIds: [ids.comboBurger, ids.comboCoca] }], 7000);
    const o = await find(id);
    expect(o.items[0].station).toBe('KITCHEN');
    const opts = Object.fromEntries(o.items[0].options.map((x) => [x.name, x.station]));
    expect(opts).toEqual({ 'X-Lobão': null, 'Coca lata': 'BAR' });
    expect(o.stations.map((s) => s.station).sort()).toEqual(['BAR', 'KITCHEN']);
  });

  it('comanda automática sai uma vez só, mesmo com duas telas na mesma fila; reimpressão marcada', async () => {
    const id = ids.split;
    const [a, b] = await Promise.all([
      staff().post(`/cardapio/orders/${id}/estacoes/BAR/imprimir`).send({}),
      staff().post(`/cardapio/orders/${id}/estacoes/BAR/imprimir`).send({}),
    ]);
    expect([a.body.print, b.body.print].sort()).toEqual([false, true]);
    const again = await staff().post(`/cardapio/orders/${id}/estacoes/BAR/imprimir`).send({ reprint: true });
    expect(again.body).toMatchObject({ print: true, reprint: true, printCount: 2 });
  });

  it('impressora falhou: fica pendente com o aviso e a próxima tentativa imprime de novo', async () => {
    const id = ids.split;
    const failed = await staff().post(`/cardapio/orders/${id}/estacoes/BAR/falha-impressao`).send({ reason: 'Sem papel' });
    expect(failed.body.stations.find((s: { station: string }) => s.station === 'BAR')).toMatchObject({ printedAt: null, printError: 'Sem papel' });
    const retry = await staff().post(`/cardapio/orders/${id}/estacoes/BAR/imprimir`).send({});
    expect(retry.body).toMatchObject({ print: true, reprint: true, printCount: 3 });
    const o = await find(id);
    expect(o.stations.find((s) => s.station === 'BAR')!.printError).toBeNull();
  });

  it('sinal da impressora: a tela que imprime para o bar avisa que está ligada', async () => {
    await board('?impressora=BAR');
    const cfg = (await owner().get('/cardapio/producao')).body;
    expect(cfg.printerSeenAt.BAR).toBeTruthy();
    expect(cfg.printerSeenAt.KITCHEN).toBeUndefined();
  });

  it('cancelamento avisa só as estações que já tinham recebido a comanda', async () => {
    const id = await sell([{ productId: ids.burger, quantity: 1 }, { productId: ids.coca, quantity: 1 }], 3700);
    await find(id);
    await staff().post(`/cardapio/orders/${id}/estacoes/BAR/imprimir`).send({});
    expect((await owner().patch(`/cardapio/orders/${id}/status`).send({ status: 'CANCELLED', note: 'Cliente desistiu' })).status).toBe(200);
    expect((await staff().post(`/cardapio/orders/${id}/estacoes/BAR/aviso-cancelado`)).body.print).toBe(true);
    expect((await staff().post(`/cardapio/orders/${id}/estacoes/BAR/aviso-cancelado`)).body.print).toBe(false);
    expect((await staff().post(`/cardapio/orders/${id}/estacoes/KITCHEN/aviso-cancelado`)).body.print).toBe(false);
  });

  it('nova rodada da mesa: só a estação afetada recebe', async () => {
    const t = (await owner().post('/cardapio/salao/tables/bulk').send({ count: 1 })).body;
    const tableId = (Array.isArray(t) ? t[0] : t.tables?.[0] ?? (await owner().get('/cardapio/salao/tables')).body.tables[0]).id;
    const r1 = await staff().post(`/cardapio/salao/tables/${tableId}/orders`).send({ people: 2, items: [{ productId: ids.burger, quantity: 1 }, { productId: ids.coca, quantity: 2 }] });
    expect(r1.status).toBe(201);
    const r2 = await staff().post(`/cardapio/salao/tables/${tableId}/orders`).send({ items: [{ productId: ids.coca, quantity: 1 }] });
    expect(r2.status).toBe(201);
    expect((await find(r1.body.orderId)).stations.map((s) => s.station).sort()).toEqual(['BAR', 'KITCHEN']);
    expect((await find(r2.body.orderId)).stations.map((s) => s.station)).toEqual(['BAR']);
  });

  it('item de app sem produto correspondente vai para a cozinha', async () => {
    const o = await prisma.order.findFirstOrThrow({ where: { tenantId, id: ids.split } });
    const ext = await prisma.order.create({
      data: {
        tenantId,
        number: 9999,
        trackingCode: `ext-${Date.now()}`,
        customerId: o.customerId,
        type: 'DELIVERY',
        status: 'PAID',
        customerName: 'Cliente iFood',
        customerPhone: '',
        subtotalCents: 1000,
        deliveryFeeCents: 0,
        totalCents: 1000,
        paymentMethod: 'APP_ONLINE',
        channel: 'IFOOD',
        items: { create: [{ name: 'Item que não existe no cardápio', unitPriceCents: 1000, quantity: 1, totalCents: 1000 }] },
      },
    });
    const b = await find(ext.id);
    expect(b.items[0].station).toBe('KITCHEN');
    expect(b.stations.map((s) => s.station)).toEqual(['KITCHEN']);
  });
});
