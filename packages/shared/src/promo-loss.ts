/**
 * Promoções nos apps (iFood, 99Food, Keeta): quanto sobra de cada venda depois do desconto, da comissão,
 * das taxas, do imposto e do custo da ficha técnica. Duas regras puras:
 *  - `orderItemsResult`: divide o desconto e as deduções do pedido entre os itens (para achar o que vendeu com prejuízo);
 *  - `simulatePromo`: antes de aceitar uma promoção, mostra o lucro ou a perda por pedido e o preço mínimo.
 * Mesma conta da DRE: comissão, taxa e imposto incidem sobre o que o cliente pagou; a parte do desconto
 * que o app banca volta para o restaurante no repasse.
 */

/** Divide um valor entre partes proporcionais aos pesos, sem perder nem sobrar centavo. */
export function splitCents(totalCents: number, weights: number[]): number[] {
  const sum = weights.reduce((s, w) => s + Math.max(0, w), 0);
  if (totalCents === 0 || sum === 0) return weights.map(() => 0);
  const raw = weights.map((w) => (totalCents * Math.max(0, w)) / sum);
  const out = raw.map(Math.floor);
  let rest = totalCents - out.reduce((s, v) => s + v, 0);
  const order = raw.map((v, i) => ({ i, frac: v - Math.floor(v) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; rest > 0 && order.length > 0; k = (k + 1) % order.length, rest--) out[order[k].i]++;
  return out;
}

export interface PromoOrderInput {
  items: { totalCents: number; unitCostCents: number; quantity: number }[];
  /** Desconto bancado pelo restaurante (sai do que o cliente paga). */
  discountCents: number;
  /** Desconto bancado pelo app (volta no repasse). */
  subsidyCents?: number;
  commissionCents: number;
  feeCents: number;
  taxCents: number;
}

export interface PromoItemResult {
  /** Preço cheio do item (antes do desconto). */
  grossCents: number;
  /** Parte do desconto do restaurante que caiu neste item. */
  discountCents: number;
  /** Comissão, taxa e imposto que couberam a este item. */
  deductionsCents: number;
  /** Custo da ficha técnica (CMV) do item. */
  costCents: number;
  /** O que sobrou: preço − desconto + parte do app − deduções − custo. */
  profitCents: number;
  /** Item sem ficha técnica: não dá para saber se teve prejuízo. */
  unknownCost: boolean;
}

/** Resultado de cada item do pedido, dividindo desconto e deduções pelo preço de cada item. */
export function orderItemsResult(o: PromoOrderInput): PromoItemResult[] {
  const weights = o.items.map((i) => i.totalCents);
  const subtotal = weights.reduce((s, w) => s + w, 0);
  // O desconto pode cobrir parte da entrega; nos itens só entra até o subtotal.
  const discount = splitCents(Math.min(Math.max(0, o.discountCents), subtotal), weights);
  const subsidy = splitCents(Math.max(0, o.subsidyCents ?? 0), weights);
  const deductions = splitCents(Math.max(0, o.commissionCents) + Math.max(0, o.feeCents) + Math.max(0, o.taxCents), weights);
  return o.items.map((i, k) => {
    const costCents = i.unitCostCents * i.quantity;
    return {
      grossCents: i.totalCents,
      discountCents: discount[k],
      deductionsCents: deductions[k],
      costCents,
      profitCents: i.totalCents - discount[k] + subsidy[k] - deductions[k] - costCents,
      unknownCost: i.unitCostCents === 0,
    };
  });
}

export type PromoDiscountType = 'PERCENT' | 'FIXED';

export interface PromoSimInput {
  /** Preço do produto no app (sem promoção). */
  priceCents: number;
  /** Custo da ficha técnica (CMV) de uma unidade. */
  costCents: number;
  /** Comissão do app, em pontos-base (100 = 1%). */
  commissionBps: number;
  /** Taxa do pagamento online no app. */
  paymentFeeBps: number;
  /** Imposto sobre a venda. */
  salesTaxBps: number;
  discountType: PromoDiscountType;
  /** PERCENT: pontos-base (1000 = 10%). FIXED: centavos. */
  discountValue: number;
  /** Quanto do desconto o app banca, em pontos-base (0 = o restaurante paga tudo). */
  appShareBps?: number;
  /** Meta de resultado (para o preço que mantém a meta mesmo com a promoção). */
  targetMarginBps?: number;
}

export interface PromoSimResult {
  /** Desconto por unidade. */
  discountCents: number;
  /** Quanto o cliente paga. */
  customerPaysCents: number;
  /** Parte do desconto que o app devolve. */
  appPaysCents: number;
  /** Parte do desconto que sai do bolso do restaurante. */
  restaurantPaysCents: number;
  commissionCents: number;
  feeCents: number;
  taxCents: number;
  /** Lucro (negativo = prejuízo) por unidade com a promoção. */
  profitCents: number;
  resultPct: number | null;
  /** Lucro por unidade sem a promoção, para comparar. */
  profitWithoutPromoCents: number;
  /** Menor preço no app que, com esta promoção, não dá prejuízo (null = impossível). */
  minPriceCents: number | null;
  /** Preço no app que mantém a meta de resultado mesmo com esta promoção (null = impossível). */
  targetPriceCents: number | null;
  /** Maior desconto (em pontos-base sobre o preço) que o restaurante aguenta sem prejuízo, nesse preço. */
  maxDiscountBps: number;
  status: 'lucro' | 'apertado' | 'prejuizo';
}

/** Arredonda para cima em múltiplos de 10 centavos (preço "redondo" e nunca abaixo do mínimo). */
const ceil10 = (v: number) => Math.ceil(Math.round(v * 1000) / 1000 / 10) * 10;

export function simulatePromo(i: PromoSimInput): PromoSimResult {
  const price = Math.max(0, Math.round(i.priceCents));
  const v = (i.commissionBps + i.paymentFeeBps + i.salesTaxBps) / 10_000;
  const share = Math.min(10_000, Math.max(0, i.appShareBps ?? 0)) / 10_000;
  const discountCents =
    i.discountType === 'PERCENT' ? Math.round((price * Math.min(10_000, Math.max(0, i.discountValue))) / 10_000) : Math.min(price, Math.max(0, i.discountValue));
  const customerPaysCents = price - discountCents;
  const appPaysCents = Math.round(discountCents * share);
  const restaurantPaysCents = discountCents - appPaysCents;
  const commissionCents = Math.round((customerPaysCents * i.commissionBps) / 10_000);
  const feeCents = Math.round((customerPaysCents * i.paymentFeeBps) / 10_000);
  const taxCents = Math.round((customerPaysCents * i.salesTaxBps) / 10_000);
  const profitCents = customerPaysCents + appPaysCents - commissionCents - feeCents - taxCents - i.costCents;
  const profitWithoutPromoCents = price - Math.round((price * (i.commissionBps + i.paymentFeeBps + i.salesTaxBps)) / 10_000) - i.costCents;

  // Preço P em que o lucro com a promoção chega à margem m (m = 0 é o preço mínimo).
  const priceFor = (m: number): number | null => {
    if (i.discountType === 'PERCENT') {
      const d = Math.min(10_000, Math.max(0, i.discountValue)) / 10_000;
      const k = (1 - d) * (1 - v) + d * share - m;
      return k > 0 ? ceil10(i.costCents / k) : null;
    }
    const D = Math.max(0, i.discountValue);
    const k = 1 - v - m;
    return k > 0 ? ceil10((i.costCents + D * (1 - v) - D * share) / k) : null;
  };
  // Desconto máximo d: P(1−d)(1−v) + P·d·share − custo = 0.
  const base = price * (1 - v) - i.costCents;
  const perUnit = price * ((1 - v) - share);
  const maxDiscountBps = base <= 0 ? 0 : perUnit <= 0 ? 10_000 : Math.min(10_000, Math.floor((base / perUnit) * 10_000));
  const target = (i.targetMarginBps ?? 0) / 10_000;
  const resultPct = customerPaysCents > 0 ? Math.round((profitCents / customerPaysCents) * 1000) / 10 : null;
  return {
    discountCents,
    customerPaysCents,
    appPaysCents,
    restaurantPaysCents,
    commissionCents,
    feeCents,
    taxCents,
    profitCents,
    resultPct,
    profitWithoutPromoCents,
    minPriceCents: priceFor(0),
    targetPriceCents: target > 0 ? priceFor(target) : priceFor(0),
    maxDiscountBps,
    status: profitCents < 0 ? 'prejuizo' : resultPct !== null && resultPct < (i.targetMarginBps ?? 1000) / 100 ? 'apertado' : 'lucro',
  };
}
