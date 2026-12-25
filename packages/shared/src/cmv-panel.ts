/**
 * Painel de CMV por prato (Lucro > CMV por prato): junta o que vendeu no período com a ficha técnica de hoje,
 * separa os pratos em quatro grupos (vende muito ou pouco × deixa muito ou pouco dinheiro) e diz o que fazer com cada um.
 * Só regra pura: quem busca os dados é `gestao/cmv-panel.service.ts`.
 *
 * Venda sem custo gravado (sem ficha) não entra na conta do CMV nem do que sobrou: aparece como "sem ficha", nunca como 0%.
 */
import { CHANNEL_LABELS, SALES_CHANNELS, type SalesChannel } from './channels';
import { cmvHealthOf, cmvLimits, type CostItem, type FinanceRates } from './costing';
import { formatBRL } from './orders';
import { roundUpTo90 } from './price-alert';

type Limits = Pick<FinanceRates, 'cmvTargetBps' | 'cmvAlertBps'>;

/** Um item vendido (pedido concluído). */
export interface CmvSale {
  productId: string | null;
  name: string;
  channel: SalesChannel;
  quantity: number;
  revenueCents: number;
  /** Custo de uma unidade gravado na venda (0 = vendido sem ficha). */
  unitCostCents: number;
  /** Imposto, taxa do pagamento e comissão do app desta venda. */
  variableCents: number;
}

/** O prato como está hoje no cardápio. */
export interface CmvProduct {
  id: string;
  name: string;
  category: string;
  imageUrl: string | null;
  active: boolean;
  priceCents: number;
  /** Preço promocional valendo agora. */
  promoPriceCents: number | null;
  /** Itens da ficha; combo já vem com o custo mínimo das escolhas. */
  costItems: Pick<CostItem, 'name' | 'kind' | 'costCents'>[];
  /** Outras despesas % só deste produto. */
  extraCostBps: number;
}

export interface CmvPanelInput {
  sales: CmvSale[];
  previousSales: CmvSale[];
  products: CmvProduct[];
  limits: Limits;
  /** Meta de resultado por produto da loja (Impostos e taxas). */
  targetMarginBps: number;
  /** Imposto + maior taxa de pagamento: usado para o prato que ainda não vendeu na loja. */
  defaultVariableBps: number;
}

/**
 * STAR = vende muito e deixa muito; WORKHORSE = vende muito e deixa pouco; HIDDEN = vende pouco e deixa muito;
 * RETHINK = vende pouco e deixa pouco; NO_COST = sem ficha; NO_SALES = tem ficha e não vendeu.
 */
export type CmvGroup = 'STAR' | 'WORKHORSE' | 'HIDDEN' | 'RETHINK' | 'NO_COST' | 'NO_SALES';

export const CMV_GROUPS: Record<CmvGroup, { label: string; hint: string }> = {
  STAR: { label: 'Estrelas', hint: 'Vendem muito e deixam bom dinheiro' },
  WORKHORSE: { label: 'Vendem muito, sobra pouco', hint: 'Acerte o preço ou o custo' },
  HIDDEN: { label: 'Joias escondidas', hint: 'Deixam bom dinheiro e vendem pouco' },
  RETHINK: { label: 'Para repensar', hint: 'Vendem pouco e deixam pouco' },
  NO_COST: { label: 'Sem ficha técnica', hint: 'Não dá para saber o lucro' },
  NO_SALES: { label: 'Sem venda no período', hint: 'Têm ficha, mas ninguém pediu' },
};

export interface CmvChannelRow {
  channel: SalesChannel;
  label: string;
  quantity: number;
  unitPriceCents: number;
  cmvPct: number | null;
  /** O que sobra por unidade depois do custo, do imposto e das taxas (e da comissão do app). */
  unitProfitCents: number;
}

