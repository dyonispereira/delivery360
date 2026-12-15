/**
 * Ficha técnica de custo (CMV) do produto. O mesmo cálculo roda na tela do produto,
 * na venda (custo gravado no pedido) e nos relatórios da Gestão.
 */

/** PRODUCT = produto pronto de revenda (ex.: refrigerante lata); entra no CMV como ingrediente. */
export type CostItemKind = 'INGREDIENT' | 'PRODUCT' | 'PACKAGING' | 'OTHER';

export const COST_KIND_LABELS: Record<CostItemKind, string> = {
  INGREDIENT: 'Ingrediente',
  PRODUCT: 'Produto pronto',
  PACKAGING: 'Embalagem',
  OTHER: 'Outro custo direto',
};

export interface CostItem {
  name: string;
  kind: CostItemKind;
  /** Custo deste item em uma unidade do produto (ex.: pão R$ 3,00). */
  costCents: number;
  /** Item que vem de um preparo (ex.: hambúrguer da casa): o custo acompanha o preparo. */
  prepId?: string;
  /** Quantas unidades do preparo vão no produto (ex.: 2 hambúrgueres). */
  prepQty?: number;
  /** Item do estoque (ex.: Pão brioche): o custo acompanha o custo médio e a venda dá baixa. */
  stockItemId?: string;
  /** Quanto do item vai em 1 produto, na medida do item (ex.: 1 un, 0,02 kg). */
  stockQty?: number;
}

/** Percentuais em pontos-base (100 = 1%). */
export interface FinanceRates {
  /** Imposto sobre a venda (ex.: Simples Nacional). */
  salesTaxBps: number;
  pixFeeBps: number;
  /** Cartão de crédito pago online. */
  creditFeeBps: number;
  /** Maquininha na entrega. */
  cardOnDeliveryFeeBps: number;
  /** Meta de resultado por produto, usada no preço sugerido. */
  targetMarginBps: number;
  /** CMV-alvo da loja (padrão 30%): até ele o CMV é "saudável"; também dá o preço sugerido pelo CMV. */
  cmvTargetBps?: number;
  /** CMV aceitável (padrão 40%): acima dele a ficha avisa "CMV alto". */
  cmvAlertBps?: number;
  /** Custo operacional por unidade vendida (aluguel, pessoal, luz... rateados). Só referência: não entra no CMV. */
  opUnitCostCents?: number | null;
}

export const DEFAULT_CMV_TARGET_BPS = 3000;
export const DEFAULT_CMV_ALERT_BPS = 4000;

export const DEFAULT_RATES: FinanceRates = {
  salesTaxBps: 0,
  pixFeeBps: 0,
  creditFeeBps: 0,
  cardOnDeliveryFeeBps: 0,
  targetMarginBps: 2000,
  cmvTargetBps: DEFAULT_CMV_TARGET_BPS,
  cmvAlertBps: DEFAULT_CMV_ALERT_BPS,
};

/** Faixas do CMV da loja, em %: alvo (saudável até aqui) e aceitável (acima = alto). */
export function cmvLimits(r: Pick<FinanceRates, 'cmvTargetBps' | 'cmvAlertBps'>): { targetPct: number; alertPct: number } {
  const targetPct = (r.cmvTargetBps || DEFAULT_CMV_TARGET_BPS) / 100;
  return { targetPct, alertPct: Math.max(targetPct, (r.cmvAlertBps || DEFAULT_CMV_ALERT_BPS) / 100) };
}

/**
 * Custo operacional por unidade (rateio): despesas do mês ÷ dias trabalhados ÷ unidades vendidas por dia.
 * Ex.: R$ 6.000 ÷ 25 ÷ 100 = R$ 2,40. Sem os três números (ou com zero) não há rateio.
 */
export function opUnitCost(monthlyCents: number | null | undefined, workDays: number | null | undefined, unitsPerDay: number | null | undefined): number | null {
  if (!monthlyCents || !workDays || !unitsPerDay || monthlyCents <= 0 || workDays <= 0 || unitsPerDay <= 0) return null;
  return Math.round(monthlyCents / workDays / unitsPerDay);
}

/** Situação do CMV pelas faixas da loja. */
export function cmvHealthOf(cmvPct: number | null, r: Pick<FinanceRates, 'cmvTargetBps' | 'cmvAlertBps'>): 'good' | 'attention' | 'high' | 'none' {
  if (cmvPct === null) return 'none';
  const { targetPct, alertPct } = cmvLimits(r);
  return cmvPct <= targetPct ? 'good' : cmvPct <= alertPct ? 'attention' : 'high';
}

/** Taxa da forma de pagamento (dinheiro não tem). */
export function paymentFeeBps(rates: FinanceRates, method: string): number {
  if (method === 'PIX') return rates.pixFeeBps;
  if (method === 'CREDIT_CARD') return rates.creditFeeBps;
  if (method === 'CARD_ON_DELIVERY') return rates.cardOnDeliveryFeeBps;
  return 0;
}

/** Na ficha técnica a taxa considerada é a maior entre as formas de pagamento (estimativa conservadora). */
export const worstFeeBps = (r: FinanceRates) => Math.max(r.pixFeeBps, r.creditFeeBps, r.cardOnDeliveryFeeBps);

