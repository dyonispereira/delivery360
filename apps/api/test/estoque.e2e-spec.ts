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

describe('Estoque: compra, produção do preparo, venda pela ficha técnica (e2e)', () => {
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
    delete: (url: string) => http().delete(url).set('Authorization', `Bearer ${token}`).set('x-tenant-id', tenantId),
  });
  const owner = () => as(ownerToken);
  const sync = () => app.get(GestaoSyncService).processPending(tenantId);
  const item = async (name: string) => (await owner().get('/estoque/itens')).body.find((i: { name: string }) => i.name === name);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);

    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    tenantId = (await admin(http().post('/admin/tenants')).send({ name: 'Burger do Estoque' })).body.id;
    for (const m of ['cardapio', 'pdv', 'gestao']) await admin(http().put(`/admin/tenants/${tenantId}/modules/${m}`)).send({ active: true });
    for (const [name, email, role] of [
      ['Dono', 'dono@estoque.test', 'OWNER'],
      ['Caixa', 'caixa@estoque.test', 'STAFF'],
    ]) {
      await admin(http().post(`/admin/tenants/${tenantId}/users`)).send({ name, email, password: 'senha-forte-1', role });
    }
    ownerToken = (await http().post('/auth/login').send({ email: 'dono@estoque.test', password: 'senha-forte-1' })).body.accessToken;
    staffToken = (await http().post('/auth/login').send({ email: 'caixa@estoque.test', password: 'senha-forte-1' })).body.accessToken;
    await owner().get('/cardapio/store');
    // Pedido da loja só entra com a loja aberta.
    await prisma.store.update({ where: { tenantId }, data: { isOpen: true } });
    ids.cat = (await owner().post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
  });

  afterAll(async () => {
    await app.close();
  });

  it('compra do mercado: itens entram no estoque e viram UMA conta a pagar (sem duplicar)', async () => {
    expect((await as(staffToken).get('/estoque/itens')).status).toBe(403);
    const res = await owner()
      .post('/estoque/compras')
      .send({
        supplier: 'Atacadão',
        date: '2026-12-03',
        accountCode: '3.1',
        paid: false,
        dueDate: '2026-12-10',
        items: [
          { name: 'Coxão duro', unit: 'KG', qty: 6, totalCents: 25794 },
          { name: 'Ponta de peito', unit: 'KG', qty: 4, totalCents: 15196 },
          { name: 'Pão brioche', unit: 'UN', qty: 100, totalCents: 15000 },
        ],
      });
    expect(res.status).toBe(201);
    expect(res.body.totalCents).toBe(55990);
    expect(res.body.priceAlert).toEqual({ items: [], products: [] }); // 1ª compra: nada para comparar
    ids.purchase = res.body.id;
    expect(await item('Coxão duro')).toMatchObject({ unit: 'KG', qtyMilli: 6000, avgCostCents: 4299 });
    expect(await item('Pão brioche')).toMatchObject({ qtyMilli: 100000, avgCostCents: 150 });

    await sync();
    await sync();
    const entries = await prisma.financialEntry.findMany({ where: { tenantId, source: 'estoque' }, include: { account: true } });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ type: 'PAYABLE', amountCents: 55990, status: 'OPEN', counterparty: 'Atacadão' });
    expect(entries[0].account.code).toBe('3.1');
  });

  it('segunda compra mais cara: custo médio ponderado e a ficha técnica acompanha', async () => {
    ids.pao = (await item('Pão brioche')).id;
    const lanche = await owner()
      .post('/cardapio/products')
      .send({ categoryId: ids.cat, name: 'Pão na chapa', priceCents: 800, costItems: [{ name: 'Pão', kind: 'INGREDIENT', costCents: 1, stockItemId: ids.pao, stockQty: 1 }] });
    expect(lanche.body.costItems[0]).toMatchObject({ costCents: 150, stockItemId: ids.pao, stockQty: 1 });
    ids.chapa = lanche.body.id;
    const mais = await owner().post('/estoque/compras').send({ date: '2026-12-04', accountCode: '3.1', paid: true, items: [{ itemId: ids.pao, qty: 100, totalCents: 17000 }] });
    expect(await item('Pão brioche')).toMatchObject({ qtyMilli: 200000, avgCostCents: 160 });
    // Alerta de preço: o pão subiu 13,33% (R$ 1,50 → R$ 1,70) e o lanche perdeu margem.
    expect(mais.body.priceAlert.items).toEqual([expect.objectContaining({ name: 'Pão brioche', beforeCents: 150, paidCents: 170, upBps: 1333 })]);
    expect(mais.body.priceAlert.products).toEqual([
      expect.objectContaining({ name: 'Pão na chapa', priceCents: 800, costBeforeCents: 150, costAfterCents: 160, marginBeforeBps: 8125, marginAfterBps: 8000, suggestedPriceCents: 890 }),
    ]);
    const p = await prisma.product.findUnique({ where: { id: ids.chapa } });
    expect((p!.costItems as { costCents: number }[])[0].costCents).toBe(160);
  });

  it('produção do blend: tira a carne do estoque e entra o hambúrguer pronto com o custo real', async () => {
    const coxao = (await item('Coxão duro')).id;
    const ponta = (await item('Ponta de peito')).id;
    const prep = await owner()
      .post('/cardapio/preparos')
      .send({
        name: 'Hambúrguer da casa',
        yieldQty: 100,
        yieldLabel: 'hambúrguer de 100 g',
        inputs: [
          { name: 'Coxão duro', qty: 6, unit: 'KG', priceCents: 0, stockItemId: coxao },
          { name: 'Ponta de peito', qty: 4, unit: 'KG', priceCents: 0, stockItemId: ponta },
        ],
      });
    expect(prep.status).toBe(201);
    expect(prep.body.unitCostCents).toBe(410); // preço veio do custo médio do estoque
    ids.prep = prep.body.id;

    // Meia receita: 50 hambúrgueres
    const prod = await owner().post('/estoque/producao').send({ prepId: ids.prep, qty: 50 });
    expect(prod.status).toBe(201);
    expect(prod.body).toMatchObject({ costCents: 20495, unitCostCents: 409.9, item: { name: 'Hambúrguer da casa', unit: 'UN', qtyMilli: 50000 } });
    expect(await item('Coxão duro')).toMatchObject({ qtyMilli: 3000 });
    expect(await item('Ponta de peito')).toMatchObject({ qtyMilli: 2000 });
    const list = (await owner().get('/cardapio/preparos')).body;
    expect(list[0].stockItemId).toBe(prod.body.item.id);
  });

  it('venda no balcão tira pela ficha técnica; quanto dá para montar; cancelamento devolve', async () => {
    const xb = await owner()
      .post('/cardapio/products')
      .send({
        categoryId: ids.cat,
        name: 'X-Duplo',
        priceCents: 3500,
        costItems: [
          { name: 'Hambúrguer', kind: 'INGREDIENT', costCents: 0, prepId: ids.prep, prepQty: 2 },
          { name: 'Pão', kind: 'INGREDIENT', costCents: 0, stockItemId: ids.pao, stockQty: 1 },
        ],
      });
    ids.xb = xb.body.id;
    let montar = (await owner().get('/estoque/montar')).body;
    expect(montar.find((m: { name: string }) => m.name === 'X-Duplo')).toMatchObject({ units: 25, limitedBy: 'Hambúrguer da casa' });
    expect(montar.find((m: { name: string }) => m.name === 'Pão na chapa')).toMatchObject({ units: 200 });

    await owner().post('/cardapio/pdv/caixa/abrir').send({ openingCents: 0 });
    const sale = await owner()
      .post('/cardapio/pdv/vendas')
      .send({ items: [{ productId: ids.xb, quantity: 3 }], payments: [{ key: 'PIX', amountCents: 10500 }], kitchen: false, receipt: 'NAO_FISCAL' });
    expect(sale.status).toBe(201);
    await sync();
    await sync();
    expect(await item('Hambúrguer da casa')).toMatchObject({ qtyMilli: 44000 });
    expect(await item('Pão brioche')).toMatchObject({ qtyMilli: 197000 });
    montar = (await owner().get('/estoque/montar')).body;
    expect(montar.find((m: { name: string }) => m.name === 'X-Duplo').units).toBe(22);

    await owner().post(`/cardapio/pdv/vendas/${sale.body.orderId}/cancelar`).send({ reason: 'Cliente desistiu da compra' });
    await sync();
    await sync();
    expect(await item('Hambúrguer da casa')).toMatchObject({ qtyMilli: 50000 });
    expect(await item('Pão brioche')).toMatchObject({ qtyMilli: 200000 });
  });

  it('contagem e perda acertam o saldo; compra cancelada sai do estoque e da conta a pagar', async () => {
    const pao = await owner().post(`/estoque/itens/${ids.pao}/contagem`).send({ countedQty: 190, kind: 'PERDA', note: 'Pão mofado' });
    expect(pao.body.qtyMilli).toBe(190000);
    const moves = (await owner().get(`/estoque/itens/${ids.pao}/movimentos`)).body;
    expect(moves[0]).toMatchObject({ kind: 'PERDA', qtyMilli: -10000, note: 'Pão mofado' });

    // Compra já usada (a carne virou blend): não cancela, para o estoque não ficar negativo.
    const blocked = await owner().delete(`/estoque/compras/${ids.purchase}`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toContain('já foi usada');
    expect(await item('Coxão duro')).toMatchObject({ qtyMilli: 3000 });

    // Compra lançada errado e ainda não usada: cancela, sai do estoque e da conta a pagar.
    const wrong = await owner()
      .post('/estoque/compras')
      .send({ supplier: 'Atacadão', date: '2026-12-04', accountCode: '3.1', paid: false, items: [{ itemId: (await item('Coxão duro')).id, qty: 2, totalCents: 9000 }] });
    expect(wrong.status).toBe(201);
    const c = await owner().delete(`/estoque/compras/${wrong.body.id}`);
    expect(c.status).toBe(200);
    expect(await item('Coxão duro')).toMatchObject({ qtyMilli: 3000 });
    await sync();
    const entry = await prisma.financialEntry.findFirst({ where: { tenantId, externalKey: `estoque:compra:${wrong.body.id}` } });
    expect(entry!.status).toBe('CANCELLED');
  });

  it('compra errada cancelada: o custo médio volta ao que era', async () => {
    const carne = await item('Coxão duro');
    const antes = carne.avgCostCents;
    const errada = await owner()
      .post('/estoque/compras')
      .send({ supplier: 'Digitação errada', date: '2026-12-04', accountCode: '3.1', paid: false, items: [{ itemId: carne.id, qty: 3, totalCents: 300000 }] });
    expect(errada.status).toBe(201);
    expect((await item('Coxão duro')).avgCostCents).toBeGreaterThan(antes * 5);
    expect((await owner().delete(`/estoque/compras/${errada.body.id}`)).status).toBe(200);
    expect(await item('Coxão duro')).toMatchObject({ qtyMilli: carne.qtyMilli, avgCostCents: antes });
  });

  it('vende acima do saldo, registra falta e mantém o produto disponível', async () => {
    await owner().put('/cardapio/store').send({ blockOutOfStock: true, isOpen: true });
    const sale = await owner().post('/cardapio/pdv/vendas').send({
      items: [{ productId: ids.xb, quantity: 26 }],
      payments: [{ key: 'PIX', amountCents: 3500 * 26 }], kitchen: false, receipt: 'NAO_FISCAL',
    });
    expect(sale.status).toBe(201);
    await sync();
    expect((await owner().get('/estoque/montar')).body.find((m: { name: string }) => m.name === 'X-Duplo').units).toBe(0);
    const slug = (await owner().get('/cardapio/store')).body.slug;
    const menu = (await http().get(`/public/stores/${slug}`)).body;
    const xb = menu.categories.flatMap((c: { products: { id: string; available: boolean }[] }) => c.products).find((p: { id: string }) => p.id === ids.xb);
    expect(xb.available).toBe(true);
    expect(await prisma.stockMove.findFirst({ where: { tenantId, kind: 'VENDA', alert: 'SEM_ESTOQUE', balanceAfterMilli: { lt: 0 } } })).not.toBeNull();
  });

  it('lança movimentos avulsos idempotentes e mostra o déficit valorizado no relatório', async () => {
    const created = await owner().post('/estoque/itens').send({ name: 'Leite para teste', unit: 'L', minQty: 1, referenceCostCents: 1000 });
    expect(created.status).toBe(201);
    const path = `/estoque/itens/${created.body.id}/movimentos`;
    const entry = { requestId: 'f922dc80-6871-4ace-8fc3-e8eac7b6982b', kind: 'ENTRADA_AVULSA', qty: 1, note: 'Saldo inicial' };
    const exit = { requestId: 'e8ae2f39-3f63-4dbf-a95f-c7597b742a01', kind: 'SAIDA_AVULSA', qty: 2, note: 'Consumo interno' };
    expect((await owner().post(path).send(entry)).body.qtyMilli).toBe(1000);
    expect((await owner().post(path).send(exit)).body.qtyMilli).toBe(-1000);
    expect((await owner().post(path).send(exit)).body.qtyMilli).toBe(-1000);
    const moves = (await owner().get(path)).body;
    expect(moves).toHaveLength(2);
    expect(moves.find((m: { kind: string }) => m.kind === 'SAIDA_AVULSA')).toMatchObject({ balanceAfterMilli: -1000, alert: 'SEM_ESTOQUE', unitCostCents: 1000 });
    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const report = await owner().get(`/estoque/relatorio?from=${day}&to=${day}`);
    expect(report.status).toBe(200);
    expect(report.body.totals).toContainEqual({ kind: 'SAIDA_AVULSA', count: 1, inCents: 0, outCents: 2000 });
  });

  it('adicional com porção do estoque: custo calculado, acompanha a compra e a venda baixa a porção', async () => {
    const compra = await owner()
      .post('/estoque/compras')
      .send({ date: '2026-12-14', accountCode: '3.1', paid: true, items: [{ name: 'Bacon em cubos', unit: 'KG', qty: 1, totalCents: 2000 }] });
    expect(compra.status).toBe(201);
    const bacon = (await item('Bacon em cubos')).id;
    const lanche = (await owner().post('/cardapio/products').send({ categoryId: ids.cat, name: 'X-Bacon', priceCents: 3000 })).body.id;
    const grupo = (await owner().post(`/cardapio/products/${lanche}/groups`).send({ name: 'Extras', minSelect: 0, maxSelect: 3 })).body.id;
    // R$ 20/kg × 50 g = R$ 1,00 (o custo digitado é ignorado quando há porção)
    const extra = await owner()
      .post(`/cardapio/groups/${grupo}/options`)
      .send({ name: 'Bacon extra', priceCents: 600, costCents: 999, costItems: [{ name: 'Bacon', kind: 'INGREDIENT', costCents: 0, stockItemId: bacon, stockQty: 0.05 }] });
    expect(extra.status).toBe(201);
    expect(extra.body).toMatchObject({ costCents: 100 });
    expect(extra.body.costItems[0]).toMatchObject({ stockItemId: bacon, stockQty: 0.05, costCents: 100 });

    // compra mais cara: 1 kg a R$ 20 + 1 kg a R$ 40 = R$ 30/kg → porção de 50 g = R$ 1,50
    await owner().post('/estoque/compras').send({ date: '2026-12-14', accountCode: '3.1', paid: true, items: [{ itemId: bacon, qty: 1, totalCents: 4000 }] });
    expect((await prisma.option.findUniqueOrThrow({ where: { id: extra.body.id } })).costCents).toBe(150);

    // venda com 2 lanches e o adicional: baixa 100 g de bacon e o custo do pedido inclui o adicional
    const sale = await owner()
      .post('/cardapio/pdv/vendas')
      .send({ items: [{ productId: lanche, quantity: 2, optionIds: [extra.body.id] }], payments: [{ key: 'PIX', amountCents: 7200 }], kitchen: false, receipt: 'NAO_FISCAL' });
    expect(sale.status).toBe(201);
    await sync();
    await sync();
    expect(await item('Bacon em cubos')).toMatchObject({ qtyMilli: 1900 });
    const orderItem = await prisma.orderItem.findFirstOrThrow({ where: { orderId: sale.body.orderId } });
    expect(orderItem.unitCostCents).toBe(150);

    // voltar para o custo digitado: a porção sai e a venda não baixa mais
    const manual = await owner().patch(`/cardapio/options/${extra.body.id}`).send({ costCents: 120, costItems: [] });
    expect(manual.body).toMatchObject({ costCents: 120, costItems: [] });
  });

  it('compra por embalagem: óleo de 900 ml e caixa de 15 cervejas dividem o preço pelo conteúdo real', async () => {
    const oleo = await owner().post('/estoque/itens').send({ name: 'Óleo de soja', unit: 'ML', packName: 'Garrafa', packSize: 900 });
    expect(oleo.body).toMatchObject({ packName: 'Garrafa', packSizeMilli: 900_000 });
    const cerveja = await owner().post('/estoque/itens').send({ name: 'Cerveja Original', unit: 'UN', packName: 'Caixa', packSize: 15 });
    const azeite = await owner().post('/estoque/itens').send({ name: 'Azeite', unit: 'L' });
    const res = await owner()
      .post('/estoque/compras')
      .send({
        date: '2026-12-14',
        accountCode: '3.1',
        paid: true,
        items: [
          { itemId: oleo.body.id, packs: 1, packSize: 900, packUnit: 'ML', totalCents: 799 },
          { itemId: cerveja.body.id, packs: 2, packSize: 15, packName: 'Caixa', totalCents: 11000 },
          { itemId: azeite.body.id, packs: 1, packSize: 500, packUnit: 'ML', totalCents: 2990 },
        ],
      });
    expect(res.status).toBe(201);
    expect(res.body.items[1]).toMatchObject({ qtyMilli: 30_000, packs: 2, packSize: 15, packName: 'Caixa' });
    expect(await item('Óleo de soja')).toMatchObject({ qtyMilli: 900_000, avgCostCents: 0.8878 });
    expect(await item('Cerveja Original')).toMatchObject({ qtyMilli: 30_000, avgCostCents: 366.6667 });
    expect(await item('Azeite')).toMatchObject({ qtyMilli: 500, avgCostCents: 5980 });

    // ficha técnica: 100 ml de óleo = R$ 0,89; 1 cerveja = R$ 3,67
    const porcao = await owner()
      .post('/cardapio/products')
      .send({
        categoryId: ids.cat,
        name: 'Batata + cerveja',
        priceCents: 3000,
        costItems: [
          { name: 'Óleo', kind: 'INGREDIENT', costCents: 0, stockItemId: oleo.body.id, stockQty: 100 },
          { name: 'Cerveja', kind: 'PRODUCT', costCents: 0, stockItemId: cerveja.body.id, stockQty: 1 },
        ],
      });
    expect(porcao.body.costItems.map((c: { costCents: number }) => c.costCents)).toEqual([89, 367]);

    // preparo com item em ml: o preço fracionado é aceito e o custo fecha certo
    const molho = await owner()
      .post('/cardapio/preparos')
      .send({ name: 'Molho frito', yieldQty: 10, inputs: [{ name: 'Óleo', qty: 1000, unit: 'ML', priceCents: 0.8878, stockItemId: oleo.body.id }] });
    expect(molho.status).toBe(201);
    expect(molho.body.unitCostCents).toBe(89);

    // conteúdo zero, medida errada ou linha sem quantidade são recusados
    for (const bad of [
      { itemId: oleo.body.id, packs: 1, packSize: 0, totalCents: 799 },
      { itemId: oleo.body.id, packs: 1, packSize: 1, packUnit: 'KG', totalCents: 799 },
      { itemId: oleo.body.id, totalCents: 799 },
    ]) {
      const r = await owner().post('/estoque/compras').send({ date: '2026-12-14', accountCode: '3.1', paid: true, items: [bad] });
      expect(r.status).toBe(400);
    }
  });
  it('editar item: nome e medida; ml → L converte saldo, custo, embalagem, fichas, preparos, movimentos e compras', async () => {
    const oleo = await item('Óleo de soja');
    // adicional com porção de 20 ml de óleo
    const pastel = (await owner().post('/cardapio/products').send({ categoryId: ids.cat, name: 'Pastel', priceCents: 1000 })).body.id;
    const grupo = (await owner().post(`/cardapio/products/${pastel}/groups`).send({ name: 'Extras', minSelect: 0, maxSelect: 1 })).body.id;
    const extra = (
      await owner().post(`/cardapio/groups/${grupo}/options`).send({ name: 'Mais fritura', priceCents: 100, costItems: [{ name: 'Óleo', kind: 'INGREDIENT', costCents: 0, stockItemId: oleo.id, stockQty: 20 }] })
    ).body;
    expect(extra.costCents).toBe(18);
    // prévia: o que muda e o que não dá
    const plan = await owner().get(`/estoque/itens/${oleo.id}/troca-medida?para=L`);
    expect(plan.body).toMatchObject({ canChange: true, converts: true, factor: 0.001, products: ['Batata + cerveja', 'Pastel: Mais fritura'], preps: ['Molho frito'] });
    const bad = await owner().get(`/estoque/itens/${oleo.id}/troca-medida?para=UN`);
    expect(bad.body).toMatchObject({ canChange: false });
    expect(bad.body.reason).toContain('Crie um item novo');
    expect((await owner().patch(`/estoque/itens/${oleo.id}`).send({ unit: 'UN' })).status).toBe(400);

    const res = await owner().patch(`/estoque/itens/${oleo.id}`).send({ name: 'Óleo de soja (L)', unit: 'L' });
    expect(res.status).toBe(200);
    expect(await item('Óleo de soja (L)')).toMatchObject({ unit: 'L', qtyMilli: 900, packSizeMilli: 900, avgCostCents: 887.8 });
    const product = await prisma.product.findFirstOrThrow({ where: { tenantId, name: 'Batata + cerveja' } });
    expect((product.costItems as { stockItemId?: string; stockQty?: number; costCents: number }[]).find((c) => c.stockItemId === oleo.id)).toMatchObject({ stockQty: 0.1, costCents: 89 });
    const opt = await prisma.option.findUniqueOrThrow({ where: { id: extra.id } });
    expect((opt.costItems as { stockQty?: number }[])[0]).toMatchObject({ stockQty: 0.02 });
    expect(opt.costCents).toBe(18);
    const prep = await prisma.prep.findFirstOrThrow({ where: { tenantId, name: 'Molho frito' } });
    expect(prep.inputs).toEqual([expect.objectContaining({ qty: 1, unit: 'L', priceCents: 887.8 })]);
    expect(prep.unitCostCents).toBe(89);
    const moves = (await owner().get(`/estoque/itens/${oleo.id}/movimentos`)).body;
    expect(moves[0]).toMatchObject({ qtyMilli: 900, balanceAfterMilli: 900 });
    expect(moves[0].unitCostCents).toBeCloseTo(887.8, 4);

    // a compra foi convertida: cancelar tira 0,9 L (e não 900 L)
    const purchase = await prisma.stockPurchase.findFirstOrThrow({ where: { tenantId, items: { array_contains: [{ itemId: oleo.id }] } } });
    expect((purchase.items as { itemId: string; unit: string; qtyMilli: number }[]).find((l) => l.itemId === oleo.id)).toMatchObject({ unit: 'L', qtyMilli: 900 });

    // item sem uso nem movimento pode trocar para qualquer medida
    const novo = await owner().post('/estoque/itens').send({ name: 'Guardanapo', unit: 'KG' });
    expect((await owner().patch(`/estoque/itens/${novo.body.id}`).send({ unit: 'UN' })).body).toMatchObject({ unit: 'UN' });
  });
  it('blend por percentual: peso previsto, produção com peso real e relatório de proporção', async () => {
    const patinho = (await owner().post('/estoque/itens').send({ name: 'Patinho', unit: 'KG', referenceCostCents: 4000 })).body.id;
    const bacon = (await owner().post('/estoque/itens').send({ name: 'Bacon', unit: 'KG', referenceCostCents: 3000 })).body.id;
    const base = { name: 'Blend 60/40', yieldQty: 10, blendUnitGrams: 100 };

    const torto = await owner().post('/cardapio/preparos').send({
      ...base,
      inputs: [
        { name: 'Patinho', qty: 1, unit: 'KG', priceCents: 0, stockItemId: patinho, pct: 60 },
        { name: 'Bacon', qty: 1, unit: 'KG', priceCents: 0, stockItemId: bacon, pct: 25 },
      ],
    });
    expect(torto.status).toBe(400);
    expect(torto.body.message).toContain('Faltam 15%');

    // A quantidade enviada é ignorada: o servidor recalcula pelo percentual (10 x 100 g = 1 kg).
    const prep = await owner().post('/cardapio/preparos').send({
      ...base,
      inputs: [
        { name: 'Patinho', qty: 99, unit: 'KG', priceCents: 0, stockItemId: patinho, pct: 60 },
        { name: 'Bacon', qty: 99, unit: 'KG', priceCents: 0, stockItemId: bacon, pct: 40 },
      ],
    });
    expect(prep.status).toBe(201);
    expect(prep.body.blendUnitGrams).toBe(100);
    expect(prep.body.inputs.map((i: { qty: number; pct: number }) => [i.qty, i.pct])).toEqual([[0.6, 60], [0.4, 40]]);
    expect(prep.body.unitCostCents).toBe(360); // (0,6 x 40 + 0,4 x 30) / 10

    const fora = await owner().post('/estoque/producao').send({ prepId: prep.body.id, qty: 10, used: [{ index: 5, qty: 1 }] });
    expect(fora.status).toBe(400);

    // Lote 1: usou 0,7 kg de patinho e 0,4 kg de bacon (110 g por hambúrguer). Lote 2: sem pesar.
    const lote = await owner().post('/estoque/producao').send({ prepId: prep.body.id, qty: 10, used: [{ index: 0, qty: 0.7 }] });
    expect(lote.status).toBe(201);
    expect(lote.body.lot).toMatchObject({ plannedCents: 3600, realCents: 4000, realPct: [63.6, 36.4], avgUnitGrams: 110 });
    expect(lote.body.costCents).toBe(4000);
    expect(await item('Patinho')).toMatchObject({ qtyMilli: -700 });
    expect((await owner().post('/estoque/producao').send({ prepId: prep.body.id, qty: 10 })).status).toBe(201);
    expect(await item('Patinho')).toMatchObject({ qtyMilli: -1300 });

    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const rel = await owner().get(`/estoque/producao/proporcao?from=${day}&to=${day}`);
    expect(rel.status).toBe(200);
    const row = rel.body.find((r: { prepName: string }) => r.prepName === 'Blend 60/40');
    expect(row).toMatchObject({ lots: 2, lotsWithActual: 1, adherencePct: 96.4, targetUnitGrams: 100, avgUnitGrams: 110, extraCents: 400 });
    expect(row.lines.map((l: { name: string; targetPct: number; realPct: number }) => [l.name, l.targetPct, l.realPct])).toEqual([['Patinho', 60, 63.6], ['Bacon', 40, 36.4]]);
    expect((await as(staffToken).get(`/estoque/producao/proporcao?from=${day}&to=${day}`)).status).toBe(403);
  });
  it('perda e uso e consumo: saem do estoque, mudam de linha na DRE (memo) e aparecem no relatório', async () => {
    const before = await item('Pão brioche');
    const requestId = '0b6d4a50-1c2e-4f7a-9a3b-6c1d2e3f4a5b';
    const body = { kind: 'PERDA', reason: 'VENCIDO', note: 'Lote de ontem', requestId, items: [{ itemId: before.id, qty: 4 }, { itemId: before.id, qty: 1 }] };
    expect((await as(staffToken).post('/estoque/baixas').send(body)).status).toBe(403);
    expect((await owner().post('/estoque/baixas').send({ ...body, reason: 'INVENTADO' })).status).toBe(400);
    const first = await owner().post('/estoque/baixas').send(body);
    expect(first.status).toBe(201);
    const again = await owner().post('/estoque/baixas').send(body);
    expect(again.body.id).toBe(first.body.id);
    const pao = await item('Pão brioche');
    expect(pao.qtyMilli).toBe(before.qtyMilli - 5000);
    expect(first.body.items).toHaveLength(1);
    expect(first.body.items[0]).toMatchObject({ qtyMilli: 5000, accountCode: '3.1' });
    const cost = first.body.totalCents;
    expect(cost).toBeGreaterThan(0);

    expect((await owner().post('/estoque/baixas').send({ kind: 'USO_CONSUMO', reason: 'OUTRO', requestId: '1c7e5b61-2d3f-4a8b-8b4c-7d2e3f4a5b6c', items: [{ itemId: before.id, qty: 1 }] })).status).toBe(400);
    const uso = await owner().post('/estoque/baixas').send({ kind: 'USO_CONSUMO', reason: 'REFEICAO_EQUIPE', requestId: '2d8f6c72-3e4a-4b9c-9c5d-8e3f4a5b6c7d', items: [{ itemId: before.id, qty: 2 }] });
    expect(uso.status).toBe(201);

    await sync();
    const entries = await prisma.financialEntry.findMany({ where: { tenantId, externalKey: { startsWith: `estoque:baixa:${first.body.id}` } }, include: { account: true } });
    expect(entries.map((e: { account: { code: string }; type: string; amountCents: number; memo: boolean }) => [e.account.code, e.type, e.amountCents, e.memo]).sort()).toEqual([
      ['3.1', 'RECEIVABLE', cost, true],
      ['3.4', 'PAYABLE', cost, true],
    ]);
    const usoEntry = await prisma.financialEntry.findFirst({ where: { tenantId, externalKey: `estoque:baixa:${uso.body.id}` }, include: { account: true } });
    expect(usoEntry!.account.code).toBe('8.6');

    const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    const rel = await owner().get(`/estoque/baixas?from=${day}&to=${day}`);
    expect(rel.status).toBe(200);
    expect(rel.body.totals).toEqual({ PERDA: cost, USO_CONSUMO: uso.body.totalCents });
    expect(rel.body.rows[0]).toMatchObject({ kind: 'USO_CONSUMO', reasonLabel: 'Refeição da equipe', userName: 'Dono' });
  });

  it('cancelar compra com o mesmo item em duas linhas confere a soma', async () => {
    const line = { name: 'Queijo repetido', unit: 'KG', qty: 5, totalCents: 10000 };
    const buy = await owner().post('/estoque/compras').send({ date: '2026-12-20', accountCode: '3.1', paid: false, items: [line, line] });
    const q = await item('Queijo repetido');
    expect(q.qtyMilli).toBe(10000);
    await owner().post(`/estoque/itens/${q.id}/contagem`).send({ countedQty: 6, kind: 'AJUSTE' }).expect(201);
    const no = await owner().delete(`/estoque/compras/${buy.body.id}`);
    expect(no.status).toBeGreaterThanOrEqual(400);
    expect(no.body.message).toContain('Queijo repetido');
    expect((await item('Queijo repetido')).qtyMilli).toBe(6000);
    await owner().post(`/estoque/itens/${q.id}/contagem`).send({ countedQty: 10, kind: 'AJUSTE' }).expect(201);
    expect((await owner().delete(`/estoque/compras/${buy.body.id}`)).status).toBe(200);
    expect((await item('Queijo repetido')).qtyMilli).toBe(0);
  });
});
