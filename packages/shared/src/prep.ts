/**
 * Preparos (produção própria): hambúrguer, molho, massa...
 * Ex.: 6 kg de coxão duro (R$ 42,99/kg) + 4 kg de ponta de peito (R$ 37,99/kg) rendem 100 hambúrgueres.
 * O custo de 1 unidade do preparo entra na ficha técnica dos lanches e se atualiza quando o preço da carne muda.
 */

export type PrepUnit = 'KG' | 'G' | 'L' | 'ML' | 'UN';

export const PREP_UNIT_LABELS: Record<PrepUnit, string> = { KG: 'kg', G: 'g', L: 'litro', ML: 'ml', UN: 'unidade' };

/** Unidades de peso e volume, para mostrar a proporção da mistura (60% / 40%). */
const BASE: Record<PrepUnit, { group: 'mass' | 'volume' | 'unit'; factor: number }> = {
  KG: { group: 'mass', factor: 1000 },
  G: { group: 'mass', factor: 1 },
  L: { group: 'volume', factor: 1000 },
  ML: { group: 'volume', factor: 1 },
  UN: { group: 'unit', factor: 1 },
};

export interface PrepInput {
  /** Matéria-prima. Ex.: Coxão duro. */
  name: string;
  /** Quantidade usada em uma receita (ex.: 6). */
  qty: number;
  unit: PrepUnit;
  /** Preço pago por 1 unidade de compra (ex.: R$ 42,99 por kg), em centavos. */
  priceCents: number;
  /** Item do estoque: o preço vem do custo médio e a produção dá baixa. */
  stockItemId?: string;
}

export interface PrepSummary {
  /** Custo de toda a receita (soma da matéria-prima). */
  totalCents: number;
  /** Custo de 1 unidade pronta (ex.: 1 hambúrguer). */
  unitCostCents: number;
  /** Custo e proporção (%) de cada matéria-prima; % só quando todas usam a mesma medida (peso ou volume). */
  lines: { name: string; costCents: number; sharePct: number | null }[];
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function prepSummary(inputs: PrepInput[], yieldQty: number): PrepSummary {
  const lines = inputs.map((i) => ({ name: i.name, costCents: Math.round(i.qty * i.priceCents), base: i.qty * BASE[i.unit].factor, group: BASE[i.unit].group }));
  const totalCents = lines.reduce((s, l) => s + l.costCents, 0);
  const groups = new Set(lines.map((l) => l.group));
  const sameMeasure = groups.size === 1 && !groups.has('unit');
  const totalBase = lines.reduce((s, l) => s + l.base, 0);
  return {
    totalCents,
    unitCostCents: yieldQty > 0 ? Math.round(totalCents / yieldQty) : 0,
    lines: lines.map((l) => ({ name: l.name, costCents: l.costCents, sharePct: sameMeasure && totalBase > 0 ? round1((l.base / totalBase) * 100) : null })),
  };
}

/** Custo de um item da ficha técnica que usa um preparo: quantas unidades do preparo × custo de 1 unidade. */
export const prepItemCost = (unitCostCents: number, qty: number) => Math.round(unitCostCents * qty);

/** Preparo como a API devolve. */
export interface Prep {
  id: string;
  name: string;
  /** Quantas unidades a receita rende (ex.: 100). */
  yieldQty: number;
  /** Nome da unidade pronta (ex.: hambúrguer de 100 g). */
  yieldLabel: string;
  inputs: PrepInput[];
  unitCostCents: number;
  /** Quantos produtos do cardápio usam este preparo. */
  usedBy?: number;
  /** Item do estoque com o preparo pronto (criado na primeira produção). */
  stockItemId?: string | null;
}
