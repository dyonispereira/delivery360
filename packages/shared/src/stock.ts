/**
 * Estoque: itens comprados (carne, pão, queijo, refrigerante...) com saldo e custo médio.
 * Quantidades em milésimos da medida do item (1 kg = 1000; 1 unidade = 1000), para não errar conta com vírgula.
 * O custo médio é por 1 medida do item (ex.: R$ 42,99 o kg).
 */
import type { CostItem } from './costing';
import type { PrepUnit } from './prep';

export type StockUnit = PrepUnit;

export const STOCK_UNIT_SHORT: Record<StockUnit, string> = { KG: 'kg', G: 'g', L: 'L', ML: 'ml', UN: 'un' };

/** Tipos de movimento do estoque. */
export type StockMoveKind = 'COMPRA' | 'PRODUCAO_ENTRADA' | 'PRODUCAO_SAIDA' | 'VENDA' | 'ESTORNO_VENDA' | 'AJUSTE' | 'PERDA' | 'COMPRA_CANCELADA' | 'ENTRADA_AVULSA' | 'SAIDA_AVULSA' | 'USO_CONSUMO';

export const STOCK_MOVE_LABELS: Record<StockMoveKind, string> = {
  COMPRA: 'Compra',
  ENTRADA_AVULSA: 'Entrada avulsa',
  SAIDA_AVULSA: 'Saída avulsa',
  PRODUCAO_ENTRADA: 'Produção (entrou)',
  PRODUCAO_SAIDA: 'Produção (usado)',
  VENDA: 'Venda',
  ESTORNO_VENDA: 'Pedido cancelado (voltou)',
  AJUSTE: 'Ajuste de contagem',
  PERDA: 'Perda',
  USO_CONSUMO: 'Uso e consumo',
  COMPRA_CANCELADA: 'Compra cancelada',
};

/**
 * Baixa interna: produto perdido (vencido, estragado...) ou usado na casa (refeição da equipe, cortesia...).
 * Sai do estoque pelo custo médio e, na DRE, o custo sai da conta da compra (3.1/3.2/3.3) e vai para
 * 3.4 Perdas ou 8.6 Uso e consumo interno. Não mexe no caixa: o dinheiro já saiu na compra.
 */
export type WriteOffKind = 'PERDA' | 'USO_CONSUMO';

export const WRITE_OFF_LABELS: Record<WriteOffKind, string> = { PERDA: 'Perda', USO_CONSUMO: 'Uso e consumo' };

/** Conta da DRE que recebe o custo da baixa. */
export const WRITE_OFF_ACCOUNT: Record<WriteOffKind, string> = { PERDA: '3.4', USO_CONSUMO: '8.6' };

export const WRITE_OFF_REASONS: Record<WriteOffKind, { code: string; label: string }[]> = {
  PERDA: [
    { code: 'VENCIDO', label: 'Vencido' },
    { code: 'ESTRAGADO', label: 'Estragado ou mal armazenado' },
    { code: 'DANIFICADO', label: 'Danificado (caiu, quebrou, amassou)' },
    { code: 'PREPARO_ERRADO', label: 'Preparo errado ou queimado' },
    { code: 'DEVOLUCAO', label: 'Devolução de entrega sem condição de venda' },
    { code: 'OUTRO', label: 'Outro motivo' },
  ],
  USO_CONSUMO: [
    { code: 'REFEICAO_EQUIPE', label: 'Refeição da equipe' },
    { code: 'CORTESIA', label: 'Cortesia para cliente' },
    { code: 'DEGUSTACAO', label: 'Degustação ou teste de receita' },
    { code: 'DEVOLUCAO', label: 'Devolução de entrega usada na casa' },
    { code: 'OUTRO', label: 'Outro motivo' },
  ],
};

export function writeOffReasonLabel(kind: WriteOffKind, code: string) {
  return WRITE_OFF_REASONS[kind]?.find((r) => r.code === code)?.label ?? code;
}

/** Contas do DRE para a compra de estoque (vira conta a pagar). */
export const STOCK_PURCHASE_ACCOUNTS = [
  { code: '3.1', label: 'Alimentos' },
  { code: '3.2', label: 'Bebidas' },
  { code: '3.3', label: 'Embalagens' },
] as const;

export const toMilli = (qty: number) => Math.round(qty * 1000);
export const fromMilli = (milli: number) => milli / 1000;

/**
 * Custo de 1 medida guardado com 4 casas depois do centavo: em itens de g ou ml o custo é fração de centavo
 * (óleo de 900 ml por R$ 7,99 = 0,8878 centavo/ml). Arredondar para centavo inteiro errava até 50%.
 * Só os totais em dinheiro (custo da ficha, valor do estoque) arredondam para centavos.
 */
export const roundUnitCost = (cents: number) => Math.round(cents * 10_000) / 10_000;

/** Custo de 1 medida numa compra: valor pago ÷ quantidade (na medida do item). */
export const purchaseUnitCost = (totalCents: number, qtyMilli: number) => (qtyMilli > 0 ? roundUnitCost((totalCents * 1000) / qtyMilli) : 0);

/** Custo médio ponderado depois de uma entrada. Saldo zerado ou negativo: vale o custo da entrada. */
export function weightedAvgCost(balanceMilli: number, avgCents: number, inMilli: number, inUnitCents: number): number {
  if (inMilli <= 0) return avgCents;
  if (balanceMilli <= 0) return roundUnitCost(inUnitCents);
  return roundUnitCost((balanceMilli * avgCents + inMilli * inUnitCents) / (balanceMilli + inMilli));
}

