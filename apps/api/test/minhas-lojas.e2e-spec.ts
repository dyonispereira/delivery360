import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { PrismaService } from '../src/prisma/prisma.service';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';
process.env.JWT_SECRET = 'segredo-de-teste';
process.env.PAYMENTS_FAKE_ENABLED = 'true';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { AppModule } = require('../src/app.module');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { setupApp } = require('../src/setup-app');

/** Várias lojas num painel: o dono com duas lojas vê as vendas de cada uma e a soma. */
describe('Minhas lojas (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());
  const tokens: Record<string, string> = {};
  const stores: { id: string; slug: string; product: string }[] = [];
  const as = (who: string, tenantId?: string) => ({
    get: (url: string) => {
      const r = http().get(url).set('Authorization', `Bearer ${tokens[who]}`);
      return tenantId ? r.set('x-tenant-id', tenantId) : r;
    },
    put: (url: string) => http().put(url).set('Authorization', `Bearer ${tokens[who]}`).set('x-tenant-id', tenantId!),
    post: (url: string) => http().post(url).set('Authorization', `Bearer ${tokens[who]}`).set('x-tenant-id', tenantId!),
  });
  const order = (s: { slug: string; product: string }, quantity: number) =>
    http()
      .post(`/public/stores/${s.slug}/orders`)
      .send({ type: 'PICKUP', customer: { name: 'Clara Dias', phone: '65966665555' }, items: [{ productId: s.product, quantity }], paymentMethod: 'CASH_ON_DELIVERY' });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    setupApp(app);
    await app.init();
    prisma = app.get(PrismaService);
    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const admin = (r: request.Test) => r.set('Authorization', `Bearer ${adminToken}`);
    for (const name of ['Rede Centro', 'Rede Bairro']) {
      const id = (await admin(http().post('/admin/tenants')).send({ name })).body.id;
      await admin(http().put(`/admin/tenants/${id}/modules/cardapio`)).send({ active: true });
      // Mesmo e-mail nas duas: a mesma conta vira dona das duas lojas.
      await admin(http().post(`/admin/tenants/${id}/users`)).send({ name: 'Dona Lia', email: 'dona@rede.test', password: 'senha-forte-1', role: 'OWNER' }).expect(201);
      stores.push({ id, slug: '', product: '' });
    }
    await admin(http().post(`/admin/tenants/${stores[1].id}/users`)).send({ name: 'Caio', email: 'caio@rede.test', password: 'senha-forte-1', role: 'STAFF' }).expect(201);
    for (const [k, email] of [['owner', 'dona@rede.test'], ['staff', 'caio@rede.test']]) {
      tokens[k] = (await http().post('/auth/login').send({ email, password: 'senha-forte-1' })).body.accessToken;
    }
    await admin(http().put(`/admin/tenants/${stores[0].id}/modules/gestao`)).send({ active: true });
    for (const s of stores) {
      const o = as('owner', s.id);
      s.slug = (await o.get('/cardapio/store')).body.slug;
      await o.put('/cardapio/store').send({ isOpen: true, minOrderCents: 0, paymentMethods: ['CASH_ON_DELIVERY'], estimatedMinutes: 40 });
      const cat = (await o.post('/cardapio/categories').send({ name: 'Lanches' })).body.id;
      s.product = (await o.post('/cardapio/products').send({ categoryId: cat, name: 'X-Rede', priceCents: 2000 })).body.id;
    }
  });

  afterAll(async () => {
    await app.close();
  });

  it('dono das duas lojas vê cada uma e a soma, sem precisar escolher a loja', async () => {
    expect((await order(stores[0], 1)).status).toBe(201);
    expect((await order(stores[1], 3)).status).toBe(201);
    const r = (await as('owner').get('/minhas-lojas/resumo').expect(200)).body;
    expect(r.rows.map((x: { name: string }) => x.name)).toEqual(['Rede Bairro', 'Rede Centro']);
    expect(r.rows[0]).toMatchObject({ tenantId: stores[1].id, today: { orders: 1, cents: 6000 }, month: { orders: 1, cents: 6000 }, shareBps: 7500 });
    expect(r.total).toMatchObject({ stores: 2, open: 2, today: { orders: 2, cents: 8000 }, month: { orders: 2, cents: 8000 } });
  });

  it('loja fechada aparece fechada', async () => {
    await as('owner', stores[0].id).put('/cardapio/store').send({ isOpen: false }).expect(200);
    const r = (await as('owner').get('/minhas-lojas/resumo').expect(200)).body;
    expect(r.rows.find((x: { tenantId: string }) => x.tenantId === stores[0].id).open).toBe(false);
    expect(r.total.open).toBe(1);
  });

  const day = () => new Date(Date.now() - 3 * 3_600_000).toISOString().slice(0, 10);

  it('compara as lojas: vendas, cancelados, origem e mais vendidos', async () => {
    await prisma.order.updateMany({ where: { tenantId: stores[1].id }, data: { status: 'CANCELLED' } });
    const r = (await as('owner').get(`/minhas-lojas/comparar?from=${day()}&to=${day()}`).expect(200)).body;
    const [centro, bairro] = [0, 1].map((n) => r.rows.find((x: { tenantId: string }) => x.tenantId === stores[n].id));
    expect(centro).toMatchObject({ orders: 1, cents: 2000, cancelled: 0, origins: { 'Cardápio Digital': { orders: 1, cents: 2000 } } });
    expect(bairro).toMatchObject({ orders: 0, cents: 0, cancelled: 1, cancelBps: 10000 });
    expect(r.topItems).toEqual([expect.objectContaining({ name: 'X-Rede', quantity: 1 })]);
    await as('owner').get('/minhas-lojas/comparar?from=2026-01-02&to=2026-01-01').expect(400);
  });

  it('resultado só entra loja com a Gestão ligada', async () => {
    const r = (await as('owner').get(`/minhas-lojas/resultado?from=${day()}&to=${day()}`).expect(200)).body;
    expect(r.stores.map((s: { tenantId: string }) => s.tenantId)).toEqual([stores[0].id]);
    expect(r.without).toEqual(['Rede Bairro']);
    expect(r.lines.find((l: { key: string }) => l.key === 'netProfit').byStore).toHaveProperty(stores[0].id);
  });

  it('estoque das lojas soma pelo nome do item', async () => {
    for (const [n, unit] of [[0, 'KG'], [1, 'G']] as const) {
      await as('owner', stores[n].id).post('/estoque/itens').send({ name: n ? 'queijo' : 'Queijo', unit }).expect(201);
    }
    const r = (await as('owner').get('/minhas-lojas/estoque').expect(200)).body;
    expect(r.rows).toHaveLength(1);
    expect(Object.keys(r.rows[0].byStore).sort()).toEqual(stores.map((s) => s.id).sort());
    expect(r.rows[0]).toMatchObject({ unit: 'KG', alerts: 2 });
  });

  it('o mesmo celular nas duas lojas é um cliente só', async () => {
    await prisma.order.updateMany({ where: { tenantId: { in: stores.map((s) => s.id) } }, data: { status: 'COMPLETED' } });
    const r = (await as('owner').get('/minhas-lojas/clientes?filtro=varias').expect(200)).body;
    expect(r.total).toMatchObject({ customers: 1, shared: 1, cents: 8000 });
    expect(r.rows[0]).toMatchObject({ name: 'Clara Dias', phone: '65966665555', orders: 2, spentCents: 8000 });
    expect(r.rows[0].byStore).toHaveLength(2);
    expect((await as('owner').get('/minhas-lojas/clientes?busca=ninguem').expect(200)).body.rows).toEqual([]);
  });

  it('copia produto novo e preço para a outra loja, só o que foi conferido', async () => {
    const o = as('owner', stores[0].id);
    await prisma.product.update({ where: { id: stores[0].product }, data: { priceCents: 2300 } });
    const cat = (await o.post('/cardapio/categories').send({ name: 'Bebidas' })).body.id;
    const suco = (await o.post('/cardapio/products').send({ categoryId: cat, name: 'Suco', priceCents: 900, costItems: [{ name: 'Fruta', kind: 'INGREDIENT', costCents: 300 }] }).expect(201)).body.id;
    const g = (await o.post(`/cardapio/products/${suco}/groups`).send({ name: 'Tamanho', minSelect: 0, maxSelect: 1 }).expect(201)).body.id;
    await o.post(`/cardapio/groups/${g}/options`).send({ name: 'Grande', priceCents: 300 }).expect(201);

    const preview = async () => (await as('owner').get(`/minhas-lojas/cardapio?origem=${stores[0].id}`).expect(200)).body.targets[0];
    const t = await preview();
    expect(t.rows.map((x: { name: string; kind: string }) => [x.name, x.kind]).sort()).toEqual([['Suco', 'NEW'], ['X-Rede', 'PRICE']]);
    const itens = t.rows.map((x: { productId: string; signature: string }) => ({ destino: t.tenantId, productId: x.productId, signature: x.signature }));
    const copy = (body: unknown, who = 'owner') => http().post('/minhas-lojas/cardapio/copiar').set('Authorization', `Bearer ${tokens[who]}`).send(body as object);

    // Preço mudou depois da prévia: recusa e não grava nada (nem o Suco).
    await prisma.product.update({ where: { id: stores[0].product }, data: { priceCents: 2400 } });
    await copy({ origem: stores[0].id, itens }).expect(409);
    expect((await preview()).rows).toHaveLength(2);

    const fresh = (await preview()).rows.map((x: { productId: string; signature: string }) => ({ destino: t.tenantId, productId: x.productId, signature: x.signature }));
    // Clique duplo: uma copia, a outra é recusada, sem produto em dobro.
    const both = await Promise.all([copy({ origem: stores[0].id, itens: fresh }), copy({ origem: stores[0].id, itens: fresh })]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(both.find((x) => x.status === 200)!.body).toEqual({ created: 1, updated: 1, stores: 1 });
    const menu = (await as('owner', stores[1].id).get('/cardapio/menu').expect(200)).body;
    const products = menu.flatMap((c: { products: { name: string }[] }) => c.products);
    expect(products.map((p: { name: string; priceCents: number }) => [p.name, p.priceCents])).toEqual([['X-Rede', 2400], ['Suco', 900]]);
    expect(products[1].optionGroups[0].options[0]).toMatchObject({ name: 'Grande', priceCents: 300 });
    expect((await preview()).rows).toEqual([]);
  });

  it('loja de outra pessoa não entra nem como origem nem como destino', async () => {
    const adminToken = (await http().post('/auth/login').send({ email: 'admin@delivery360.local', password: 'admin123' })).body.accessToken;
    const other = (await http().post('/admin/tenants').set('Authorization', `Bearer ${adminToken}`).send({ name: 'Loja Alheia' })).body.id;
    await http().put(`/admin/tenants/${other}/modules/cardapio`).set('Authorization', `Bearer ${adminToken}`).send({ active: true });
    // Origem sem acesso: cai numa loja da pessoa, sem mostrar nada da outra.
    const diff = (await as('owner').get(`/minhas-lojas/cardapio?origem=${other}`).expect(200)).body;
    expect(stores.map((s) => s.id)).toContain(diff.sourceId);
    expect(JSON.stringify(diff)).not.toContain('Loja Alheia');
    const item = (destino: string) => [{ destino, productId: stores[0].product, signature: 'x' }];
    const post = (body: object, who = 'owner') => http().post('/minhas-lojas/cardapio/copiar').set('Authorization', `Bearer ${tokens[who]}`).send(body);
    await post({ origem: stores[0].id, itens: item(other) }).expect(403);
    await post({ origem: other, itens: item(stores[0].id) }).expect(403);
    await post({ origem: stores[0].id, itens: item(stores[1].id) }, 'staff').expect(400);
    for (const url of ['estoque', 'clientes', `cardapio?origem=${stores[1].id}`]) await as('staff').get(`/minhas-lojas/${url}`).expect(400);
  });

  it('funcionário (sem ser dono ou gerente) não vê o painel', async () => {
    const r = await as('staff').get('/minhas-lojas/resumo');
    expect(r.status).toBe(400);
    expect(r.body.message).toMatch(/dono nem gerente/);
  });
});
