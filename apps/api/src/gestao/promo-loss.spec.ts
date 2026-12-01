import { comboMinCost, optionCost, orderItemsResult, simulatePromo, splitCents } from '@delivery360/shared';

describe('Promoções nos apps: prejuízo por item', () => {
  it('divide sem perder centavo', () => {
    expect(splitCents(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(splitCents(0, [5, 5])).toEqual([0, 0]);
    expect(splitCents(10, [0, 0])).toEqual([0, 0]);
  });

  it('combo barato da Keeta: desconto do restaurante + comissão deixam prejuízo', () => {
    // Combo R$ 40, custo R$ 22; promoção de R$ 12 bancada pelo restaurante; comissão 25% sobre R$ 28 = R$ 7.
    const [combo] = orderItemsResult({
      items: [{ totalCents: 4000, unitCostCents: 2200, quantity: 1 }],
      discountCents: 1200,
      commissionCents: 700,
      feeCents: 0,
      taxCents: 0,
    });
    expect(combo.discountCents).toBe(1200);
    expect(combo.profitCents).toBe(4000 - 1200 - 700 - 2200); // −R$ 1,00
    expect(combo.unknownCost).toBe(false);
  });

  it('divide desconto e deduções pelo preço de cada item; desconto bancado pelo app volta', () => {
    const r = orderItemsResult({
      items: [
        { totalCents: 3000, unitCostCents: 1000, quantity: 1 },
        { totalCents: 1000, unitCostCents: 0, quantity: 2 },
      ],
      discountCents: 800,
      subsidyCents: 400,
      commissionCents: 400,
      feeCents: 0,
      taxCents: 0,
    });
    expect(r.map((x) => x.discountCents)).toEqual([600, 200]);
    expect(r[0].profitCents).toBe(3000 - 600 + 300 - 300 - 1000);
    expect(r[1].unknownCost).toBe(true);
  });

  it('desconto maior que o subtotal (cobre a entrega) não passa do valor dos itens', () => {
    const [i] = orderItemsResult({ items: [{ totalCents: 1000, unitCostCents: 100, quantity: 1 }], discountCents: 1500, commissionCents: 0, feeCents: 0, taxCents: 0 });
    expect(i.discountCents).toBe(1000);
  });
});

describe('Simulador de promoção', () => {
  const combo = { priceCents: 4000, costCents: 2200, commissionBps: 2300, paymentFeeBps: 320, salesTaxBps: 600 };

  it('30% bancado pelo restaurante: prejuízo, preço mínimo e desconto máximo', () => {
    const s = simulatePromo({ ...combo, discountType: 'PERCENT', discountValue: 3000 });
    expect(s.discountCents).toBe(1200);
    expect(s.customerPaysCents).toBe(2800);
    expect(s.restaurantPaysCents).toBe(1200);
    expect(s.commissionCents).toBe(644);
    expect(s.profitCents).toBe(2800 - 644 - 90 - 168 - 2200);
    expect(s.status).toBe('prejuizo');
    // Lucro sem promoção: 4000 − 32,2% − 2200
    expect(s.profitWithoutPromoCents).toBe(4000 - 1288 - 2200);
    // Preço mínimo P: P·0,7·0,678 = 2200 → 4635,5 → R$ 46,40
    expect(s.minPriceCents).toBe(4640);
    expect(simulatePromo({ ...combo, priceCents: s.minPriceCents!, discountType: 'PERCENT', discountValue: 3000 }).profitCents).toBeGreaterThanOrEqual(0);
    // Desconto máximo: (4000·0,678 − 2200) / (4000·0,678) ≈ 18,8%
    expect(s.maxDiscountBps).toBe(1887);
  });

  it('se o app banca metade, a perda cai', () => {
    const s = simulatePromo({ ...combo, discountType: 'PERCENT', discountValue: 3000, appShareBps: 5000 });
    expect(s.appPaysCents).toBe(600);
    expect(s.restaurantPaysCents).toBe(600);
    expect(s.profitCents).toBe(2800 + 600 - 644 - 90 - 168 - 2200);
    expect(s.status).not.toBe('prejuizo');
  });

  it('desconto em reais e preço que mantém a meta', () => {
    const s = simulatePromo({ ...combo, discountType: 'FIXED', discountValue: 1000, targetMarginBps: 1500 });
    expect(s.customerPaysCents).toBe(3000);
    const atTarget = simulatePromo({ ...combo, priceCents: s.targetPriceCents!, discountType: 'FIXED', discountValue: 1000 });
    expect(atTarget.profitCents / s.targetPriceCents!).toBeGreaterThanOrEqual(0.15 - 0.001);
    const atMin = simulatePromo({ ...combo, priceCents: s.minPriceCents!, discountType: 'FIXED', discountValue: 1000 });
    expect(atMin.profitCents).toBeGreaterThanOrEqual(0);
    expect(simulatePromo({ ...combo, priceCents: s.minPriceCents! - 20, discountType: 'FIXED', discountValue: 1000 }).profitCents).toBeLessThan(0);
  });

  it('produto que já dá prejuízo sem promoção: nenhum desconto cabe', () => {
    const s = simulatePromo({ ...combo, costCents: 3000, discountType: 'PERCENT', discountValue: 1000 });
    expect(s.maxDiscountBps).toBe(0);
    expect(s.profitWithoutPromoCents).toBeLessThan(0);
  });
});

describe('Custo do combo', () => {
  const pao = [{ name: 'Pão', kind: 'INGREDIENT' as const, costCents: 300 }];
  it('opção de combo segue a ficha do produto que ela representa', () => {
    expect(optionCost({ costCents: 50, linkedCostItems: pao })).toBe(350);
    expect(optionCost({ costCents: 80 })).toBe(80);
  });
  it('combo sem as escolhas: soma as opções mais baratas de cada etapa obrigatória', () => {
    const cost = comboMinCost([
      { minSelect: 1, options: [{ costCents: 0, linkedCostItems: pao }, { costCents: 200 }] },
      { minSelect: 2, options: [{ costCents: 100 }, { costCents: 50 }, { costCents: 400 }] },
      { minSelect: 0, options: [{ costCents: 999 }] },
    ]);
    expect(cost).toBe(200 + 50 + 100);
  });
});
