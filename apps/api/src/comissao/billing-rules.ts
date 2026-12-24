/**
 * Regras puras da fatura mensal da comissão (vendas que não passaram pelo Asaas).
 * Fuso: Brasília, UTC−3 fixo (igual a cardapio/schedule.ts e gestao/chart.ts).
 */
const BRT_OFFSET_MS = 3 * 60 * 60 * 1000;
/** Gateways de pagamento online (o "offline" é pagar na entrega/no caixa). Só essas vendas pagam comissão. */
export const ONLINE_PROVIDERS = ['asaas', 'mercadopago', 'fake'];
export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Dia de hoje em Brasília (AAAA-MM-DD). */
export const brazilDay = (now = new Date()) => new Date(now.getTime() - BRT_OFFSET_MS).toISOString().slice(0, 10);
export const brazilMonth = (now = new Date()) => brazilDay(now).slice(0, 7);

/** Mês anterior ao de hoje (o mês que se fecha). */
export function previousMonth(now = new Date()) {
  const [y, m] = brazilMonth(now).split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** Início e fim (exclusivo) do mês em Brasília, em UTC. */
export function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number);
  return { gte: new Date(Date.UTC(y, m - 1, 1) + BRT_OFFSET_MS), lt: new Date(Date.UTC(y, m, 1) + BRT_OFFSET_MS) };
}

/** Só fecha mês que já acabou. */
export const canClose = (month: string, now = new Date()) => MONTH_RE.test(month) && month < brazilMonth(now);

/** Vencimento: hoje + N dias (AAAA-MM-DD). */
export function dueDay(days: number, now = new Date()) {
  const d = new Date(`${brazilDay(now)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Math.max(1, days));
  return d.toISOString().slice(0, 10);
}

/** Dias de atraso de uma fatura em aberto (0 = em dia). */
export function daysLate(inv: { status: string; dueDate: Date | string }, now = new Date()) {
  if (inv.status !== 'OPEN') return 0;
  const due = typeof inv.dueDate === 'string' ? inv.dueDate.slice(0, 10) : inv.dueDate.toISOString().slice(0, 10);
  const diff = (Date.parse(`${brazilDay(now)}T00:00:00Z`) - Date.parse(`${due}T00:00:00Z`)) / 86_400_000;
  return Math.max(0, Math.round(diff));
}

/** Bloqueio por atraso: só se ligado no admin, e só depois de N dias de atraso. */
export function blockedByOverdue(
  invoices: { status: string; dueDate: Date | string }[],
  settings: { blockOnOverdue: boolean; blockAfterDays: number },
  now = new Date(),
) {
  if (!settings.blockOnOverdue) return false;
  return invoices.some((i) => daysLate(i, now) > settings.blockAfterDays);
}

/** "11/2026" */
export const monthLabel = (month: string) => `${month.slice(5, 7)}/${month.slice(0, 4)}`;

/** Dias do mês (AAAA-MM). */
export function daysInMonth(month: string) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Primeiro dia cobrado da mensalidade: dia do cadastro (Brasília) + dias de teste grátis (AAAA-MM-DD). */
export function billingStartDay(createdAt: Date, trialDays: number) {
  const d = new Date(`${brazilDay(createdAt)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Math.max(0, trialDays));
  return d.toISOString().slice(0, 10);
}

/**
 * Mensalidade do plano no mês fechado, em centavos.
 * Mês inteiro depois do teste grátis = valor cheio; começou no meio do mês = proporcional aos dias; ainda em teste = 0.
 */
export function planFeeCents(monthlyCents: number, month: string, startDay: string) {
  if (monthlyCents <= 0 || !MONTH_RE.test(month)) return 0;
  const total = daysInMonth(month);
  const first = `${month}-01`;
  const last = `${month}-${String(total).padStart(2, '0')}`;
  if (startDay > last) return 0;
  if (startDay <= first) return monthlyCents;
  const days = total - Number(startDay.slice(8, 10)) + 1;
  return Math.round((monthlyCents * days) / total);
}

/** Uma parte da mensalidade e o primeiro dia em que ela vale (AAAA-MM-DD). */
export interface FeePart {
  monthlyCents: number;
  fromDay: string;
}

/**
 * Mensalidade do restaurante no mês, em centavos: plano + módulos fora do plano − desconto do contrato.
 * - Cada módulo conta a partir do dia em que foi ligado (proporcional), nunca antes do início da cobrança.
 * - `prepaid` = pagou um período à vista (anual do portal de vendas). Até `untilDay` (exclusivo) o pacote pago não é
 *   cobrado; entram só os módulos fora dele (`covered` falso) e a diferença para um plano mais caro (`upgrade`).
 */
export function monthlyFeeCents(input: {
  month: string;
  startDay: string;
  planCents: number;
  extras: (FeePart & { covered?: boolean })[];
  discountCents?: number;
  prepaid?: { fromDay: string; untilDay: string; upgrade?: FeePart };
}) {
  const { month, startDay, planCents, extras, prepaid } = input;
  const later = (a: string, b: string) => (a > b ? a : b);
  const fullStart = prepaid ? later(startDay, prepaid.untilDay) : startDay;
  const full =
    planFeeCents(planCents, month, fullStart) +
    extras.reduce((sum, e) => sum + planFeeCents(e.monthlyCents, month, later(e.fromDay, fullStart)), 0) -
    planFeeCents(input.discountCents ?? 0, month, fullStart);
  let during = 0;
  if (prepaid) {
    const parts = extras.filter((e) => !e.covered).map((e): FeePart => ({ monthlyCents: e.monthlyCents, fromDay: later(e.fromDay, prepaid.fromDay) }));
    if (prepaid.upgrade) parts.push({ ...prepaid.upgrade, fromDay: later(prepaid.upgrade.fromDay, prepaid.fromDay) });
    for (const e of parts) {
      if (e.fromDay < prepaid.untilDay) during += planFeeCents(e.monthlyCents, month, e.fromDay) - planFeeCents(e.monthlyCents, month, prepaid.untilDay);
    }
  }
  return Math.max(0, during) + Math.max(0, full);
}

/** Meses já encerrados que ainda podem estar sem fatura (os `count` últimos), do mais novo para o mais antigo. */
export function closedMonths(count: number, now = new Date()) {
  const [y, m] = brazilMonth(now).split('-').map(Number);
  return Array.from({ length: count }, (_, i) => new Date(Date.UTC(y, m - 2 - i, 1)).toISOString().slice(0, 7));
}
