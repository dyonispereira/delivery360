import { applyBlend, blendProblem, blendTotalPct, blendWeights, lotSummary, prepItemCost, prepSummary, productionLines, proportionReport, type PrepInput } from '@delivery360/shared';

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

describe('Blend por percentual', () => {
  // Hambúrguer de 120 g: 40% patinho, 30% maminha, 30% bacon; lote de 100.
  const cortes: PrepInput[] = [
    { name: 'Patinho', qty: 0, unit: 'KG', priceCents: 4490, pct: 40 },
    { name: 'Maminha', qty: 0, unit: 'KG', priceCents: 5290, pct: 30 },
    { name: 'Bacon', qty: 0, unit: 'G', priceCents: 3.49, pct: 30 },
  ];

  it('peso previsto por unidade e por lote, na medida de cada corte', () => {
    expect(blendWeights(40, 120, 100, 'KG')).toEqual({ perUnitGrams: 48, batchQty: 4.8 });
    expect(blendWeights(30, 120, 100, 'G')).toEqual({ perUnitGrams: 36, batchQty: 3600 });
    expect(applyBlend(cortes, 120, 100).map((c) => c.qty)).toEqual([4.8, 3.6, 3600]);
  });

  it('custo do lote e de 1 hambúrguer saem do percentual', () => {
    const s = prepSummary(applyBlend(cortes, 120, 100), 100);
    expect(s.totalCents).toBe(21552 + 19044 + 12564);
    expect(s.unitCostCents).toBe(532);
    expect(s.lines.map((l) => l.sharePct)).toEqual([40, 30, 30]);
  });

  it('só fecha com 100% e cortes em peso', () => {
    expect(blendProblem(cortes, 120)).toBeNull();
    expect(blendProblem([{ name: 'A', unit: 'KG', pct: 60 }, { name: 'B', unit: 'KG', pct: 25 }], 120)).toBe('O blend soma 85%. Faltam 15% para fechar 100%.');
    expect(blendProblem([{ name: 'A', unit: 'KG', pct: 60 }, { name: 'B', unit: 'KG', pct: 45 }], 120)).toBe('O blend soma 105%. Passou 5% de 100%.');
    expect(blendProblem([{ name: 'Ovo', unit: 'UN', pct: 100 }], 120)).toContain('"Ovo"');
    expect(blendProblem([{ name: 'A', unit: 'KG' }], 120)).toBe('Informe o percentual de "A".');
    expect(blendProblem(cortes, 0)).toContain('peso de 1 unidade');
    expect(blendTotalPct([33.3, 33.3, 33.4])).toBe(100);
  });
});

describe('Produção: previsto x usado de verdade', () => {
  const receita = applyBlend<PrepInput>(
    [
      { name: 'Patinho', qty: 0, unit: 'KG', priceCents: 4490, pct: 40, stockItemId: 'p' },
      { name: 'Maminha', qty: 0, unit: 'KG', priceCents: 5290, pct: 30, stockItemId: 'm' },
      { name: 'Bacon', qty: 0, unit: 'KG', priceCents: 3490, pct: 30, stockItemId: 'b' },
    ],
    120,
    100,
  );

  it('sem peso real informado, usado = previsto', () => {
    const lines = productionLines(receita, 100, 50);
    expect(lines.map((l) => [l.plannedQty, l.usedQty])).toEqual([[2.4, 2.4], [1.8, 1.8], [1.8, 1.8]]);
    const s = lotSummary(lines, 50);
    expect(s.realCents).toBe(s.plannedCents);
    expect(s.realPct).toEqual([40, 30, 30]);
    expect(s.avgUnitGrams).toBe(120);
  });

  it('com peso real: proporção, peso médio e custo do lote', () => {
    const lines = productionLines(receita, 100, 100, [5.1, 3.4, 3.7]);
    const s = lotSummary(lines, 100);
    expect(s.plannedCents).toBe(53160);
    expect(s.realCents).toBe(22899 + 17986 + 12913);
    expect(s.realPct).toEqual([41.8, 27.9, 30.3]);
    expect(s.avgUnitGrams).toBe(122);
  });

  it('relatório soma só os lotes pesados e calcula a aderência', () => {
    const lote = (used: number[] | null) => ({
      prepId: 'blend', prepName: 'Blend da casa', qty: 100, unitGrams: 120,
      lines: productionLines(receita, 100, 100, used ?? []), hasActual: !!used,
    });
    const [row] = proportionReport([lote([5.1, 3.4, 3.7]), lote(null), lote([4.8, 3.6, 3.6])]);
    expect(row.lots).toBe(3);
    expect(row.lotsWithActual).toBe(2);
    expect(row.lines.map((l) => [l.targetPct, l.realPct, l.diffPct])).toEqual([[40, 40.9, 0.9], [30, 28.9, -1.1], [30, 30.2, 0.2]]);
    expect(row.lines[0].usedQty).toBe(9.9);
    expect(row.lines[0].plannedQty).toBe(9.6);
    expect(row.adherencePct).toBe(98.9);
    expect(row.avgUnitGrams).toBe(121);
    expect(row.extraCents).toBe(22899 + 17986 + 12913 - 53160);
  });

  it('receita com unidade (ovo) não calcula proporção, mas soma o custo a mais', () => {
    const r: PrepInput[] = [{ name: 'Carne', qty: 1, unit: 'KG', priceCents: 4000 }, { name: 'Ovo', qty: 2, unit: 'UN', priceCents: 80 }];
    const [row] = proportionReport([{ prepId: 'x', prepName: 'Bolinho', qty: 10, unitGrams: null, lines: productionLines(r, 10, 10, [1.2, 2]), hasActual: true }]);
    expect(row.adherencePct).toBeNull();
    expect(row.avgUnitGrams).toBeNull();
    expect(row.extraCents).toBe(800);
  });
});
