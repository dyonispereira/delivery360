import { buildableUnits, costOfMilli, productConsumption, toMilli, weightedAvgCost } from '@delivery360/shared';

describe('Estoque (regras)', () => {
  it('custo médio ponderado: 100 pães a R$ 1,50 + 100 a R$ 1,70 = R$ 1,60', () => {
    expect(weightedAvgCost(100_000, 150, 100_000, 170)).toBe(160);
    // saldo zerado ou negativo: vale o preço da compra nova
    expect(weightedAvgCost(-2000, 150, 1000, 300)).toBe(300);
  });

  it('custo de uma quantidade: 20 g de queijo a R$ 50/kg', () => {
    expect(costOfMilli(toMilli(0.02), 5000)).toBe(100);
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
