import { buildableUnits, costOfMilli, convertStockQty, productConsumption, stockAlert, stockUnitCost, toMilli, weightedAvgCost } from '@delivery360/shared';

describe('Estoque (regras)', () => {
  it('custo médio ponderado: 100 pães a R$ 1,50 + 100 a R$ 1,70 = R$ 1,60', () => {
    expect(weightedAvgCost(100_000, 150, 100_000, 170)).toBe(160);
    // saldo zerado ou negativo: vale o preço da compra nova
    expect(weightedAvgCost(-2000, 150, 1000, 300)).toBe(300);
  });

  it('custo de uma quantidade: 20 g de queijo a R$ 50/kg', () => {
    expect(costOfMilli(toMilli(0.02), 5000)).toBe(100);
  });

  it('200 ml custam R$ 2,00 com leite a R$ 10,00/L e o custo médio tem prioridade', () => {
    const item = { avgCostCents: 0, referenceCostCents: 1000 };
    expect(costOfMilli(toMilli(convertStockQty(200, 'ML', 'L')), stockUnitCost(item))).toBe(200);
    expect(stockUnitCost({ ...item, avgCostCents: 1200 })).toBe(1200);
    expect(convertStockQty(1, 'KG', 'L')).toBeNaN();
  });

  it('alerta saldo zerado ou negativo mesmo sem mínimo', () => {
    expect(stockAlert({ qtyMilli: 0, minQtyMilli: null })).toBe('SEM_ESTOQUE');
    expect(stockAlert({ qtyMilli: -1000, minQtyMilli: null })).toBe('SEM_ESTOQUE');
    expect(stockAlert({ qtyMilli: 500, minQtyMilli: 1000 })).toBe('BAIXO');
    expect(stockAlert({ qtyMilli: 1000, minQtyMilli: 1000 })).toBeNull();
  });

  it('ficha técnica vira consumo; preparo usa o item do preparo pronto', () => {
    const c = productConsumption(
      [
        { name: 'Hambúrguer', kind: 'INGREDIENT', costCents: 0, prepId: 'p1', prepQty: 2 },
        { name: 'Pão', kind: 'INGREDIENT', costCents: 0, stockItemId: 'pao', stockQty: 1 },
        { name: 'Molho', kind: 'INGREDIENT', costCents: 30 },
      ],
      new Map([['p1', 'burger']]),
    );
    expect([...c]).toEqual([
      ['burger', 2000],
      ['pao', 1000],
    ]);
  });

  it('quanto dá para montar: o item que acaba primeiro manda', () => {
    const need = new Map([
      ['burger', 2000],
      ['pao', 1000],
    ]);
    expect(buildableUnits(need, new Map([['burger', 50_000], ['pao', 30_000]]))).toEqual({ units: 25, limitingItemId: 'burger' });
    expect(buildableUnits(need, new Map([['burger', -1000]]))).toEqual({ units: 0, limitingItemId: 'burger' });
    expect(buildableUnits(new Map(), new Map())).toBeNull();
  });
});
