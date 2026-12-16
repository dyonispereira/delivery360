/**
 * Indicadores de vendas (regras puras, sem banco).
 * Fuso: Brasília, UTC−3 fixo (o mesmo de `cardapio/schedule.ts`).
 * Valores em centavos. A receita é o que o cliente pagou (`totalCents`), igual ao caixa.
 */

const BRT_OFFSET_MS = 3 * 60 * 60 * 1000;

/** Ordem fixa das origens na tela (os nomes saem de `orderOrigin()`). */
export const ORIGINS = ['PDV (balcão)', 'Telefone', 'Cardápio Digital', 'Salão', 'Totem (autoatendimento)', 'iFood', '99Food', 'Keeta'] as const;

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

// ---------- Dia, semana e mês ----------

export type Grain = 'day' | 'week' | 'month';

/** Segunda-feira da semana do dia (a semana do restaurante vai de segunda a domingo). */
export function weekStart(day: string) {
  const wd = new Date(`${day}T12:00:00Z`).getUTCDay();
  return addDays(day, -((wd + 6) % 7));
}

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const dm = (d: string) => `${d.slice(8)}/${d.slice(5, 7)}`;

/** Agrupa uma série diária por dia, semana (seg a dom) ou mês, somando os campos numéricos. */
export function rollup<T extends { day: string }>(daily: T[], grain: Grain, from: string, to: string) {
  const out = new Map<string, { key: string; label: string; from: string; to: string; days: number; sums: Record<string, number> }>();
  for (const row of daily) {
    const key = grain === 'day' ? row.day : grain === 'week' ? weekStart(row.day) : row.day.slice(0, 7);
    let b = out.get(key);
    if (!b) {
      const start = grain === 'month' ? `${key}-01` : key;
      const end = grain === 'day' ? key : grain === 'week' ? addDays(key, 6) : addDays(`${addDays(`${key}-28`, 4).slice(0, 7)}-01`, -1);
      const label = grain === 'day' ? dm(key) : grain === 'week' ? `${dm(start < from ? from : start)} a ${dm(end > to ? to : end)}` : `${MONTHS[Number(key.slice(5)) - 1]}/${key.slice(2, 4)}`;
      b = { key, label, from: start < from ? from : start, to: end > to ? to : end, days: 0, sums: {} };
      out.set(key, b);
    }
    b.days++;
    for (const [k, v] of Object.entries(row)) if (typeof v === 'number') b.sums[k] = (b.sums[k] ?? 0) + v;
  }
  type Bucket = { key: string; label: string; from: string; to: string; days: number } & Omit<T, 'day'>;
  return [...out.values()].map(({ sums, ...rest }) => ({ ...rest, ...sums }) as unknown as Bucket);
}

/** Os N melhores e piores de uma lista pelo campo (empate: nome). */
export function ranking<T extends { name: string }>(rows: T[], by: (r: T) => number) {
  const sorted = [...rows].sort((a, b) => by(b) - by(a) || a.name.localeCompare(b.name));
  return sorted.map((r, i) => ({ ...r, position: i + 1 }));
}

// ---------- Entregas ----------

export interface DeliveryFact {
  /** Quando o pedido foi feito e quando foi entregue. */
  createdAt: Date;
  deliveredAt: Date;
  courierId: string | null;
  courierName: string | null;
  zone: string | null;
  /** Taxa de entrega cobrada do cliente. */
  feeCents: number;
  rating: number | null;
}

const minutes = (f: DeliveryFact) => Math.max(0, Math.round((f.deliveredAt.getTime() - f.createdAt.getTime()) / 60_000));
const avg = (list: number[]) => (list.length ? Math.round(list.reduce((s, n) => s + n, 0) / list.length) : null);
const avg1 = (list: number[]) => (list.length ? Math.round((list.reduce((s, n) => s + n, 0) / list.length) * 10) / 10 : null);

/** Entregas dia a dia (com os dias sem entrega), com tempo médio do pedido até a entrega. */
export function deliveriesByDay(rows: DeliveryFact[], from: string, to: string) {
  const map = new Map<string, DeliveryFact[]>();
  for (const r of rows) {
    const d = brtParts(r.deliveredAt).day;
    map.set(d, [...(map.get(d) ?? []), r]);
  }
  const out: { day: string; deliveries: number; minutesSum: number; feeCents: number }[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const l = map.get(d) ?? [];
    out.push({ day: d, deliveries: l.length, minutesSum: l.reduce((s, f) => s + minutes(f), 0), feeCents: l.reduce((s, f) => s + f.feeCents, 0) });
  }
  return out;
}

/** Resumo por motoboy: entregas, tempo médio, nota média e ocorrências (não conseguiu entregar). */
export function byCourier(rows: DeliveryFact[], couriers: { id: string; name: string; feeCents: number }[], issues: Map<string, number>) {
  return ranking(
    couriers.map((c) => {
      const l = rows.filter((r) => r.courierId === c.id);
      const ratings = l.map((r) => r.rating).filter((n): n is number => n !== null);
      return {
        courierId: c.id,
        name: c.name,
        deliveries: l.length,
        avgMinutes: avg(l.map(minutes)),
        rating: avg1(ratings),
        issues: issues.get(c.id) ?? 0,
        // Custo pelo valor por entrega de hoje no cadastro do motoboy.
        costCents: l.length * c.feeCents,
      };
    }),
    (r) => r.deliveries,
  );
}

/** Resumo por bairro: entregas, tempo médio e taxa cobrada. */
export function byZone(rows: DeliveryFact[]) {
  const names = [...new Set(rows.map((r) => r.zone ?? 'Sem bairro'))];
  return ranking(
    names.map((name) => {
      const l = rows.filter((r) => (r.zone ?? 'Sem bairro') === name);
      return { name, deliveries: l.length, avgMinutes: avg(l.map(minutes)), feeCents: l.reduce((s, f) => s + f.feeCents, 0) };
    }),
    (r) => r.deliveries,
  );
}

export function deliveryTotals(rows: DeliveryFact[]) {
  return { deliveries: rows.length, avgMinutes: avg(rows.map(minutes)), feeCents: rows.reduce((s, f) => s + f.feeCents, 0) };
}
