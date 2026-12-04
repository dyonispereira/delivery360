import { prepItemCost, prepSummary, type PrepInput } from '@delivery360/shared';

// Exemplo do Dyonis: blend 60% coxão duro + 40% ponta de peito, 10 kg rendem 100 hambúrgueres de 100 g.
const blend: PrepInput[] = [
  { name: 'Coxão duro', qty: 6, unit: 'KG', priceCents: 4299 },
  { name: 'Ponta de peito', qty: 4, unit: 'KG', priceCents: 3799 },
];

describe('Preparos (produção própria)', () => {
  it('custo da receita, custo de 1 hambúrguer e proporção do blend', () => {
    const s = prepSummary(blend, 100);
    expect(s.lines.map((l) => l.costCents)).toEqual([25794, 15196]);
    expect(s.totalCents).toBe(40990);
    expect(s.unitCostCents).toBe(410);
    expect(s.lines.map((l) => l.sharePct)).toEqual([60, 40]);
  });

  it('mistura gramas e quilos na proporção', () => {
    const s = prepSummary([{ name: 'A', qty: 1, unit: 'KG', priceCents: 1000 }, { name: 'B', qty: 500, unit: 'G', priceCents: 1 }], 10);
    expect(s.lines.map((l) => l.sharePct)).toEqual([66.7, 33.3]);
    expect(s.totalCents).toBe(1500);
  });

  it('sem proporção quando mistura peso e unidade; rendimento zero não divide', () => {
    const s = prepSummary([{ name: 'Carne', qty: 1, unit: 'KG', priceCents: 4000 }, { name: 'Ovo', qty: 2, unit: 'UN', priceCents: 80 }], 0);
    expect(s.lines.every((l) => l.sharePct === null)).toBe(true);
    expect(s.unitCostCents).toBe(0);
  });

  it('item da ficha técnica: 2 hambúrgueres no lanche', () => {
    expect(prepItemCost(410, 2)).toBe(820);
    expect(prepItemCost(410, 0.5)).toBe(205);
  });
});