export interface CmvDish {
  key: string;
  productId: string | null;
  name: string;
  category: string | null;
  imageUrl: string | null;
  active: boolean;
  group: CmvGroup;
  health: ReturnType<typeof cmvHealthOf>;
  /** CMV das vendas do período; sem venda com custo, o da ficha com o preço de hoje. */
  cmvPct: number | null;
  /** CMV do mesmo prato no período anterior. */
  previousCmvPct: number | null;
  quantity: number;
  revenueCents: number;
  /** Daqui para baixo: só as unidades vendidas com ficha. */
  costedQuantity: number;
  costedRevenueCents: number;
  cmvCents: number;
  variableCents: number;
  profitCents: number;
  unitPriceCents: number;
  unitCostCents: number;
  unitVariableCents: number;
  unitProfitCents: number;
  /** Quanto o custo passou da meta de CMV no período (0 = dentro da meta). */
  overTargetCents: number;
  channels: CmvChannelRow[];
  /** O prato hoje no cardápio da loja (null = saiu do cardápio). */
  today: {
    priceCents: number;
    promoPriceCents: number | null;
    costCents: number;
    cmvPct: number | null;
    items: CmvProduct['costItems'];
    /** Imposto e taxas da venda na loja + outras despesas % do produto. */
    variableBps: number;
    /** Unidades vendidas na própria loja (o preço do app é outro). */
    storeQuantity: number;
    /** Preço (terminado em ,90) que põe o CMV na meta; null se já está nela ou não há ficha. */
    targetPriceCents: number | null;
    /** Quanto o custo precisa baixar para chegar na meta sem mexer no preço. */
    costCutCents: number;
  } | null;
}

export interface CmvPanel {
  cmvPct: number | null;
  previousCmvPct: number | null;
  targetPct: number;
  alertPct: number;
  /** Meta de margem de lucro por prato, já sem imposto e taxas. */
  targetMarginPct: number;
  marginPct: number | null;
  revenueCents: number;
  cmvCents: number;
  variableCents: number;
  profitCents: number;
  overTargetCents: number;
  /** Parte das vendas (em R$) que tem ficha técnica. */
  coveragePct: number | null;
  dishes: CmvDish[];
  summary: string[];
}

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);
const per = (total: number, n: number) => (n > 0 ? Math.round(total / n) : 0);
const num = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 1 });
const keyOf = (s: { productId: string | null; name: string }) => s.productId ?? `nome:${s.name}`;

interface Sum {
  quantity: number;
  revenueCents: number;
  costedQuantity: number;
  costedRevenueCents: number;
  cmvCents: number;
  variableCents: number;
}

function sumSales(sales: CmvSale[]): Sum {
  const t: Sum = { quantity: 0, revenueCents: 0, costedQuantity: 0, costedRevenueCents: 0, cmvCents: 0, variableCents: 0 };
  for (const s of sales) {
    t.quantity += s.quantity;
    t.revenueCents += s.revenueCents;
    if (s.unitCostCents <= 0) continue;
    t.costedQuantity += s.quantity;
    t.costedRevenueCents += s.revenueCents;
    t.cmvCents += s.unitCostCents * s.quantity;
    t.variableCents += s.variableCents;
  }
  return t;
}
const profitOf = (s: Sum) => s.costedRevenueCents - s.cmvCents - s.variableCents;

function groupSales(sales: CmvSale[]): Map<string, CmvSale[]> {
  const map = new Map<string, CmvSale[]>();
  for (const s of sales) {
    const list = map.get(keyOf(s));
    if (list) list.push(s);
    else map.set(keyOf(s), [s]);
  }
  return map;
}

/** O prato é popular quando vende pelo menos 70% da média (regra clássica da engenharia de cardápio). */
const POPULAR = 0.7;
/** Com menos pratos vendidos que isto na categoria, a comparação é com o cardápio inteiro. */
const MIN_CATEGORY = 3;

function classify(dishes: CmvDish[]) {
  const sold = dishes.filter((d) => d.costedQuantity > 0);
  for (const d of sold) {
    // Refrigerante com refrigerante, pizza com pizza: comparar tudo junto faria toda bebida parecer ruim.
    const same = sold.filter((o) => o.category === d.category);
    const scope = same.length >= MIN_CATEGORY ? same : sold;
    const units = scope.reduce((t, o) => t + o.costedQuantity, 0);
    const profit = scope.reduce((t, o) => t + o.profitCents, 0);
    const popular = d.costedQuantity >= (units / scope.length) * POPULAR;
    // Conta em inteiros: prato igual à média conta como bom. Prejuízo nunca é bom.
    const rich = d.profitCents > 0 && d.profitCents * units >= profit * d.costedQuantity;
    d.group = popular ? (rich ? 'STAR' : 'WORKHORSE') : rich ? 'HIDDEN' : 'RETHINK';
  }
}

