import { catalogDiff, compareStores, mergeDre, mergeStock, networkTopItems, type NetworkProduct } from '@delivery360/shared';

const product = (id: string, name: string, priceCents: number, extra: Partial<NetworkProduct> = {}): NetworkProduct => ({
  id,
  name,
  category: 'Lanches',
  pdvCode: null,
  priceCents,
  promoPriceCents: null,
  isCombo: false,
  groups: [],
  ...extra,
});

describe('comparar lojas', () => {
  it('soma vendas por origem, separa cancelado e acha o horário de pico', () => {
    const line = (tenantId: string, origin: string, hour: number, orders: number, cents: number, cancelled = false) => ({ tenantId, origin, hour, orders, cents, cancelled });
    const r = compareStores(
      [{ tenantId: 'a', name: 'A' }, { tenantId: 'b', name: 'B' }, { tenantId: 'c', name: 'C' }],
      [line('a', 'iFood', 19, 3, 9000), line('a', 'Cardápio Digital', 20, 6, 9000), line('a', 'iFood', 20, 1, 5000, true), line('b', 'iFood', 12, 1, 50000)],
    );
    expect(r.rows.map((x) => x.name)).toEqual(['B', 'A', 'C']);
    expect(r.rows[1]).toMatchObject({ orders: 9, cents: 18000, ticketCents: 2000, cancelled: 1, cancelBps: 1000, peakHour: 20 });
    expect(r.rows[1].origins).toEqual({ iFood: { orders: 3, cents: 9000 }, 'Cardápio Digital': { orders: 6, cents: 9000 } });
    expect(r.rows[2]).toMatchObject({ orders: 0, ticketCents: 0, cancelBps: 0, peakHour: null });
    expect(r.origins).toEqual(['iFood', 'Cardápio Digital']);
  });

  it('mais vendidos juntam o mesmo nome das lojas, sem ligar para acento e maiúscula', () => {
    const r = networkTopItems([
      { tenantId: 'a', name: 'X-Salada Média', quantity: 2, cents: 4000 },
      { tenantId: 'b', name: 'x-salada  media', quantity: 5, cents: 9000 },
      { tenantId: 'b', name: 'Coca', quantity: 6, cents: 3000 },
    ]);
    expect(r[0]).toMatchObject({ name: 'X-Salada Média', quantity: 7, cents: 13000, byStore: { a: 2, b: 5 } });
    expect(r).toHaveLength(2);
  });

  it('DRE soma linha por linha e a % é sobre a receita de todas', () => {
    const lines = (gross: number, net: number) => [{ key: 'g1', label: 'Receita', valueCents: gross }, { key: 'netProfit', label: 'Lucro líquido', total: true, valueCents: net }];
    const r = mergeDre([{ tenantId: 'a', lines: lines(100000, 20000) }, { tenantId: 'b', lines: lines(100000, -5000) }]);
    expect(r[1]).toEqual({ key: 'netProfit', label: 'Lucro líquido', total: true, byStore: { a: 20000, b: -5000 }, valueCents: 15000, pct: 7.5 });
    expect(mergeDre([])).toEqual([]);
  });
});

describe('estoque de todas as lojas', () => {
  it('junta kg com g, soma o saldo e mostra quem paga mais caro', () => {
    const [row] = mergeStock([
      { tenantId: 'a', name: 'Queijo', unit: 'KG', qtyMilli: 2000, avgCostCents: 4000, minQtyMilli: 3000 },
      { tenantId: 'b', name: 'queijo', unit: 'G', qtyMilli: 500_000, avgCostCents: 5, minQtyMilli: null },
    ]);
    expect(row).toMatchObject({ unit: 'KG', totalMilli: 2500, alerts: 1, costGapBps: 2500, cheapestTenantId: 'a' });
    expect(row.valueCents).toBe(8000 + 2500);
    expect(row.byStore.b).toEqual({ qtyMilli: 500, unitCostCents: 5000, alert: null });
  });

  it('medidas que não se convertem ficam separadas e saldo negativo não desconta das outras lojas', () => {
    const rows = mergeStock([
      { tenantId: 'a', name: 'Pão', unit: 'UN', qtyMilli: -2000, avgCostCents: 100, minQtyMilli: null },
      { tenantId: 'b', name: 'Pão', unit: 'UN', qtyMilli: 10000, avgCostCents: 100, minQtyMilli: null },
      { tenantId: 'b', name: 'Pão', unit: 'KG', qtyMilli: 1000, avgCostCents: 100, minQtyMilli: null },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ unit: 'UN', totalMilli: 10000, valueCents: 1000, alerts: 1, costGapBps: 0 });
  });
});

describe('copiar cardápio entre lojas', () => {
  it('mostra produto novo e preço diferente (produto e adicional); igual não aparece', () => {
    const groups = (cents: number, id: string) => [{ name: 'Borda', options: [{ id, name: 'Catupiry', priceCents: cents }] }];
    const r = catalogDiff(
      [product('1', 'X-Burger', 2500, { groups: groups(800, 'o1') }), product('2', 'X-Bacon', 3000), product('3', 'Suco', 900)],
      [product('t1', 'x-búrger', 2200, { groups: groups(700, 'to1') }), product('t3', 'Suco', 900), product('t4', 'Só daqui', 100)],
    );
    expect(r.map((x) => [x.name, x.kind])).toEqual([['X-Burger', 'PRICE'], ['X-Bacon', 'NEW']]);
    expect(r[0].changes).toEqual([
      { option: null, targetId: 't1', fromCents: 2200, toCents: 2500 },
      { option: 'Borda: Catupiry', targetId: 'to1', fromCents: 700, toCents: 800 },
    ]);
  });

  it('código PDV manda no nome', () => {
    const r = catalogDiff([product('1', 'X-Burger Novo', 2500, { pdvCode: '10' })], [product('t1', 'X-Burger', 2200, { pdvCode: '10' })]);
    expect(r).toMatchObject([{ kind: 'PRICE', targetId: 't1' }]);
  });

  it('nome repetido casa pela categoria; repetido na mesma categoria fica bloqueado', () => {
    const src = [product('1', 'Grande', 5000, { category: 'Pizza' }), product('2', 'Grande', 1500, { category: 'Suco' })];
    const ok = catalogDiff(src, [product('t1', 'Grande', 4000, { category: 'Pizza' }), product('t2', 'Grande', 1000, { category: 'Suco' })]);
    expect(ok.map((x) => x.targetId)).toEqual(['t1', 't2']);
    const dup = catalogDiff([product('1', 'Coca', 700)], [product('t1', 'Coca', 600), product('t2', 'Coca', 1200)]);
    expect(dup[0].blocked).toMatch(/mais de um produto/);
  });

  it('combo novo e preço abaixo da promoção do destino ficam bloqueados', () => {
    const r = catalogDiff([product('1', 'Combo', 4000, { isCombo: true }), product('2', 'X-Tudo', 2000)], [product('t2', 'X-Tudo', 3000, { promoPriceCents: 2000 })]);
    expect(r[0].blocked).toMatch(/Combo/);
    expect(r[1].blocked).toMatch(/promoção/);
  });

  it('a assinatura muda quando o preço muda', () => {
    const sig = (cents: number) => catalogDiff([product('1', 'X', cents)], [product('t', 'X', 100)])[0].signature;
    expect(sig(200)).not.toBe(sig(300));
  });
});
