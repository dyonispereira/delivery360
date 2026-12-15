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
  /** Blend por percentual: quanto este corte representa da mistura (ex.: 40 = 40%). */
  pct?: number;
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
  /** Blend por percentual: peso cru de 1 unidade pronta, em gramas (ex.: 120). Vazio = receita em quantidades. */
  blendUnitGrams?: number | null;
}

// ---------- Blend por percentual ----------
// Ex.: hambúrguer de 120 g, 40% patinho + 30% maminha + 30% bacon. O lote de 100 usa 4,8 kg + 3,6 kg + 3,6 kg.

export const isMassUnit = (u: PrepUnit) => u === 'KG' || u === 'G';
/** Quantidade em gramas (só para kg e g). */
export const toGrams = (qty: number, unit: PrepUnit) => qty * BASE[unit].factor;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** Soma dos percentuais do blend, com 1 casa (100 = fechado). */
export const blendTotalPct = (pcts: number[]) => round1(pcts.reduce((s, p) => s + (Number.isFinite(p) ? p : 0), 0));

/** Peso previsto de um corte: em 1 unidade (gramas) e no lote inteiro (na medida do corte). */
export function blendWeights(pct: number, unitGrams: number, yieldQty: number, unit: PrepUnit) {
  const perUnitGrams = round1((unitGrams * pct) / 100);
  const batchGrams = (unitGrams * pct * yieldQty) / 100;
  return { perUnitGrams, batchQty: round3(batchGrams / BASE[unit].factor) };
}

/** Problema do blend para mostrar ao dono, ou null se está certo. */
export function blendProblem(lines: { name: string; pct?: number; unit: PrepUnit }[], unitGrams: number): string | null {
  if (!(unitGrams > 0)) return 'Informe o peso de 1 unidade em gramas (ex.: 120).';
  const notMass = lines.find((l) => !isMassUnit(l.unit));
  if (notMass) return `No blend, cada corte é medido em peso (kg ou g). Confira "${notMass.name}".`;
  const noPct = lines.find((l) => !(typeof l.pct === 'number' && l.pct > 0));
  if (noPct) return `Informe o percentual de "${noPct.name}".`;
  const total = blendTotalPct(lines.map((l) => l.pct ?? 0));
  if (total !== 100) return total < 100 ? `O blend soma ${total}%. Faltam ${round1(100 - total)}% para fechar 100%.` : `O blend soma ${total}%. Passou ${round1(total - 100)}% de 100%.`;
  return null;
}

/** Recalcula a quantidade de cada corte pelo percentual (a quantidade guardada é sempre a do lote). */
export function applyBlend<T extends { pct?: number; unit: PrepUnit; qty: number }>(lines: T[], unitGrams: number, yieldQty: number): T[] {
  return lines.map((l) => ({ ...l, qty: blendWeights(l.pct ?? 0, unitGrams, yieldQty, l.unit).batchQty }));
}

// ---------- Produção: previsto x usado de verdade ----------

/** Um corte numa produção registrada. Quantidades na medida do corte. */
export interface ProductionLine {
  name: string;
  unit: PrepUnit;
  stockItemId?: string;
  /** Custo de 1 medida no momento da produção, em centavos. */
  priceCents: number;
  /** Proporção que a receita pede (%), quando é possível calcular. */
  targetPct: number | null;
  plannedQty: number;
  /** O que foi usado de verdade (igual ao previsto quando ninguém informou). */
  usedQty: number;
}

export interface LotSummary {
  plannedCents: number;
  realCents: number;
  /** Proporção real de cada corte (%), só quando todos são pesados. */
  realPct: (number | null)[];
  /** Peso cru médio de 1 unidade pronta (gramas), só quando todos são pesados. */
  avgUnitGrams: number | null;
}

const allMass = (lines: { unit: PrepUnit }[]) => lines.length > 0 && lines.every((l) => isMassUnit(l.unit));

/** Monta as linhas de uma produção: previsto pela receita e usado de verdade (vazio = previsto). */
export function productionLines(inputs: PrepInput[], yieldQty: number, qty: number, used: (number | null | undefined)[] = []): ProductionLine[] {
  const factor = yieldQty > 0 ? qty / yieldQty : 0;
  const shares = prepSummary(inputs, yieldQty).lines.map((l) => l.sharePct);
  return inputs.map((i, k) => {
    const plannedQty = round3(i.qty * factor);
    const u = used[k];
    return {
      name: i.name,
      unit: i.unit,
      ...(i.stockItemId ? { stockItemId: i.stockItemId } : {}),
      priceCents: i.priceCents,
      targetPct: typeof i.pct === 'number' ? i.pct : shares[k],
      plannedQty,
      usedQty: typeof u === 'number' && Number.isFinite(u) && u >= 0 ? round3(u) : plannedQty,
    };
  });
}

