/**
 * Comissões e metas do vendedor (portal de vendas da GestorPec). Regras puras, usadas pela API e pela tela.
 * Dinheiro em centavos; percentuais em pontos-base (1000 = 10%).
 * Não tem relação com a comissão da plataforma sobre as vendas dos restaurantes (split do Asaas).
 */
import { tzOffsetMinutes } from './timezone';

export const COMMERCIAL_TIMEZONE = 'America/Cuiaba';

// ---------- Percentuais ----------

/**
 * "10", "10,5" ou "10.25" → pontos-base (1000, 1050, 1025). Vazio = null (herdar).
 * Aceita 0% (regra explícita). Recusa fora de 0 a 100 ou com mais de duas casas.
 */
export function parsePercentBps(text: string | null | undefined): { ok: true; bps: number | null } | { ok: false; error: string } {
  const t = (text ?? '').trim().replace('%', '').trim();
  if (!t) return { ok: true, bps: null };
  if (!/^\d{1,3}([.,]\d{1,2})?$/.test(t)) return { ok: false, error: 'Use um percentual de 0 a 100 com até duas casas (ex.: 10 ou 7,5).' };
  const bps = Math.round(Number(t.replace(',', '.')) * 100);
  if (bps > 10_000) return { ok: false, error: 'O percentual vai de 0 a 100.' };
  return { ok: true, bps };
}

export const isValidBps = (bps: unknown): bps is number => Number.isInteger(bps) && (bps as number) >= 0 && (bps as number) <= 10_000;