export function buildCmvPanel(input: CmvPanelInput): CmvPanel {
  const { limits } = input;
  const { targetPct, alertPct } = cmvLimits(limits);
  const now = groupSales(input.sales);
  const before = groupSales(input.previousSales);
  const products = new Map(input.products.map((p) => [p.id, p]));
  // Do cardápio entram os ativos; o que saiu dele só aparece se vendeu no período.
  const keys = new Set([...now.keys(), ...input.products.filter((p) => p.active).map((p) => p.id)]);

  const dishes = [...keys].map((key): CmvDish => {
    const sales = now.get(key) ?? [];
    const p = products.get(key);
    const s = sumSales(sales);
    const prev = sumSales(before.get(key) ?? []);
    const profitCents = profitOf(s);
    const costCents = p ? p.costItems.reduce((t, i) => t + i.costCents, 0) : 0;
    const priceToday = p ? (p.promoPriceCents ?? p.priceCents) : 0;
    const cmvToday = costCents > 0 ? pct(costCents, priceToday) : null;
    const cmvPct = s.costedQuantity > 0 ? pct(s.cmvCents, s.costedRevenueCents) : cmvToday;

    const store = sales.filter((x) => x.channel === 'LOJA');
    const storeRevenue = store.reduce((t, x) => t + x.revenueCents, 0);
    const storeVariable = store.reduce((t, x) => t + x.variableCents, 0);
    const variableBps = (storeRevenue > 0 ? Math.round((storeVariable * 10_000) / storeRevenue) : input.defaultVariableBps) + (p?.extraCostBps ?? 0);
    const targetPrice = costCents > 0 ? roundUpTo90(Math.ceil((costCents * 100) / targetPct)) : null;

    return {
      key,
      productId: p?.id ?? null,
      name: p?.name ?? sales[0].name,
      category: p?.category ?? null,
      imageUrl: p?.imageUrl ?? null,
      active: p?.active ?? false,
      group: s.quantity > 0 || costCents === 0 ? 'NO_COST' : 'NO_SALES',
      health: cmvHealthOf(cmvPct, limits),
      cmvPct,
      previousCmvPct: pct(prev.cmvCents, prev.costedRevenueCents),
      ...s,
      profitCents,
      unitPriceCents: per(s.costedRevenueCents, s.costedQuantity),
      unitCostCents: per(s.cmvCents, s.costedQuantity),
      unitVariableCents: per(s.variableCents, s.costedQuantity),
      unitProfitCents: per(profitCents, s.costedQuantity),
      overTargetCents: Math.max(0, s.cmvCents - Math.round((s.costedRevenueCents * targetPct) / 100)),
      channels: SALES_CHANNELS.flatMap((channel) => {
        const c = sumSales(sales.filter((x) => x.channel === channel));
        if (!c.costedQuantity) return [];
        return [{
          channel,
          label: CHANNEL_LABELS[channel],
          quantity: c.costedQuantity,
          unitPriceCents: per(c.costedRevenueCents, c.costedQuantity),
          cmvPct: pct(c.cmvCents, c.costedRevenueCents),
          unitProfitCents: per(profitOf(c), c.costedQuantity),
        }];
      }),
      today: p
        ? {
            priceCents: p.priceCents,
            promoPriceCents: p.promoPriceCents,
            costCents,
            cmvPct: cmvToday,
            items: [...p.costItems].filter((i) => i.costCents > 0).sort((a, b) => b.costCents - a.costCents),
            variableBps,
            storeQuantity: store.reduce((t, x) => t + x.quantity, 0),
            targetPriceCents: targetPrice != null && p.priceCents > 0 && (costCents * 100) / p.priceCents > targetPct ? targetPrice : null,
            costCutCents: p.priceCents > 0 ? Math.max(0, costCents - Math.floor((p.priceCents * targetPct) / 100)) : 0,
          }
        : null,
    };
  });
  classify(dishes);
  dishes.sort((a, b) => b.profitCents - a.profitCents || b.quantity - a.quantity || a.name.localeCompare(b.name, 'pt-BR'));

  const t = sumSales(input.sales);
  const prev = sumSales(input.previousSales);
  const panel: CmvPanel = {
    cmvPct: pct(t.cmvCents, t.costedRevenueCents),
    previousCmvPct: pct(prev.cmvCents, prev.costedRevenueCents),
    targetPct,
    alertPct,
    targetMarginPct: input.targetMarginBps / 100,
    marginPct: pct(profitOf(t), t.costedRevenueCents),
    revenueCents: t.costedRevenueCents,
    cmvCents: t.cmvCents,
    variableCents: t.variableCents,
    profitCents: profitOf(t),
    // Soma prato a prato: o prato barato não esconde o que passou da meta.
    overTargetCents: dishes.reduce((x, d) => x + d.overTargetCents, 0),
    coveragePct: pct(t.costedRevenueCents, t.revenueCents),
    dishes,
    summary: [],
  };
  panel.summary = cmvSummary(panel);
  return panel;
}