export interface CostSheet {
  priceCents: number;
  ingredientsCents: number;
  packagingCents: number;
  otherDirectCents: number;
  /** CMV = ingredientes + embalagem + outros custos diretos */
  cmvCents: number;
  cmvPct: number | null;
  /** Impostos + taxa de pagamento + outras despesas % do produto */
  variablePct: number;
  variableCents: number;
  /** Lucro por unidade vendida */
  profitCents: number;
  resultPct: number | null;
  /** Preço para atingir a meta de resultado (null se a meta for impossível). */
  suggestedPriceCents: number | null;
  /** Preço para o CMV ficar no alvo da loja: custo ÷ CMV-alvo (ex.: R$ 9,00 ÷ 30% = R$ 30,00). */
  cmvTargetPriceCents: number | null;
  /** Situação do CMV pelas faixas da loja (padrão: até 30% saudável, acima de 40% alto). */
  cmvHealth: 'good' | 'attention' | 'high' | 'none';
  /** Custo operacional rateado por unidade (0 = loja não configurou). Não entra no CMV. */
  opCostCents: number;
  /** CMV + custo operacional: "custo total estimado" da unidade. */
  totalCostCents: number;
  /** Lucro depois de tirar também o custo operacional (null sem rateio configurado). */
  profitAfterOpCents: number | null;
}

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

export function costSheet(priceCents: number, items: CostItem[], rates: FinanceRates, extraCostBps = 0): CostSheet {
  const sum = (k: CostItemKind) => items.filter((i) => i.kind === k).reduce((s, i) => s + i.costCents, 0);
  const ingredientsCents = sum('INGREDIENT') + sum('PRODUCT');
  const packagingCents = sum('PACKAGING');
  const otherDirectCents = sum('OTHER');
  const cmvCents = ingredientsCents + packagingCents + otherDirectCents;
  const variableBps = rates.salesTaxBps + worstFeeBps(rates) + extraCostBps;
  const variableCents = Math.round((priceCents * variableBps) / 10_000);
  const profitCents = priceCents - cmvCents - variableCents;
  const free = 10_000 - variableBps - rates.targetMarginBps;
  const suggestedPriceCents = cmvCents > 0 && free > 0 ? Math.ceil((cmvCents * 10_000) / free / 10) * 10 : null;
  const cmvPct = pct(cmvCents, priceCents);
  return {
    priceCents,
    ingredientsCents,
    packagingCents,
    otherDirectCents,
    cmvCents,
    cmvPct,
    variablePct: variableBps / 100,
    variableCents,
    profitCents,
    resultPct: pct(profitCents, priceCents),
    suggestedPriceCents,
    cmvTargetPriceCents: cmvCents > 0 ? Math.ceil((cmvCents * 10_000) / (rates.cmvTargetBps || DEFAULT_CMV_TARGET_BPS) / 10) * 10 : null,
    cmvHealth: cmvCents === 0 ? 'none' : cmvHealthOf(cmvPct, rates),
    opCostCents: rates.opUnitCostCents ?? 0,
    totalCostCents: cmvCents + (rates.opUnitCostCents ?? 0),
    profitAfterOpCents: rates.opUnitCostCents ? profitCents - rates.opUnitCostCents : null,
  };
}

/**
 * Cor do resultado (lucro): positivo verde, negativo vermelho, zero neutro.
 * Independe da faixa do CMV: um produto com CMV alto ainda pode dar lucro.
 */
export function resultTone(profitCents: number | null | undefined): 'positive' | 'negative' | 'neutral' {
  if (profitCents == null || profitCents === 0) return 'neutral';
  return profitCents > 0 ? 'positive' : 'negative';
}

/** Teto das outras despesas % do produto (sobre o preço de venda). Acima disso não sobra preço para o custo. */
export const MAX_EXTRA_COST_BPS = 9000;

/** Custo de uma unidade vendida: ficha do produto + custo dos adicionais escolhidos. */
export function unitCost(items: CostItem[], optionCosts: number[] = []): number {
  return items.reduce((s, i) => s + i.costCents, 0) + optionCosts.reduce((s, c) => s + c, 0);
}

/** Custo de uma opção: o custo dela + a ficha do produto do cardápio que ela representa (opção de combo). */
export function optionCost(o: { costCents: number; linkedCostItems?: CostItem[] | null }): number {
  return o.costCents + (o.linkedCostItems ? unitCost(o.linkedCostItems) : 0);
}

/**
 * Custo mínimo das escolhas de um combo: em cada etapa obrigatória, as opções mais baratas.
 * Usado quando o app manda o combo sem dizer o que foi escolhido, e no simulador de promoção.
 */
export function comboMinCost(groups: { minSelect: number; options: { costCents: number; linkedCostItems?: CostItem[] | null }[] }[]): number {
  return groups.reduce((s, g) => {
    const costs = g.options.map(optionCost).sort((a, b) => a - b);
    return s + costs.slice(0, Math.max(0, g.minSelect)).reduce((t, c) => t + c, 0);
  }, 0);
}
