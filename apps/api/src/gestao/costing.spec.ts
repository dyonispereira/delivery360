import { channelSheets, costSheet, DEFAULT_RATES, MAX_EXTRA_COST_BPS, paymentFeeBps, resultTone, unitCost, type CostItem } from '@delivery360/shared';

const burger: CostItem[] = [
  { name: 'Pão', kind: 'INGREDIENT', costCents: 300 },
  { name: 'Hambúrguer', kind: 'INGREDIENT', costCents: 500 },
  { name: 'Fatia de queijo', kind: 'INGREDIENT', costCents: 100 },
  { name: 'Embalagem', kind: 'PACKAGING', costCents: 30 },
];
const rates = { ...DEFAULT_RATES, salesTaxBps: 600, pixFeeBps: 99, creditFeeBps: 400, cardOnDeliveryFeeBps: 250, targetMarginBps: 2000 };

describe('Ficha técnica (CMV)', () => {
  it('exemplo do hambúrguer: CMV, outras despesas, lucro e % de resultado', () => {
    const s = costSheet(3000, burger, rates);
    expect(s.ingredientsCents).toBe(900);
    expect(s.packagingCents).toBe(30);
    expect(s.cmvCents).toBe(930);
    expect(s.cmvPct).toBe(31);
    // imposto 6% + maior taxa (cartão online 4%) = 10% de R$ 30 = R$ 3,00
    expect(s.variablePct).toBe(10);
    expect(s.variableCents).toBe(300);
    expect(s.profitCents).toBe(3000 - 930 - 300);
    expect(s.resultPct).toBe(59);
    expect(s.cmvHealth).toBe('attention');
  });

  it('produto pronto (revenda) entra no CMV como ingrediente', () => {
    const s = costSheet(800, [{ name: 'Coca-Cola lata', kind: 'PRODUCT', costCents: 350 }], rates);
    expect(s.ingredientsCents).toBe(350);
    expect(s.cmvCents).toBe(350);
  });

  it('outras despesas do produto somam aos impostos e taxas', () => {
    expect(costSheet(3000, burger, rates, 500).variableCents).toBe(450);
  });

  it('preço sugerido para a meta de resultado', () => {
    // 930 / (1 - 10% - 20%) = 1328,57 → arredonda para cima em R$ 0,10
    expect(costSheet(3000, burger, rates).suggestedPriceCents).toBe(1330);
    // meta impossível (despesas + meta >= 100%)
    expect(costSheet(3000, burger, { ...rates, targetMarginBps: 9000 }).suggestedPriceCents).toBeNull();
  });

  it('sem ficha, a situação fica "none"; CMV alto acima de 40%', () => {
    expect(costSheet(3000, [], rates).cmvHealth).toBe('none');
    expect(costSheet(2000, burger, rates).cmvHealth).toBe('high');
    expect(costSheet(5000, burger, rates).cmvHealth).toBe('good');
  });

  it('custo da unidade vendida soma os adicionais; taxa depende da forma de pagamento', () => {
    expect(unitCost(burger, [150, 100])).toBe(1180);
    expect(paymentFeeBps(rates, 'PIX')).toBe(99);
    expect(paymentFeeBps(rates, 'CASH_ON_DELIVERY')).toBe(0);
  });
});

describe('channelSheets (resultado do produto por canal)', () => {
  const items = [
    { name: 'Pão', kind: 'INGREDIENT' as const, costCents: 300 },
    { name: 'Carne', kind: 'INGREDIENT' as const, costCents: 600 },
  ];
  const rates = { salesTaxBps: 600, pixFeeBps: 99, creditFeeBps: 400, cardOnDeliveryFeeBps: 250, targetMarginBps: 2000 };
  const ifood = { channel: 'IFOOD' as const, active: true, merchantId: null, commissionBps: 1200, paymentFeeBps: 320, payoutDays: 30 };
  const keeta = { channel: 'KEETA' as const, active: false, merchantId: null, commissionBps: 900, paymentFeeBps: 300, payoutDays: 7 };

  it('loja usa as taxas próprias; app usa preço, comissão e taxa do app; app desligado não aparece', () => {
    const rows = channelSheets(3000, items, rates, 0, [ifood, keeta], { IFOOD: 3500 });
    expect(rows.map((r) => r.channel)).toEqual(['LOJA', 'IFOOD']);
    expect(rows[0].sheet.profitCents).toBe(3000 - 900 - Math.round(3000 * 0.1));
    expect(rows[1].commissionCents).toBe(420);
    // 6% imposto + 3,2% taxa do app + 12% comissão
    expect(rows[1].sheet.variableCents).toBe(Math.round(3500 * 0.212));
    expect(rows[1].sheet.profitCents).toBe(3500 - 900 - Math.round(3500 * 0.212));
  });

  it('sem preço do app usa o preço da loja', () => {
    expect(channelSheets(3000, items, rates, 0, [ifood])[1].sheet.priceCents).toBe(3000);
  });

  it('cor do lucro segue o sinal, mesmo com CMV alto', () => {
    // CMV de 45% (alto) e ainda assim lucro positivo: o lucro é verde, não vermelho
    const s = costSheet(10_000, [{ name: 'Carne', kind: 'INGREDIENT', costCents: 4500 }], { ...DEFAULT_RATES, targetMarginBps: 2000 });
    expect(s.cmvHealth).toBe('high');
    expect(resultTone(s.profitCents)).toBe('positive');
    expect(resultTone(-1)).toBe('negative');
    expect(resultTone(0)).toBe('neutral');
  });

  it('outras despesas de 60% (acima do antigo teto de 50%) entram no lucro e no preço sugerido', () => {
    const rates = { ...DEFAULT_RATES, targetMarginBps: 1000 };
    const s = costSheet(10_000, [{ name: 'Carne', kind: 'INGREDIENT', costCents: 2000 }], rates, 6000);
    expect(s.variableCents).toBe(6000);
    expect(s.profitCents).toBe(2000);
    // 2000 ÷ (1 − 60% − 10%) = R$ 66,67, arredondado para cima de 10 em 10 centavos
    expect(s.suggestedPriceCents).toBe(6670);
    // 90% de despesas + 10% de meta = 100%: sem preço sugerido (nunca divide por zero ou negativo)
    expect(costSheet(10_000, [{ name: 'Carne', kind: 'INGREDIENT', costCents: 2000 }], rates, MAX_EXTRA_COST_BPS).suggestedPriceCents).toBeNull();
  });
});