export interface DishUnit {
  /** true = média das vendas do período; false = ficha com o preço de hoje. */
  sold: boolean;
  price: number;
  cost: number;
  fees: number;
  profit: number;
  /** Margem de lucro: o que sobra ÷ preço. */
  marginPct: number | null;
}

/** Uma unidade do prato: a média das vendas do período ou, sem venda, a ficha com o preço de hoje. null = sem ficha. */
export function dishUnit(d: CmvDish): DishUnit | null {
  if (d.costedQuantity > 0) {
    return { sold: true, price: d.unitPriceCents, cost: d.unitCostCents, fees: d.unitVariableCents, profit: d.unitProfitCents, marginPct: pct(d.profitCents, d.costedRevenueCents) };
  }
  if (!d.today || d.today.cmvPct === null) return null;
  const price = d.today.promoPriceCents ?? d.today.priceCents;
  const fees = Math.round((price * d.today.variableBps) / 10_000);
  const profit = price - d.today.costCents - fees;
  return { sold: false, price, cost: d.today.costCents, fees, profit, marginPct: pct(profit, price) };
}

/** O resumo em frases: onde está o CMV, o que mais pesa, quem sustenta e o que falta cadastrar. */
export function cmvSummary(p: CmvPanel): string[] {
  const out: string[] = [];
  if (p.cmvPct === null) {
    out.push(p.dishes.some((d) => d.quantity > 0) ? 'Os pratos vendidos no período não têm ficha técnica, então ainda não dá para calcular o CMV.' : 'Nenhuma venda concluída no período.');
  } else {
    const diff = Math.round((p.cmvPct - p.targetPct) * 10) / 10;
    out.push(
      diff > 0
        ? `De cada R$ 100 vendidos, ${formatBRL(Math.round(p.cmvPct * 100))} foram para o custo dos pratos: ${num(diff)} ${diff >= 2 ? 'pontos' : 'ponto'} acima da sua meta de ${num(p.targetPct)}%.`
        : `De cada R$ 100 vendidos, ${formatBRL(Math.round(p.cmvPct * 100))} foram para o custo dos pratos: dentro da sua meta de ${num(p.targetPct)}%.`,
    );
    const worst = [...p.dishes].sort((a, b) => b.overTargetCents - a.overTargetCents)[0];
    if (worst?.overTargetCents) out.push(`O que mais pesa: ${worst.name}, com ${formatBRL(worst.overTargetCents)} de custo acima da meta.`);
    const best = p.dishes.find((d) => d.costedQuantity > 0 && d.profitCents > 0);
    if (best) out.push(`Quem mais deixou dinheiro: ${best.name}, com ${formatBRL(best.profitCents)}.`);
    const losing = p.dishes.filter((d) => d.costedQuantity > 0 && d.profitCents < 0);
    if (losing.length) out.push(`${losing.length === 1 ? `${losing[0].name} vendeu` : `${losing.length} pratos venderam`} no prejuízo.`);
  }
  const missing = p.dishes.filter((d) => d.active && !d.today?.costCents).length;
  if (missing) out.push(`${missing === 1 ? 'Falta a ficha técnica de 1 prato' : `Falta a ficha técnica de ${missing} pratos`}.`);
  return out;
}

