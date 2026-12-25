import { buildCmvPanel, dishAdvice, dishUnit, simulateDishPrice, type CmvPanelInput, type CmvProduct, type CmvSale } from '@delivery360/shared';
import { previousPeriod } from './cmv-panel.service';

const product = (id: string, priceCents: number, costCents: number, extra: Partial<CmvProduct> = {}): CmvProduct => ({
  id, name: id, category: 'Pizzas', imageUrl: null, active: true, priceCents, promoPriceCents: null, extraCostBps: 0,
  costItems: costCents ? [{ name: 'Insumos', kind: 'INGREDIENT', costCents }] : [], ...extra,
});
const sale = (productId: string, quantity: number, price: number, unitCostCents: number, extra: Partial<CmvSale> = {}): CmvSale => ({
  productId, name: productId, channel: 'LOJA', quantity, revenueCents: price * quantity, unitCostCents, variableCents: 0, ...extra,
});
const build = (i: Partial<CmvPanelInput>) => buildCmvPanel({ sales: [], previousSales: [], products: [], limits: { cmvTargetBps: 3000, cmvAlertBps: 4000 }, targetMarginBps: 2000, defaultVariableBps: 1000, ...i });
const get = (p: ReturnType<typeof build>, key: string) => p.dishes.find((d) => d.key === key)!;

