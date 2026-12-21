/**
 * Alerta de preço do insumo: quando uma compra entra mais cara, mostra quais pratos perderam margem
 * e sugere o preço que devolve a margem de antes. Margem aqui = (preço − custo da ficha) ÷ preço.
 */

/** Só avisa quando o insumo subiu pelo menos isto (5%), para não incomodar com centavos. */
export const PRICE_ALERT_MIN_BPS = 500;

export interface ItemPriceChange {
  itemId: string;
  name: string;
  unit: string;
  /** Custo de 1 medida antes da compra (custo médio; 0 = sem custo ainda). */
  beforeCents: number;
  /** Custo de 1 medida nesta compra. */
  paidCents: number;
}

export interface ItemIncrease extends ItemPriceChange {
  /** Quanto subiu, em pontos-base (1000 = 10%). */
  upBps: number;
}

export interface ProductCostChange {
  id: string;
  name: string;
  priceCents: number;
  costBeforeCents: number;
  costAfterCents: number;
}

export interface ProductImpact extends ProductCostChange {
  /** Margem em pontos-base (6500 = 65%); null sem preço. */
  marginBeforeBps: number | null;
  marginAfterBps: number | null;
  /** Preço que devolve a margem de antes, arredondado para cima em ",90". null = não dá para sugerir. */
  suggestedPriceCents: number | null;
}

/** Insumos que subiram pelo menos o mínimo. Item sem custo anterior não conta (é a primeira compra). */
export function itemIncreases(lines: ItemPriceChange[], minBps = PRICE_ALERT_MIN_BPS): ItemIncrease[] {
  const out: ItemIncrease[] = [];
  for (const l of lines) {
    if (l.beforeCents <= 0 || l.paidCents <= l.beforeCents) continue;
    const upBps = Math.round(((l.paidCents - l.beforeCents) / l.beforeCents) * 10_000);
    if (upBps >= minBps) out.push({ ...l, upBps });
  }
  return out.sort((a, b) => b.upBps - a.upBps);
}

export const marginBps = (priceCents: number, costCents: number): number | null =>
  priceCents > 0 ? Math.round(((priceCents - costCents) / priceCents) * 10_000) : null;

/** Arredonda para cima no próximo ",90" (R$ 34,12 → R$ 34,90; R$ 34,95 → R$ 35,90). */
export function roundUpTo90(cents: number): number {
  const reais = Math.floor(cents / 100);
  const target = reais * 100 + 90;
  return cents <= target ? target : target + 100;
}

/** Pratos cujo custo subiu, do que mais perdeu margem para o que menos perdeu. */
export function productImpacts(products: ProductCostChange[]): ProductImpact[] {
  const out: ProductImpact[] = [];
  for (const p of products) {
    if (p.costAfterCents <= p.costBeforeCents) continue;
    const before = marginBps(p.priceCents, p.costBeforeCents);
    const after = marginBps(p.priceCents, p.costAfterCents);
    let suggested: number | null = null;
    if (before != null && before > 0 && before < 10_000) {
      const raw = Math.ceil(p.costAfterCents / (1 - before / 10_000));
      const rounded = roundUpTo90(raw);
      suggested = rounded > p.priceCents ? rounded : null;
    }
    out.push({ ...p, marginBeforeBps: before, marginAfterBps: after, suggestedPriceCents: suggested });
  }
  return out.sort((a, b) => (b.marginBeforeBps ?? 0) - (b.marginAfterBps ?? 0) - ((a.marginBeforeBps ?? 0) - (a.marginAfterBps ?? 0)));
}
