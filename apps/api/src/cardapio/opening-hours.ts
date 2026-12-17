/**
 * Horário de funcionamento (funções puras), no fuso da loja (pela cidade ou escolhido; Brasília se não tiver).
 * Com o horário automático ligado, a loja abre e fecha sozinha pelos intervalos de cada dia da semana;
 * uma exceção por data (feriado) troca os intervalos daquele dia. "Fechar agora" vale até o fim do
 * intervalo em que a loja está. Pedidos dos apps (iFood...) seguem o horário do app: não passam por aqui.
 */
import { localAt, localDay, storeTimezone } from '@delivery360/shared';

export interface OpeningInterval {
  /** 0 = domingo. */
  weekday: number;
  /** "HH:MM". Fechar antes de abrir = passa da meia-noite (ex.: 18:00 às 02:00). */
  opens: string;
  closes: string;
}

export interface HoursException {
  /** AAAA-MM-DD */
  date: string;
  /** Fechado o dia todo. Sem isto, abre só no horário abaixo. */
  closed?: boolean;
  opens?: string;
  closes?: string;
}

export interface HoursRules {
  isOpen: boolean;
  hoursEnabled: boolean;
  openingHours: unknown;
  hoursExceptions: unknown;
  closedUntil: Date | null;
  /** Fuso escolhido (vazio = pela cidade). */
  timezone?: string | null;
  city?: string | null;
}

export interface OpenState {
  open: boolean;
  /** Abrindo e fechando pelo horário. */
  auto: boolean;
  /** Aberta: quando fecha (ISO). */
  closesAt: string | null;
  /** Fechada: quando abre de novo (ISO), olhando até 8 dias à frente. */
  opensAt: string | null;
  /** O dono fechou antes da hora ("fechar agora"). */
  closedEarly: boolean;
}

const MIN = 60_000;
export const HHMM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();

/** Lista guardada no banco (Json) → intervalos válidos, sem repetir, em ordem. */
export function cleanIntervals(v: unknown): OpeningInterval[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  return v
    .filter((i): i is OpeningInterval => !!i && Number.isInteger(i.weekday) && i.weekday >= 0 && i.weekday <= 6 && HHMM_RE.test(i.opens) && HHMM_RE.test(i.closes) && i.opens !== i.closes)
    .map((i) => ({ weekday: i.weekday, opens: i.opens, closes: i.closes }))
    .filter((i) => {
      const k = `${i.weekday}|${i.opens}|${i.closes}`;
      return seen.has(k) ? false : (seen.add(k), true);
    })
    .sort((a, b) => a.weekday - b.weekday || a.opens.localeCompare(b.opens));
}

export function cleanExceptions(v: unknown): HoursException[] {
  if (!Array.isArray(v)) return [];
  const byDate = new Map<string, HoursException>();
  for (const e of v) {
    if (!e || !DATE_RE.test(e.date)) continue;
    if (e.closed) byDate.set(e.date, { date: e.date, closed: true });
    else if (HHMM_RE.test(e.opens) && HHMM_RE.test(e.closes) && e.opens !== e.closes) byDate.set(e.date, { date: e.date, opens: e.opens, closes: e.closes });
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Intervalos que COMEÇAM no dia (no fuso da loja), já como instantes. A exceção da data troca os do dia da semana. */
function intervalsOn(day: string, hours: OpeningInterval[], exceptions: HoursException[], tz: string): [Date, Date][] {
  const ex = exceptions.find((e) => e.date === day);
  const list = ex ? (ex.closed ? [] : [{ opens: ex.opens!, closes: ex.closes! }]) : hours.filter((h) => h.weekday === weekday(day));
  return list.map((i) => {
    const o = toMinutes(i.opens);
    let c = toMinutes(i.closes);
    if (c <= o) c += 24 * 60;
    return [localAt(day, o, tz), localAt(day, c, tz)];
  });
}

/** A loja está aberta agora? Sem horário automático, vale o botão (isOpen). */
export function openState(r: HoursRules, now = new Date()): OpenState {
  if (!r.hoursEnabled) return { open: r.isOpen, auto: false, closesAt: null, opensAt: null, closedEarly: false };
  const hours = cleanIntervals(r.openingHours);
  const exceptions = cleanExceptions(r.hoursExceptions);
  const tz = storeTimezone(r);
  const today = localDay(now, tz);
  const t = now.getTime();
  // Ontem também: intervalo que passa da meia-noite (ex.: sexta 18:00 às 02:00 ainda vale no sábado de madrugada).
  const current = [...intervalsOn(addDays(today, -1), hours, exceptions, tz), ...intervalsOn(today, hours, exceptions, tz)]
    .filter(([o, c]) => o.getTime() <= t && t < c.getTime())
    .sort((a, b) => b[1].getTime() - a[1].getTime())[0];
  const closedEarly = !!current && !!r.closedUntil && r.closedUntil.getTime() > t;
  if (current && !closedEarly) return { open: true, auto: true, closesAt: current[1].toISOString(), opensAt: null, closedEarly: false };
  const after = closedEarly ? Math.max(t, r.closedUntil!.getTime()) : t;
  let opensAt: string | null = null;
  for (let i = 0; i <= 8 && !opensAt; i++) {
    const next = intervalsOn(addDays(today, i), hours, exceptions, tz)
      .filter(([o]) => o.getTime() >= after)
      .sort((a, b) => a[0].getTime() - b[0].getTime())[0];
    if (next) opensAt = next[0].toISOString();
  }
  return { open: false, auto: true, closesAt: null, opensAt, closedEarly };
}

/** "Fechar agora" com o horário ligado: fica fechada até o fim do intervalo atual. */
export function closeNowUntil(r: HoursRules, now = new Date()): Date | null {
  const s = openState({ ...r, closedUntil: null }, now);
  return s.open && s.closesAt ? new Date(s.closesAt) : null;
}
