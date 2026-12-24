'use client';

import { formatBRL, monthLabel, rateLabel, RATE_SOURCE_LABELS, shiftMonth, type CommissionRateSource } from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { Badge } from '@/components/ui';

/** Resposta de GET /sales/performance (vendedor) e /admin/sales/sellers/:id/performance (admin). */
export interface Progress {
  done: number;
  goal: number | null;
  pct: number | null;
  missing: number | null;
  expected: number | null;
  onPace: boolean | null;
}
export interface StatementEntry {
  id: string;
  kind: 'ACCRUAL' | 'REVERSAL';
  status: 'PENDING_RELEASE' | 'AVAILABLE' | 'PAID';
  amountCents: number;
  occurredAt: string;
  note: string | null;
  paidOn: string | null;
  reference: string | null;
}
export interface StatementRow {
  id: string;
  restaurantName: string;
  planName: string | null;
  closedAt: string;
  billingMode: 'MONTHLY' | 'ANNUAL';
  baseCents: number;
  rateBps: number | null;
  rateSource: CommissionRateSource;
  retroactive: boolean;
  forecastCents: number | null;
  confirmedCents: number;
  receivedEligibleCents: number;
  reversedEligibleCents: number;
  status: { code: 'REVIEW' | 'FORECAST' | 'PENDING_RELEASE' | 'AVAILABLE' | 'PAID' | 'REVERSED'; label: string };
  paidOn: string | null;
  entries: StatementEntry[];
}
export interface Performance {
  seller: { id: string; name: string };
  month: string;
  timezone: string;
  ruleApproved: boolean;
  businessDays: { total: number; elapsed: number };
  goals: { defined: boolean; version: number | null; qualifiedVisits: Progress; contracts: Progress; revenueCents: Progress };
  visits: { qualified: number; returns: number; uniqueLeads: number; total: number };
  funnel: { qualifiedVisits: number; proposalsSent: number; contracts: number };
  contracts: { total: number; paid: number; cancelled: number; monthly: number; annual: number };
  revenue: { contractedCents: number; contractedMonthlyCents: number; contractedAnnualCents: number; receivedCents: number; avgTicketCents: number | null; newMrrCents: number };
  conversion: { won: number; lost: number; observations: number; rateBps: number | null; cohort: string };
  commission: {
    forecastCents: number;
    pendingReleaseCents: number;
    availableCents: number;
    paidCents: number;
    reversedCents: number;
    confirmedCents: number;
    openBalance: { pendingReleaseCents: number; availableCents: number };
    needsReview: number;
  };
  statement: StatementRow[];
}

const STATUS_TONE: Record<StatementRow['status']['code'], 'zinc' | 'green' | 'amber' | 'red'> = {
  REVIEW: 'red', FORECAST: 'zinc', PENDING_RELEASE: 'amber', AVAILABLE: 'green', PAID: 'green', REVERSED: 'red',
};
/** Data no fuso comercial (Cuiabá). */
export const dateBR = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Cuiaba' }) : '—');
const dayBR = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : '—');
const pctLabel = (bps: number | null) => (bps === null ? 'Indisponível' : rateLabel(bps));

export function MonthPicker({ month, onChange }: { month: string; onChange: (m: string) => void }) {
  return (
    <div className="flex items-center gap-1">
      <button className="btn-ghost px-2" onClick={() => onChange(shiftMonth(month, -1))} aria-label="Mês anterior">‹</button>
      <span className="min-w-40 text-center text-sm font-semibold">{monthLabel(month)}</span>
      <button className="btn-ghost px-2" onClick={() => onChange(shiftMonth(month, 1))} aria-label="Próximo mês">›</button>
    </div>
  );
}