describe('painel de CMV por prato', () => {
  const panel = build({
    products: [product('estrela', 5000, 1000), product('apertado', 3000, 2000), product('joia', 6000, 1500), product('repensar', 2000, 1200), product('novo', 4000, 1000), product('sem-ficha', 1000, 0), product('escondido', 1000, 100, { active: false })],
    sales: [sale('estrela', 50, 5000, 1000), sale('apertado', 60, 3000, 2000), sale('joia', 5, 6000, 1500), sale('repensar', 4, 2000, 1200), sale('sem-ficha', 10, 1000, 0)],
    previousSales: [sale('apertado', 10, 3000, 1500)],
  });

  it('separa os pratos em vende muito/pouco e deixa muito/pouco', () => {
    expect(Object.fromEntries(panel.dishes.map((d) => [d.key, d.group]))).toEqual({
      estrela: 'STAR', apertado: 'WORKHORSE', joia: 'HIDDEN', repensar: 'RETHINK', novo: 'NO_SALES', 'sem-ficha': 'NO_COST',
    });
  });

  it('venda sem ficha fica fora do CMV e aparece como sem ficha, nunca 0%', () => {
    // 2500+1800+300+80 vendidos com ficha; custo 500+1200+75+48.
    expect(panel).toMatchObject({ revenueCents: 468_000, cmvCents: 182_300, cmvPct: 39, profitCents: 285_700, coveragePct: 97.9, previousCmvPct: 50 });
    expect(get(panel, 'sem-ficha')).toMatchObject({ cmvPct: null, health: 'none', quantity: 10, profitCents: 0 });
    expect(panel.summary.at(-1)).toBe('Falta a ficha técnica de 1 prato.');
  });

  it('mostra quanto o custo passou da meta, prato a prato', () => {
    expect(get(panel, 'apertado')).toMatchObject({ cmvPct: 66.7, previousCmvPct: 50, health: 'high', overTargetCents: 66_000 });
    expect(get(panel, 'estrela').overTargetCents).toBe(0);
    expect(panel.overTargetCents).toBe(66_000 + 2_400);
    expect(panel.summary.join(' ')).toContain('O que mais pesa: apertado');
  });

  it('sugere o preço que põe o CMV na meta, ou o corte de custo', () => {
    // 2000 / 30% = 6667 -> 66,90; com 30,00 o custo precisa cair para 9,00.
    expect(get(panel, 'apertado').today).toMatchObject({ targetPriceCents: 6690, costCutCents: 1100 });
    expect(dishAdvice(get(panel, 'apertado'), panel)).toContain('66,90');
    expect(get(panel, 'estrela').today).toMatchObject({ targetPriceCents: null, costCutCents: 0 });
  });

  it('margem de lucro: pelas vendas ou, sem venda, pela ficha com o preço de hoje', () => {
    expect(panel).toMatchObject({ targetMarginPct: 20, marginPct: 61 });
    expect(dishUnit(get(panel, 'apertado'))).toMatchObject({ sold: true, price: 3000, profit: 1000, marginPct: 33.3 });
    // 40,00 − 10,00 de custo − 10% de taxas.
    expect(dishUnit(get(panel, 'novo'))).toEqual({ sold: false, price: 4000, cost: 1000, fees: 400, profit: 2600, marginPct: 65 });
    expect(dishUnit(get(panel, 'sem-ficha'))).toBeNull();
  });

  it('categoria com 3 ou mais pratos vendidos se compara só entre si', () => {
    const drinks = ['a', 'b', 'c'].map((id, i) => product(id, 800 + i * 100, 200, { category: 'Bebidas' }));
    const p = build({ products: [...drinks, product('pizza', 9000, 2000)], sales: [...drinks.map((d) => sale(d.id, 10, d.priceCents, 200)), sale('pizza', 100, 9000, 2000)] });
    expect(get(p, 'c').group).toBe('STAR');
    expect(get(p, 'a').group).toBe('WORKHORSE');
  });

  it('prejuízo nunca conta como bom, mesmo sendo o único prato', () => {
    const p = build({ products: [product('x', 1000, 1200)], sales: [sale('x', 3, 1000, 1200)] });
    expect(get(p, 'x').group).toBe('WORKHORSE');
    expect(dishAdvice(get(p, 'x'), p)).toContain('2,00 de prejuízo');
  });

  it('compara o mesmo prato em cada canal e usa só a loja no simulador', () => {
    const p = build({
      products: [product('x', 4000, 1000)],
      sales: [sale('x', 10, 4000, 1000, { variableCents: 2000 }), sale('x', 10, 4600, 1000, { channel: 'IFOOD', variableCents: 13_800 })],
    });
    const d = get(p, 'x');
    expect(d.channels.map((c) => [c.label, c.unitProfitCents])).toEqual([['Loja própria', 2800], ['iFood', 2220]]);
    expect(d.today).toMatchObject({ storeQuantity: 10, variableBps: 500 });
    // +R$ 4 no preço, menos 5% de taxas: R$ 3,80 × 10. De 28,00 para 31,80: 9 vendas já empatam.
    expect(simulateDishPrice(d.today!, 4400)).toEqual({ cmvPct: 22.7, unitProfitCents: 3180, periodDeltaCents: 3800, canLose: 1 });
    expect(simulateDishPrice(d.today!, 3600)).toMatchObject({ periodDeltaCents: -3800, canLose: null });
  });

  it('em promoção o preço novo não muda as vendas do período', () => {
    const p = build({ products: [product('x', 4000, 1000, { promoPriceCents: 3000 })], sales: [sale('x', 10, 3000, 1000)] });
    expect(get(p, 'x').today).toMatchObject({ cmvPct: 33.3 });
    expect(simulateDishPrice(get(p, 'x').today!, 4400).periodDeltaCents).toBeNull();
    expect(dishAdvice(get(p, 'x'), p)).toContain('no preço cheio');
  });

  it('ficha criada depois das vendas: explica em vez de dizer que falta', () => {
    const p = build({ products: [product('x', 4000, 1000)], sales: [sale('x', 2, 4000, 0)] });
    expect(get(p, 'x')).toMatchObject({ group: 'NO_COST', cmvPct: 25 });
    expect(dishAdvice(get(p, 'x'), p)).toContain('antes de a ficha');
    expect(p.summary.join(' ')).not.toContain('Falta a ficha');
  });

  it('período anterior: mês passado inteiro ou os mesmos dias', () => {
    expect(previousPeriod('2026-12-01', '2026-12-31')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(previousPeriod('2026-12-10', '2026-12-16')).toEqual({ from: '2026-12-03', to: '2026-12-09' });
  });
});
