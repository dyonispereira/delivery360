import { avgCostWithout, buildableUnits, costOfMilli, convertStockQty, formatBRL, packQty, productConsumption, purchaseUnitCost, stockAlert, stockUnitCost, toMilli, unitChangeFactor, unitCostLabel, weightedAvgCost } from '@delivery360/shared';

describe('Estoque (regras)', () => {
  it('custo médio ponderado: 100 pães a R$ 1,50 + 100 a R$ 1,70 = R$ 1,60', () => {
    expect(weightedAvgCost(100_000, 150, 100_000, 170)).toBe(160);
    // saldo zerado ou negativo: vale o preço da compra nova
    expect(weightedAvgCost(-2000, 150, 1000, 300)).toBe(300);
  });

  it('compra cancelada desfaz o custo médio: 10 kg a R$ 20 + 10 kg a R$ 200 (média R$ 110) volta a R$ 20', () => {
    const media = weightedAvgCost(10_000, 2000, 10_000, 20000);
    expect(media).toBe(11000);
    expect(avgCostWithout(20_000, media, 10_000, 20000)).toBe(2000);
    // saldo zerado: mantém a média (a próxima compra define o custo); nunca negativo
    expect(avgCostWithout(10_000, 2000, 10_000, 2000)).toBe(2000);
    expect(avgCostWithout(20_000, 100, 10_000, 5000)).toBe(0);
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

  it('óleo de 900 ml por R$ 7,99: 100 ml custam R$ 0,89 (o custo por ml não arredonda para centavo)', () => {
    // item em ml: 0,8878 centavo por ml (antes virava 1 centavo e 100 ml davam R$ 1,00)
    const porMl = purchaseUnitCost(799, toMilli(900));
    expect(porMl).toBe(0.8878);
    expect(costOfMilli(toMilli(100), porMl)).toBe(89);
    expect(unitCostLabel(porMl, 'ML', formatBRL).replace(/\s/g, ' ')).toBe('R$ 8,88/L');
    // item em litros, comprado como 1 garrafa de 900 ml: entra 0,9 L, não 1 L
    const litros = packQty(1, 900, 'ML', 'L');
    expect(litros).toBe(0.9);
    const porL = purchaseUnitCost(799, toMilli(litros));
    expect(costOfMilli(toMilli(0.1), porL)).toBe(89);
    // queijo em gramas: 1 kg por R$ 45,00, 20 g custam R$ 0,90 (antes R$ 1,00)
    expect(costOfMilli(toMilli(20), purchaseUnitCost(4500, toMilli(1000)))).toBe(90);
  });

  it('caixa com 15 cervejas por R$ 55,00: R$ 3,67 por unidade (arredonda, não trunca)', () => {
    const un = packQty(1, 15, 'UN', 'UN');
    expect(un).toBe(15);
    const custo = purchaseUnitCost(5500, toMilli(un));
    expect(custo).toBe(366.6667);
    expect(costOfMilli(toMilli(1), custo)).toBe(367);
    expect(packQty(2, 15, 'UN', 'UN')).toBe(30);
    // conteúdo zero ou medida que não combina não vira quantidade
    expect(packQty(1, 0, 'UN', 'UN')).toBeNaN();
    expect(packQty(1, 900, 'ML', 'KG')).toBeNaN();
  });

  it('custo médio guarda fração de centavo: 900 ml a 0,8878 + 1 L a 0,85 por ml', () => {
    expect(weightedAvgCost(900_000, 0.8878, 1_000_000, 0.85)).toBe(0.8679);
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
  it('troca de medida: kg ↔ g e L ↔ ml convertem; kg ↔ un não', () => {
    expect(unitChangeFactor('KG', 'G')).toBe(1000);
    expect(unitChangeFactor('ML', 'L')).toBe(0.001);
    expect(unitChangeFactor('UN', 'UN')).toBe(1);
    expect(unitChangeFactor('KG', 'UN')).toBeNaN();
    expect(unitChangeFactor('L', 'G')).toBeNaN();
  });
});