function GoalCard({ title, p, money, hint }: { title: string; p: Progress; money?: boolean; hint?: string }) {
  const fmt = (n: number | null) => (n === null ? '—' : money ? formatBRL(n) : n.toLocaleString('pt-BR'));
  const width = p.goal ? Math.min(100, Math.round((p.done / Math.max(1, p.goal)) * 100)) : 0;
  const pace = p.goal ? Math.min(100, Math.round(((p.expected ?? 0) / Math.max(1, p.goal)) * 100)) : 0;
  return (
    <div className="card space-y-2">
      <div className="text-sm font-medium text-zinc-500">{title}</div>
      <div className="flex items-baseline gap-2">
        <span className="text-2xl font-bold">{fmt(p.done)}</span>
        {p.goal !== null && <span className="text-sm text-zinc-500">de {fmt(p.goal)}</span>}
      </div>
      {p.goal === null ? (
        <div className="text-xs text-zinc-500">Sem meta cadastrada</div>
      ) : (
        <>
          <div className="relative h-2 rounded-full bg-zinc-100" aria-hidden>
            <div className={`h-2 rounded-full ${p.onPace ? 'bg-emerald-500' : 'bg-amber-500'}`} style={{ width: `${width}%` }} />
            <div className="absolute -top-1 h-4 w-0.5 bg-zinc-400" style={{ left: `${pace}%` }} title="Ritmo esperado hoje" />
          </div>
          <div className="flex flex-wrap justify-between gap-x-3 text-xs text-zinc-600">
            <span>{p.pct === null ? '—' : `${p.pct.toLocaleString('pt-BR')}% atingido`}</span>
            <span>{p.missing ? `Faltam ${fmt(p.missing)}` : 'Meta batida'}</span>
          </div>
          <div className={`text-xs ${p.onPace ? 'text-emerald-700' : 'text-amber-700'}`}>
            Ritmo esperado hoje: {fmt(p.expected)} {p.onPace ? '· no ritmo' : '· abaixo do ritmo'}
          </div>
        </>
      )}
      {hint && <div className="text-xs text-zinc-500">{hint}</div>}
    </div>
  );
}

function Money({ label, value, tone, sub }: { label: string; value: number; tone?: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-3">
      <div className="text-xs font-medium text-zinc-500">{label}</div>
      <div className={`text-lg font-bold ${tone ?? ''}`}>{formatBRL(value)}</div>
      {sub && <div className="text-xs text-zinc-500">{sub}</div>}
    </div>
  );
}

/**
 * Painel de desempenho do vendedor na competência: metas, funil, faturamento e comissão com extrato por contrato.
 * O admin passa `rowActions` para revisar taxa e registrar estorno em cada contrato.
 */