export function lotSummary(lines: ProductionLine[], qty: number): LotSummary {
  const plannedCents = lines.reduce((s, l) => s + Math.round(l.plannedQty * l.priceCents), 0);
  const realCents = lines.reduce((s, l) => s + Math.round(l.usedQty * l.priceCents), 0);
  if (!allMass(lines)) return { plannedCents, realCents, realPct: lines.map(() => null), avgUnitGrams: null };
  const grams = lines.map((l) => toGrams(l.usedQty, l.unit));
  const total = grams.reduce((s, g) => s + g, 0);
  return {
    plannedCents,
    realCents,
    realPct: grams.map((g) => (total > 0 ? round1((g / total) * 100) : null)),
    avgUnitGrams: qty > 0 ? round1(total / qty) : null,
  };
}

/** Produção registrada, como a API guarda. */
export interface ProductionRecord {
  prepId: string | null;
  prepName: string;
  qty: number;
  /** Peso de 1 unidade que o blend pedia (gramas), quando o preparo é blend. */
  unitGrams: number | null;
  lines: ProductionLine[];
  /** Alguém informou o peso real de pelo menos um corte. */
  hasActual: boolean;
}

export interface ProportionRow {
  prepId: string | null;
  prepName: string;
  lots: number;
  lotsWithActual: number;
  /** Só lotes com peso real informado. */
  lines: { name: string; unit: PrepUnit; targetPct: number | null; realPct: number | null; diffPct: number | null; plannedQty: number; usedQty: number }[];
  /** 100% = seguiu o blend à risca. Soma das diferenças de proporção / 2, tirada de 100. */
  adherencePct: number | null;
  targetUnitGrams: number | null;
  avgUnitGrams: number | null;
  /** Custo real − custo previsto pela receita, nos lotes com peso real. Positivo = gastou mais. */
  extraCents: number;
}

/**
 * Relatório de proporção: compara o que a receita pede com o que foi usado de verdade,
 * por preparo, somando só os lotes em que alguém pesou os cortes.
 */
export function proportionReport(records: ProductionRecord[]): ProportionRow[] {
  const groups = new Map<string, ProductionRecord[]>();
  for (const r of records) {
    const key = r.prepId ?? `nome:${r.prepName}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const rows: ProportionRow[] = [];
  for (const list of groups.values()) {
    const last = list[list.length - 1];
    const real = list.filter((r) => r.hasActual);
    const byLine = new Map<string, { name: string; unit: PrepUnit; targetPct: number | null; planned: number; used: number; mass: boolean }>();
    let extraCents = 0;
    let units = 0;
    for (const r of real) {
      const s = lotSummary(r.lines, r.qty);
      extraCents += s.realCents - s.plannedCents;
      units += r.qty;
      for (const l of r.lines) {
        const key = l.stockItemId ?? plainName(l.name);
        const cur = byLine.get(key) ?? { name: l.name, unit: l.unit, targetPct: l.targetPct, planned: 0, used: 0, mass: true };
        cur.name = l.name;
        cur.targetPct = l.targetPct;
        cur.unit = l.unit;
        cur.mass = cur.mass && isMassUnit(l.unit);
        // Soma na menor medida (g, ml, un) para juntar lotes com kg e g.
        cur.planned += l.plannedQty * BASE[l.unit].factor;
        cur.used += l.usedQty * BASE[l.unit].factor;
        byLine.set(key, cur);
      }
    }
    const lines = [...byLine.values()];
    const mass = lines.length > 0 && lines.every((l) => l.mass);
    const usedTotal = lines.reduce((s, l) => s + l.used, 0);
    const outLines = lines.map((l) => {
      const realPct = mass && usedTotal > 0 ? round1((l.used / usedTotal) * 100) : null;
      return {
        name: l.name,
        unit: l.unit,
        targetPct: l.targetPct,
        realPct,
        diffPct: realPct !== null && l.targetPct !== null ? round1(realPct - l.targetPct) : null,
        plannedQty: round3(l.planned / BASE[l.unit].factor),
        usedQty: round3(l.used / BASE[l.unit].factor),
      };
    });
    const diffs = outLines.map((l) => l.diffPct);
    const adherencePct = outLines.length && diffs.every((d) => d !== null) ? round1(Math.max(0, 100 - diffs.reduce((s, d) => s + Math.abs(d!), 0) / 2)) : null;
    rows.push({
      prepId: last.prepId,
      prepName: last.prepName,
      lots: list.length,
      lotsWithActual: real.length,
      lines: outLines,
      adherencePct,
      targetUnitGrams: last.unitGrams,
      avgUnitGrams: mass && units > 0 ? round1(usedTotal / units) : null,
      extraCents,
    });
  }
  return rows.sort((a, b) => a.prepName.localeCompare(b.prepName, 'pt-BR'));
}

const plainName = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