/** O que fazer com o prato, em uma ou duas frases. */
export function dishAdvice(d: CmvDish, limits: { targetPct: number }): string {
  const sold = d.costedQuantity > 0;
  // Fora do cardápio não há preço nem posição para mexer.
  if (!d.active) return sold && d.profitCents < 0 ? 'Vendeu no prejuízo e já saiu do cardápio.' : 'Vendeu no período e já saiu do cardápio.';
  const t = d.today;
  // No preço cheio o prato está na meta: quem aperta é a promoção, não a ficha.
  const promo = t?.promoPriceCents != null && !t.targetPriceCents && t.costCents > 0 && t.priceCents > 0 && (d.health === 'high' || d.health === 'attention');
  const fix = promo
    ? ` O que aperta é a promoção de ${formatBRL(t.promoPriceCents!)}: no preço cheio de ${formatBRL(t.priceCents)} o CMV cai para ${num(pct(t.costCents, t.priceCents)!)}%.`
    : !d.today?.targetPriceCents
    ? ''
    : ` Para o CMV chegar em ${num(limits.targetPct)}%, venda a ${formatBRL(d.today.targetPriceCents)} ou baixe ${formatBRL(d.today.costCutCents)} do custo.`;
  if (sold && d.profitCents < 0) return `Cada venda está dando ${formatBRL(-d.unitProfitCents)} de prejuízo.${fix}`;
  switch (d.group) {
    case 'STAR':
      return d.health === 'high' || d.health === 'attention'
        ? `Vende bem e deixa bom dinheiro, mas o custo está acima da meta.${fix}`
        : 'Vende bem e deixa bom dinheiro. Mantenha a receita e deixe em destaque no cardápio.';
    case 'WORKHORSE':
      return `Sai bastante, mas deixa menos que os outros. Um ajuste pequeno aqui rende no mês todo.${fix}`;
    case 'HIDDEN':
      return `Deixa bom dinheiro e pouca gente pede. Ponha uma foto melhor, suba no cardápio ou ofereça junto com os mais pedidos.${fix}`;
    case 'RETHINK':
      return `Vende pouco e deixa pouco. Mude a receita, ajuste o preço ou tire do cardápio.${fix}`;
    case 'NO_SALES':
      return `Ninguém pediu no período.${fix}`;
    default:
      if (d.today?.costCents) return `As vendas deste período saíram antes de a ficha ficar pronta. As próximas já entram na conta.${fix}`;
      return 'Sem a ficha técnica não dá para saber se este prato dá lucro. Cadastre o custo para ele entrar na conta.';
  }
}

export interface PriceSimulation {
  cmvPct: number | null;
  unitProfitCents: number;
  /** Diferença no que sobra vendendo a mesma quantidade na loja (null = sem venda na loja ou em promoção). */
  periodDeltaCents: number | null;
  /** Aumentando o preço: quantas vendas dá para perder e ainda sobrar o mesmo. */
  canLose: number | null;
}

/** E se o preço na loja fosse outro? Usa o custo da ficha de hoje e as taxas da loja. */
export function simulateDishPrice(today: NonNullable<CmvDish['today']>, newPriceCents: number): PriceSimulation {
  const unit = (price: number) => price - today.costCents - Math.round((price * today.variableBps) / 10_000);
  const before = unit(today.priceCents);
  const after = unit(newPriceCents);
  const n = today.promoPriceCents == null ? today.storeQuantity : 0;
  return {
    cmvPct: pct(today.costCents, newPriceCents),
    unitProfitCents: after,
    periodDeltaCents: n > 0 ? (after - before) * n : null,
    canLose: n > 0 && before > 0 && after > before ? n - Math.ceil((n * before) / after) : null,
  };
}