export function SellerPerformanceView({ data, rowActions }: { data: Performance; rowActions?: (row: StatementRow) => React.ReactNode }) {
  const c = data.commission;
  const funnelMax = Math.max(1, data.funnel.qualifiedVisits, data.funnel.proposalsSent, data.funnel.contracts);
  return (
    <div className="space-y-5">
      <div className="text-xs text-zinc-500">
        {data.businessDays.elapsed} de {data.businessDays.total} dias úteis · fuso comercial {data.timezone === 'America/Cuiaba' ? 'Cuiabá' : data.timezone}
        {data.goals.version ? ` · metas versão ${data.goals.version}` : ''}
      </div>

      <section className="grid gap-3 md:grid-cols-3">
        <GoalCard title="Visitas qualificadas" p={data.goals.qualifiedVisits} hint={`${data.visits.returns} retorno(s) · ${data.visits.uniqueLeads} lead(s) único(s) · ${data.visits.total} visita(s) registrada(s)`} />
        <GoalCard title="Contratos fechados" p={data.goals.contracts} hint={`${data.contracts.paid} pago(s) · ${data.contracts.cancelled} cancelado(s)`} />
        <GoalCard title="Faturamento contratado" p={data.goals.revenueCents} money hint={`Mensal ${formatBRL(data.revenue.contractedMonthlyCents)} · Anual ${formatBRL(data.revenue.contractedAnnualCents)}`} />
      </section>

      <section className="grid gap-3 lg:grid-cols-2">
        <div className="card space-y-3">
          <h3 className="font-semibold">Funil do mês</h3>
          {[
            { label: 'Visitas qualificadas', n: data.funnel.qualifiedVisits },
            { label: 'Propostas enviadas', n: data.funnel.proposalsSent },
            { label: 'Contratos fechados', n: data.funnel.contracts },
          ].map((s) => (
            <div key={s.label}>
              <div className="flex justify-between text-sm"><span>{s.label}</span><span className="font-semibold">{s.n}</span></div>
              <div className="mt-1 h-2 rounded-full bg-zinc-100"><div className="h-2 rounded-full bg-zinc-800" style={{ width: `${Math.round((s.n / funnelMax) * 100)}%` }} /></div>
            </div>
          ))}
          <div className="text-xs text-zinc-600">
            Conversão das oportunidades encerradas: <b>{pctLabel(data.conversion.rateBps)}</b> ({data.conversion.won} ganha(s) de {data.conversion.observations} encerrada(s) · {data.conversion.cohort.toLowerCase()})
          </div>
        </div>
        <div className="card grid grid-cols-2 gap-3">
          <Money label="Faturamento recebido" value={data.revenue.receivedCents} sub="Valor elegível confirmado, menos devoluções" />
          <Money label="Faturamento contratado" value={data.revenue.contractedCents} sub={`${data.contracts.monthly} mensal · ${data.contracts.annual} anual`} />
          <Money label="Ticket médio contratado" value={data.revenue.avgTicketCents ?? 0} sub={data.revenue.avgTicketCents === null ? 'Sem contratos no mês' : undefined} />
          <Money label="Nova mensalidade recorrente" value={data.revenue.newMrrCents} sub="Anual conta 1/12" />
        </div>
      </section>

      <section className="card space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-semibold">Comissão · <span>{monthLabel(data.month)}</span></h3>
          <span className="text-xs text-zinc-500">
            Em aberto (todas as competências): a liberar {formatBRL(c.openBalance.pendingReleaseCents)} · disponível {formatBRL(c.openBalance.availableCents)}
          </span>
        </div>
        {!data.ruleApproved && <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">A regra de comissão está em validação pelo comercial. Os valores aparecem, mas a liberação ainda está travada.</div>}
        {c.needsReview > 0 && <div className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{c.needsReview} contrato(s) sem regra de comissão, em revisão pelo admin.</div>}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          <Money label="Prevista" value={c.forecastCents} sub="Fechamentos do mês" />
          <Money label="A liberar" value={c.pendingReleaseCents} sub="Pagamento confirmado" tone="text-amber-700" />
          <Money label="Disponível" value={c.availableCents} sub="Aprovada para repasse" tone="text-emerald-700" />
          <Money label="Paga" value={c.paidCents} />
          <Money label="Estornos" value={c.reversedCents} tone={c.reversedCents ? 'text-red-700' : ''} />
        </div>
        <div className="text-xs text-zinc-500">Confirmado na competência (recebimentos menos estornos): <b>{formatBRL(c.confirmedCents)}</b></div>

        {data.statement.length === 0 ? (
          <div className="rounded-lg border border-dashed border-zinc-300 p-6 text-center text-sm text-zinc-500">Nenhum contrato com comissão nesta competência.</div>
        ) : (
          <div className="overflow-x-auto">
            <CardTable className="w-full min-w-[820px] text-sm">
              <thead className="text-left text-xs text-zinc-500 [&_th]:px-2">
                <tr>
                  <th className="py-2">Cliente</th><th>Plano</th><th>Fechamento</th><th>Periodicidade</th><th className="text-right">Base</th>
                  <th className="text-right">%</th><th className="text-right">Comissão</th><th>Situação</th><th>Repasse</th>{rowActions && <th />}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 [&_td]:px-2">
                {data.statement.map((r) => (
                  <tr key={r.id} className="align-top">
                    <td className="py-2 font-medium">{r.restaurantName}{r.retroactive && <div className="text-xs text-zinc-500">Retroativo</div>}</td>
                    <td>{r.planName ?? 'Módulos avulsos'}</td>
                    <td>{dateBR(r.closedAt)}</td>
                    <td>{r.billingMode === 'ANNUAL' ? 'Anual à vista' : 'Mensal'}</td>
                    <td className="text-right">{formatBRL(r.baseCents)}</td>
                    <td className="text-right" title={RATE_SOURCE_LABELS[r.rateSource]}>{rateLabel(r.rateBps)}</td>
                    <td className="text-right">
                      <div className="font-semibold">{formatBRL(r.confirmedCents)}</div>
                      {r.forecastCents !== null && r.confirmedCents !== r.forecastCents && <div className="text-xs text-zinc-500">prevista {formatBRL(r.forecastCents)}</div>}
                    </td>
                    <td><Badge tone={STATUS_TONE[r.status.code]}>{r.status.label}</Badge></td>
                    <td>{dayBR(r.paidOn)}</td>
                    {rowActions && <td className="text-right">{rowActions(r)}</td>}
                  </tr>
                ))}
              </tbody>
            </CardTable>
          </div>
        )}
      </section>
    </div>
  );
}
