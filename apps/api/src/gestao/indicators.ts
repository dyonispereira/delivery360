/**
 * Indicadores de vendas (regras puras, sem banco).
 * Fuso: Brasília, UTC−3 fixo (o mesmo de `cardapio/schedule.ts`).
 * Valores em centavos. A receita é o que o cliente pagou (`totalCents`), igual ao caixa.
 */

const BRT_OFFSET_MS = 3 * 60 * 60 * 1000;

/** Ordem fixa das origens na tela (os nomes saem de `orderOrigin()`). */
export const ORIGINS = ['PDV (balcão)', 'Cardápio Digital', 'Salão', 'Totem (autoatendimento)', 'iFood', '99Food', 'Keeta'] as const;

export const WEEKDAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'] as const;

export interface SaleFact {
  createdAt: Date;
  origin: string;
  /** O que o cliente pagou. */
  totalCents: number;
  /** Todos os descontos do pedido (cupom, preço de/por, fidelidade): só para informação, a DRE já os deduz em 2.4. */
  discountCents: number;
}

export interface Totals {
  orders: number;
  revenueCents: number;
  ticketCents: number;
  discountCents: number;
}

/** Dia (AAAA-MM-DD), dia da semana (0 = domingo) e hora no horário de Brasília. */
export function brtParts(d: Date) {
  const b = new Date(d.getTime() - BRT_OFFSET_MS);
  return { day: b.toISOString().slice(0, 10), weekday: b.getUTCDay(), hour: b.getUTCHours() };
}

/** Início e fim (exclusivo) do período em UTC, a partir de dias de Brasília. */
export function brtRange(from: string, to: string) {
  const start = new Date(`${from}T03:00:00.000Z`);
  const end = new Date(new Date(`${to}T03:00:00.000Z`).getTime() + 86_400_000);
  return { start, end };
}

export function addDays(day: string, n: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
}

/** Período anterior do mesmo tamanho, logo antes (ex.: 1 a 30/11 -> 2 a 31/10). */
export function previousPeriod(from: string, to: string) {
  const n = daysBetween(from, to);
  return { from: addDays(from, -n), to: addDays(from, -1) };
}

export function totals(rows: SaleFact[]): Totals {
  const revenueCents = rows.reduce((s, r) => s + r.totalCents, 0);
  return {
    orders: rows.length,
    revenueCents,
    ticketCents: rows.length ? Math.round(revenueCents / rows.length) : 0,
    discountCents: rows.reduce((s, r) => s + r.discountCents, 0),
  };
}

/** Variação em % (uma casa). Sem base no período anterior: null (não dá para comparar). */
export function deltaPct(current: number, previous: number): number | null {
  if (!previous) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

const share = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);

/** Vendas por origem (PDV, Cardápio Digital, Salão, Totem, apps), sempre na mesma ordem e com as zeradas. */
export function byOrigin(rows: SaleFact[]) {
  const all = totals(rows);
  const names = [...ORIGINS, ...new Set(rows.map((r) => r.origin).filter((o) => !(ORIGINS as readonly string[]).includes(o)))];
  return names.map((origin) => {
    const t = totals(rows.filter((r) => r.origin === origin));
    return { origin, ...t, sharePct: share(t.revenueCents, all.revenueCents) };
  });
}

/** Vendas por hora do dia (0 a 23). */
export function byHour(rows: SaleFact[]) {
  return Array.from({ length: 24 }, (_, hour) => {
    const t = totals(rows.filter((r) => brtParts(r.createdAt).hour === hour));
    return { hour, orders: t.orders, revenueCents: t.revenueCents };
  });
}

/** Vendas por dia da semana, com a média por dia (o período pode ter 4 sextas e 5 sábados). */
export function byWeekday(rows: SaleFact[], from: string, to: string) {
  const count = Array(7).fill(0) as number[];
  for (let d = from; d <= to; d = addDays(d, 1)) count[new Date(`${d}T12:00:00Z`).getUTCDay()]++;
  return WEEKDAYS.map((label, weekday) => {
    const t = totals(rows.filter((r) => brtParts(r.createdAt).weekday === weekday));
    const days = count[weekday];
    return { weekday, label, days, orders: t.orders, revenueCents: t.revenueCents, avgRevenueCents: days ? Math.round(t.revenueCents / days) : 0 };
  });
}

/** Vendas dia a dia (inclusive os dias sem venda). */
export function byDay(rows: SaleFact[], from: string, to: string) {
  const map = new Map<string, SaleFact[]>();
  for (const r of rows) {
    const d = brtParts(r.createdAt).day;
    map.set(d, [...(map.get(d) ?? []), r]);
  }
  const out: { day: string; orders: number; revenueCents: number }[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const t = totals(map.get(d) ?? []);
    out.push({ day: d, orders: t.orders, revenueCents: t.revenueCents });
  }
  return out;
}

// ---------- Curva ABC ----------

export interface AbcInput {
  key: string;
  name: string;
  quantity: number;
  revenueCents: number;
  /** Custo pela ficha técnica (unitCostCents × quantidade). Zero = sem ficha. */
  cmvCents?: number;
}

export type AbcClass = 'A' | 'B' | 'C';

/**
 * Curva ABC por faturamento: ordena do que mais vende para o que menos vende e soma a participação.
 * A = produtos que fazem até 80% do faturamento; B = de 80% a 95%; C = o resto.
 * O produto que "cruza" a linha fica na classe de cima (ex.: o que leva de 78% a 83% é A).
 */
export function abcCurve(items: AbcInput[], limits = { a: 80, b: 95 }) {
  const map = new Map<string, Required<AbcInput>>();
  for (const i of items) {
    const row = map.get(i.key) ?? { key: i.key, name: i.name, quantity: 0, revenueCents: 0, cmvCents: 0 };
    row.quantity += i.quantity;
    row.revenueCents += i.revenueCents;
    row.cmvCents += i.cmvCents ?? 0;
    map.set(i.key, row);
  }
  const rows = [...map.values()].sort((a, b) => b.revenueCents - a.revenueCents || b.quantity - a.quantity || a.name.localeCompare(b.name));
  const total = rows.reduce((s, r) => s + r.revenueCents, 0);
  let before = 0;
  const out = rows.map((r) => {
    const startPct = total ? (before / total) * 100 : 0;
    before += r.revenueCents;
    const klass: AbcClass = startPct < limits.a ? 'A' : startPct < limits.b ? 'B' : 'C';
    // Margem bruta pela ficha técnica; sem ficha fica desconhecida (não é 100%).
    const marginPct = r.cmvCents > 0 && r.revenueCents > 0 ? share(r.revenueCents - r.cmvCents, r.revenueCents) : null;
    return { ...r, sharePct: share(r.revenueCents, total), cumulativePct: share(before, total), class: klass, marginPct };
  });
  const summary = (['A', 'B', 'C'] as const).map((c) => {
    const l = out.filter((r) => r.class === c);
    const revenueCents = l.reduce((s, r) => s + r.revenueCents, 0);
    return { class: c, products: l.length, revenueCents, sharePct: share(revenueCents, total) };
  });
  return { rows: out, summary, totalCents: total };
}