/**
 * Desfaz uma entrada no custo médio (compra cancelada): tira a quantidade e o custo dela da média.
 * Se o saldo zerar, mantém a média atual (a próxima compra define o custo). Nunca fica negativo.
 */
export function avgCostWithout(balanceMilli: number, avgCents: number, outMilli: number, outUnitCents: number): number {
  if (outMilli <= 0) return avgCents;
  const remaining = balanceMilli - outMilli;
  if (remaining <= 0) return avgCents;
  return Math.max(0, roundUnitCost((balanceMilli * avgCents - outMilli * outUnitCents) / remaining));
}

/** Custo de uma quantidade (em milésimos) pelo custo de 1 medida. */
export const costOfMilli = (milli: number, unitCents: number) => Math.round((milli * unitCents) / 1000);

/**
 * Quanto 1 unidade do produto tira do estoque, pela ficha técnica.
 * Item ligado ao estoque: a quantidade dele. Preparo: as unidades do preparo pronto (se o preparo tem item no estoque).
 */
export function productConsumption(items: CostItem[], prepStockItem: Map<string, string>): Map<string, number> {
  const out = new Map<string, number>();
  const add = (id: string, milli: number) => out.set(id, (out.get(id) ?? 0) + milli);
  for (const i of items) {
    if (i.stockItemId && i.stockQty) add(i.stockItemId, toMilli(i.stockQty));
    else if (i.prepId) {
      const stockId = prepStockItem.get(i.prepId);
      if (stockId) add(stockId, toMilli(i.prepQty ?? 1));
    }
  }
  return out;
}

/**
 * Quantas unidades do produto dá para montar com o saldo atual (o item que acaba primeiro manda).
 * null quando a ficha técnica não usa nenhum item do estoque.
 */
export function buildableUnits(consumption: Map<string, number>, balances: Map<string, number>): { units: number; limitingItemId: string } | null {
  let best: { units: number; limitingItemId: string } | null = null;
  for (const [id, need] of consumption) {
    if (need <= 0) continue;
    const units = Math.max(0, Math.floor((balances.get(id) ?? 0) / need));
    if (!best || units < best.units) best = { units, limitingItemId: id };
  }
  return best;
}

/** Item do estoque como a API devolve. */
export interface StockItem {
  id: string;
  name: string;
  unit: StockUnit;
  /** Saldo em milésimos (1 kg = 1000). */
  qtyMilli: number;
  /** Custo médio de 1 medida (ex.: 1 kg). */
  avgCostCents: number;
  referenceCostCents?: number | null;
  /** Saldo mínimo para avisar (milésimos). */
  minQtyMilli: number | null;
  /** Embalagem padrão da compra (ex.: "Caixa" com 15 un, "Garrafa" com 0,9 L): conteúdo em milésimos da medida do item. */
  packName?: string | null;
  packSizeMilli?: number | null;
  /** Preparo que produz este item (ex.: Hambúrguer da casa). */
  prepId: string | null;
}


export const stockUnitCost = (item: Pick<StockItem, 'avgCostCents' | 'referenceCostCents'>) =>
  item.avgCostCents > 0 ? item.avgCostCents : item.referenceCostCents ?? 0;

export function stockAlert(item: { qtyMilli: number; minQtyMilli: number | null }): 'SEM_ESTOQUE' | 'BAIXO' | null {
  if (item.qtyMilli <= 0) return 'SEM_ESTOQUE';
  return item.minQtyMilli !== null && item.qtyMilli < item.minQtyMilli ? 'BAIXO' : null;
}


/** Medidas intercambiáveis na ficha, mantendo a quantidade armazenada na medida do estoque. */
export function stockMeasureOptions(unit: StockUnit): StockUnit[] {
  if (unit === 'L' || unit === 'ML') return ['L', 'ML'];
  if (unit === 'KG' || unit === 'G') return ['KG', 'G'];
  return ['UN'];
}

export function convertStockQty(qty: number, from: StockUnit, to: StockUnit): number {
  if (from === to) return qty;
  if (!stockMeasureOptions(to).includes(from)) return NaN;
  return to === 'L' || to === 'KG' ? qty / 1000 : qty * 1000;
}

/**
 * Troca da medida de um item do estoque: quanto multiplicar as quantidades (kg → g = 1000, g → kg = 0,001).
 * O custo de 1 medida divide pelo mesmo fator. NaN = medidas que não se convertem (kg ↔ un).
 */
export function unitChangeFactor(from: StockUnit, to: StockUnit): number {
  return convertStockQty(1, from, to);
}

/** Medida pequena (g, ml): o custo aparece por kg ou litro, que é como o dono compra e compara preço. */
export function unitCostLabel(unitCents: number, unit: StockUnit, format: (cents: number) => string): string {
  if (unit === 'G') return `${format(unitCents * 1000)}/kg`;
  if (unit === 'ML') return `${format(unitCents * 1000)}/L`;
  return `${format(unitCents)}/${STOCK_UNIT_SHORT[unit]}`;
}

/**
 * Compra por embalagem: quantas embalagens × conteúdo de cada uma, convertido para a medida do item.
 * Ex.: 1 garrafa de 900 ml num item em litros = 0,9 L; 2 caixas de 15 un = 30 un.
 * NaN quando a medida do conteúdo não combina com a do item (ex.: ml num item em kg) ou os números não servem.
 */
export function packQty(packs: number, size: number, sizeUnit: StockUnit, itemUnit: StockUnit): number {
  if (!(packs > 0) || !(size > 0)) return NaN;
  const each = convertStockQty(size, sizeUnit, itemUnit);
  return Number.isFinite(each) ? Math.round(packs * each * 1000) / 1000 : NaN;
}