/** 1050 → "10,5%"; vazio → "—". */
export function rateLabel(bps: number | null | undefined): string {
  if (bps === null || bps === undefined) return '—';
  return `${(bps / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;
}

export type CommissionRateSource = 'SELLER_PLAN' | 'COMMERCIAL_PLAN' | 'COMMERCIAL_DEFAULT' | 'ADMIN_REVIEW' | 'NONE';

export const RATE_SOURCE_LABELS: Record<CommissionRateSource, string> = {
  SELLER_PLAN: 'Personalizado do vendedor',
  COMMERCIAL_PLAN: 'Padrão comercial do plano',
  COMMERCIAL_DEFAULT: 'Padrão comercial geral',
  ADMIN_REVIEW: 'Definida na revisão do admin',
  NONE: 'Sem regra · revisar',
};

/**
 * Taxa do vendedor: personalizado do vendedor para o plano → padrão comercial do plano → padrão comercial geral.
 * null = herdar; 0 é regra explícita. Sem nenhuma regra = NONE (o contrato fica para revisão do admin).
 */
export function resolveCommissionRate(r: { sellerPlanBps?: number | null; planBps?: number | null; defaultBps?: number | null }): {
  bps: number | null;
  source: CommissionRateSource;
} {
  if (r.sellerPlanBps !== null && r.sellerPlanBps !== undefined) return { bps: r.sellerPlanBps, source: 'SELLER_PLAN' };
  if (r.planBps !== null && r.planBps !== undefined) return { bps: r.planBps, source: 'COMMERCIAL_PLAN' };
  if (r.defaultBps !== null && r.defaultBps !== undefined) return { bps: r.defaultBps, source: 'COMMERCIAL_DEFAULT' };
  return { bps: null, source: 'NONE' };
}

// ---------- Base e apuração ----------

/**
 * Base elegível do contrato: mensal = 1ª mensalidade após desconto; anual à vista = total anual após desconto.
 * Implantação fica fora. chargeTotalCents = o que a cobrança do fechamento cobra (implantação + base).
 */
export function commissionBase(p: {
  billingMode: 'MONTHLY' | 'ANNUAL';
  monthlyCents: number;
  discountMonthlyCents: number;
  annualTotalCents: number;
  setupCents: number;
  discountSetupCents: number;
}): { baseCents: number; setupNetCents: number; chargeTotalCents: number } {
  const baseCents = Math.max(0, p.billingMode === 'ANNUAL' ? p.annualTotalCents : p.monthlyCents - p.discountMonthlyCents);
  const setupNetCents = Math.max(0, p.setupCents - p.discountSetupCents);
  return { baseCents, setupNetCents, chargeTotalCents: baseCents + setupNetCents };
}

/**
 * Parte elegível de um valor recebido (ou devolvido) da cobrança: rateio proporcional entre implantação e base,
 * nunca passa da base. Cobrança sem implantação = tudo elegível até a base.
 */
export function eligibleShare(amountCents: number, baseCents: number, chargeTotalCents: number): number {
  if (amountCents <= 0 || baseCents <= 0) return 0;
  if (chargeTotalCents <= 0) return 0;
  return Math.min(baseCents, Math.round((Math.min(amountCents, chargeTotalCents) * baseCents) / chargeTotalCents));
}

/** Comissão acumulada devida: arredonda o total (não cada parcela), para os pagamentos parciais fecharem certinho. */
export function cumulativeCommission(rateBps: number | null, netEligibleCents: number): number {
  if (rateBps === null || netEligibleCents <= 0) return 0;
  return Math.round((netEligibleCents * rateBps) / 10_000);
}

/**
 * Próximo lançamento: diferença entre o acumulado devido e o já lançado. 0 = nada a lançar (webhook repetido).
 * Positivo = recebimento; negativo = estorno/devolução.
 */
export function commissionDelta(r: { rateBps: number | null; receivedEligibleCents: number; reversedEligibleCents: number; postedCents: number; baseCents: number }): number {
  const net = Math.min(r.baseCents, Math.max(0, r.receivedEligibleCents - r.reversedEligibleCents));
  return cumulativeCommission(r.rateBps, net) - r.postedCents;
}

export type CommissionEntryStatus = 'PENDING_RELEASE' | 'AVAILABLE' | 'PAID';

export const ENTRY_STATUS_LABELS: Record<CommissionEntryStatus, string> = {
  PENDING_RELEASE: 'A liberar',
  AVAILABLE: 'Disponível',
  PAID: 'Paga',
};

/** Situação do contrato no extrato do vendedor. */
export function commissionRowStatus(c: {
  rateSource: CommissionRateSource;
  receivedEligibleCents: number;
  reversedEligibleCents: number;
  entries: { amountCents: number; status: CommissionEntryStatus }[];
}): { code: 'REVIEW' | 'FORECAST' | 'PENDING_RELEASE' | 'AVAILABLE' | 'PAID' | 'REVERSED'; label: string } {
  if (c.rateSource === 'NONE') return { code: 'REVIEW', label: 'Sem regra · em revisão' };
  if (c.reversedEligibleCents > 0 && c.reversedEligibleCents >= c.receivedEligibleCents) return { code: 'REVERSED', label: 'Estornada' };
  if (c.receivedEligibleCents <= 0 || !c.entries.length) return { code: 'FORECAST', label: 'Prevista' };
  const pending = c.entries.filter((e) => e.status === 'PENDING_RELEASE');
  if (pending.length) return { code: 'PENDING_RELEASE', label: pending.reduce((s, e) => s + e.amountCents, 0) < 0 ? 'Estorno a aprovar' : 'A liberar' };
  if (c.entries.some((e) => e.status === 'AVAILABLE')) return { code: 'AVAILABLE', label: 'Disponível' };
  return { code: 'PAID', label: 'Paga' };
}

// ---------- Competência (mês no fuso comercial) ----------

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
export const isMonth = (m: unknown): m is string => typeof m === 'string' && MONTH_RE.test(m);

/** Competência (AAAA-MM) do instante no fuso comercial. */
export function monthOf(d: Date, tz: string = COMMERCIAL_TIMEZONE): string {
  return new Date(d.getTime() + tzOffsetMinutes(tz) * 60_000).toISOString().slice(0, 7);
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 7);
}

/** Início (inclusive) e fim (exclusive) da competência no fuso comercial. */
export function monthRange(month: string, tz: string = COMMERCIAL_TIMEZONE): { from: Date; to: Date } {
  const off = tzOffsetMinutes(tz) * 60_000;
  const [y, m] = month.split('-').map(Number);
  return { from: new Date(Date.UTC(y, m - 1, 1) - off), to: new Date(Date.UTC(y, m, 1) - off) };
}

/** "dezembro de 2026". */
export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * Dias úteis (segunda a sexta) da competência e quantos já passaram até hoje (inclui hoje), no fuso comercial.
 * Mês encerrado = todos; mês futuro = 0.
 */
export function businessDays(month: string, now: Date, tz: string = COMMERCIAL_TIMEZONE): { total: number; elapsed: number } {
  const [y, m] = month.split('-').map(Number);
  const today = new Date(now.getTime() + tzOffsetMinutes(tz) * 60_000).toISOString().slice(0, 10);
  let total = 0;
  let elapsed = 0;
  for (let d = new Date(Date.UTC(y, m - 1, 1)); d.getUTCMonth() === m - 1; d = new Date(d.getTime() + 86_400_000)) {
    const wd = d.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    total++;
    if (d.toISOString().slice(0, 10) <= today) elapsed++;
  }
  return { total, elapsed };
}

/** Realizado x meta: % atingido, quanto falta e o esperado para o ritmo dos dias úteis. Sem meta = só o realizado. */
export function goalProgress(done: number, goal: number | null | undefined, days: { total: number; elapsed: number }) {
  if (goal === null || goal === undefined) return { done, goal: null, pct: null, missing: null, expected: null, onPace: null };
  const expected = days.total ? Math.round((goal * days.elapsed) / days.total) : goal;
  return {
    done,
    goal,
    pct: goal > 0 ? Math.round((done / goal) * 1000) / 10 : null,
    missing: Math.max(0, goal - done),
    expected,
    onPace: done >= expected,
  };
}

// ---------- Visitas qualificadas ----------

/** Visitas que não qualificam: agendada (não aconteceu), local fechado e responsável ausente. */
export const NON_QUALIFYING_VISITS = ['SCHEDULED', 'PLACE_CLOSED', 'OWNER_ABSENT'] as const;

/**
 * Visitas qualificadas da competência: realizadas, com lead ligado e desfecho válido; no máximo uma por lead por dia.
 * Retorno = lead que já teve visita qualificada antes (inclusive em meses anteriores). Conta junto e aparece separado.
 * `history` = todas as visitas do vendedor até o fim do mês (para achar os retornos).
 */
export function qualifiedVisits(
  history: { leadId: string | null; visitedAt: Date; result: string }[],
  range: { from: Date; to: Date },
  tz: string = COMMERCIAL_TIMEZONE,
): { qualified: number; returns: number; uniqueLeads: number; total: number } {
  const valid = history
    .filter((v) => v.leadId && !(NON_QUALIFYING_VISITS as readonly string[]).includes(v.result) && v.visitedAt < range.to)
    .sort((a, b) => a.visitedAt.getTime() - b.visitedAt.getTime());
  const seenDay = new Set<string>();
  const seenLead = new Set<string>();
  const monthLeads = new Set<string>();
  let qualified = 0;
  let returns = 0;
  for (const v of valid) {
    const key = `${v.leadId}:${new Date(v.visitedAt.getTime() + tzOffsetMinutes(tz) * 60_000).toISOString().slice(0, 10)}`;
    if (seenDay.has(key)) continue;
    seenDay.add(key);
    const isReturn = seenLead.has(v.leadId!);
    seenLead.add(v.leadId!);
    if (v.visitedAt < range.from) continue;
    qualified++;
    if (isReturn) returns++;
    monthLeads.add(v.leadId!);
  }
  const total = history.filter((v) => v.visitedAt >= range.from && v.visitedAt < range.to).length;
  return { qualified, returns, uniqueLeads: monthLeads.size, total };
}

/** Taxa com denominador zero = indisponível (null). Em pontos-base. */
export const rateBps = (num: number, den: number): number | null => (den > 0 ? Math.round((num / den) * 10_000) : null);

// ---------- Sugestão de metas ----------

/** Rampa padrão do vendedor novo: 50%, 75% e 100% da meta plena nos três primeiros meses. */
export const DEFAULT_RAMP = [50, 75, 100];

/** Percentual da rampa para o n-ésimo mês do vendedor (0 = primeiro mês). Depois da rampa, 100%. */
export function rampPct(monthIndex: number, ramp: number[] = DEFAULT_RAMP): number {
  if (monthIndex < 0) return ramp[0] ?? 100;
  return monthIndex < ramp.length ? ramp[monthIndex] : 100;
}

/** Meses entre duas competências (AAAA-MM). */
export function monthsBetween(from: string, to: string): number {
  const [y1, m1] = from.split('-').map(Number);
  const [y2, m2] = to.split('-').map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
}

/** Abaixo disto o histórico não sustenta a sugestão: o gestor informa as premissas. */
export const MIN_SAMPLE = 5;

/**
 * Sugestão de meta: contratos (meta plena × rampa), visitas = arredondar para cima (contratos ÷ conversão)
 * e faturamento = contratos × ticket médio. Ex.: 8 contratos, 20% e R$ 600,00 → 40 visitas e R$ 4.800,00.
 */
export function suggestGoal(p: { fullContracts: number; conversionBps: number | null; avgTicketCents: number | null; rampPct?: number }): {
  contracts: number;
  qualifiedVisits: number | null;
  revenueCents: number | null;
} {
  const contracts = Math.max(0, Math.ceil((p.fullContracts * (p.rampPct ?? 100)) / 100));
  const qualifiedVisits = p.conversionBps && p.conversionBps > 0 ? Math.ceil((contracts * 10_000) / p.conversionBps) : null;
  const revenueCents = p.avgTicketCents !== null && p.avgTicketCents !== undefined ? contracts * p.avgTicketCents : null;
  return { contracts, qualifiedVisits, revenueCents };
}
