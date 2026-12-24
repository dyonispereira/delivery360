'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  formatBRL, monthLabel, monthOf, monthRange, parseBRL, parsePercentBps, rateLabel, RATE_SOURCE_LABELS, shiftMonth, type CommissionRateSource,
} from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { Badge, ErrorBox, Spinner, Toggle } from '@/components/ui';
import { MonthPicker, SellerPerformanceView, dateBR, type Performance, type StatementRow } from '@/components/seller-performance';
import { api } from '@/lib/api';

interface Rates {
  defaultBps: number | null;
  ruleApproved: boolean;
  noPlan: { effectiveBps: number | null; source: CommissionRateSource };
  plans: { id: string; name: string; active: boolean; planDefaultBps: number | null; planDefaultSource: CommissionRateSource; customBps: number | null; effectiveBps: number | null; source: CommissionRateSource }[];
}
interface GoalValues { qualifiedVisits: number | null; contracts: number | null; revenueCents: number | null; version?: number; updatedAt?: string }
interface Goals {
  seller: { id: string; name: string };
  month: string;
  goal: GoalValues | null;
  previous: (GoalValues & { month: string }) | null;
  history: { at: string; by: string | null; before: GoalValues | null; after: GoalValues }[];
}
interface Suggestion {
  observed: { days: number; contracts: number; contractsPerMonth: number; visitedLeads: number; qualifiedVisits: number; conversionBps: number | null; avgTicketCents: number | null; sufficient: boolean };
  premises: { fullContracts: number; conversionBps: number | null; avgTicketCents: number | null; ramp: number[]; monthIndex: number; rampPct: number };
  suggestion: { contracts: number; qualifiedVisits: number | null; revenueCents: number | null };
  note: string | null;
}
interface SellerRow { id: string; name: string; email: string; active: boolean }

const pctText = (bps: number | null | undefined) => (bps === null || bps === undefined ? '' : String(bps / 100).replace('.', ','));
const centsText = (c: number | null | undefined) => (c === null || c === undefined ? '' : (c / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2 }));
const intOrNull = (t: string) => (t.trim() === '' ? null : Math.max(0, Math.floor(Number(t))));
const goalText = (g: GoalValues | null | undefined) => (g ? `${g.qualifiedVisits ?? '—'} visitas · ${g.contracts ?? '—'} contratos · ${g.revenueCents === null ? '—' : formatBRL(g.revenueCents)}` : '—');

/** Editar vendedor: dados, comissão por plano, metas mensais e conferência/aprovação/baixa das comissões. */
export default function VendedorPage() {
  const { id } = useParams<{ id: string }>();
  const [month, setMonth] = useState(() => (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('mes')) || monthOf(new Date()));
  const [seller, setSeller] = useState<SellerRow | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<SellerRow[]>('/admin/sales/sellers').then((l) => setSeller(l.find((s) => s.id === id) ?? null)).catch((e) => setError(e.message));
  }, [id]);

  const changeMonth = (m: string) => {
    setMonth(m);
    window.history.replaceState(null, '', `/admin/vendedores/${id}?mes=${m}`);
  };

  if (error) return <ErrorBox message={error} />;
  if (!seller) return <Spinner />;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/admin/vendedores" className="text-xs text-zinc-500 hover:underline">← Vendedores</Link>
          <h1 className="text-xl font-semibold">{seller.name}</h1>
        </div>
        <MonthPicker month={month} onChange={changeMonth} />
      </div>
      <SellerData seller={seller} onSaved={setSeller} />
      <PlanRates sellerId={id} />
      <GoalsSection sellerId={id} month={month} />
      <PerformanceSection sellerId={id} month={month} />
    </div>
  );
}

function SellerData({ seller, onSaved }: { seller: SellerRow; onSaved: (s: SellerRow) => void }) {
  const [name, setName] = useState(seller.name);
  const [active, setActive] = useState(seller.active);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      onSaved(await api<SellerRow>(`/admin/sales/sellers/${seller.id}`, { method: 'PUT', body: { name, active } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <section className="card grid gap-3 sm:grid-cols-4">
      <label className="label sm:col-span-2">Nome<input className="input" value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="label">E-mail<input className="input bg-zinc-50" value={seller.email} readOnly /></label>
      <div className="flex items-center gap-3 pt-5"><Toggle checked={active} onChange={setActive} /><span className="text-sm">{active ? 'Ativo' : 'Inativo'}</span></div>
      <div className="sm:col-span-4 flex items-center gap-3">
        <button className="btn-primary" onClick={save} disabled={saving}>{saving ? 'Salvando...' : 'Salvar dados'}</button>
        <ErrorBox message={error} />
      </div>
    </section>
  );
}

function PlanRates({ sellerId }: { sellerId: string }) {
  const [rates, setRates] = useState<Rates | null>(null);
  const [mode, setMode] = useState<Record<string, 'default' | 'custom'>>({});
  const [value, setValue] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fill = (r: Rates) => {
    setRates(r);
    setMode(Object.fromEntries(r.plans.map((p) => [p.id, p.customBps === null ? 'default' : 'custom'])));
    setValue(Object.fromEntries(r.plans.map((p) => [p.id, pctText(p.customBps)])));
  };
  useEffect(() => {
    api<Rates>(`/admin/sales/sellers/${sellerId}/rates`).then(fill).catch((e) => setError(e.message));
  }, [sellerId]);

  async function save() {
    if (saving || !rates) return;
    setError(null);
    setMsg(null);
    const out = [];
    for (const p of rates.plans) {
      if (mode[p.id] === 'default') { out.push({ planId: p.id, bps: null }); continue; }
      const r = parsePercentBps(value[p.id]);
      if (!r.ok || r.bps === null) return setError(`${p.name}: ${r.ok ? 'informe o percentual ou escolha Usar padrão.' : r.error}`);
      out.push({ planId: p.id, bps: r.bps });
    }
    setSaving(true);
    try {
      fill(await api<Rates>(`/admin/sales/sellers/${sellerId}/rates`, { method: 'PUT', body: { rates: out } }));
      setMsg('Salvo. Vale para os próximos fechamentos; contratos já fechados mantêm a taxa.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  if (!rates) return error ? <ErrorBox message={error} /> : <Spinner />;
  return (
    <section className="card space-y-3">
      <div>
        <h2 className="font-semibold">Comissões por plano</h2>
        <p className="text-xs text-zinc-500">Planos novos aparecem aqui sozinhos e usam o padrão até você personalizar. Planos inativos continuam na lista por causa do histórico.</p>
      </div>
      <div className="overflow-x-auto">
        <CardTable className="w-full min-w-[640px] text-sm">
          <thead className="text-left text-xs text-zinc-500"><tr><th className="py-2">Plano</th><th>Situação</th><th>Taxa padrão</th><th>Modo</th><th>Taxa efetiva</th></tr></thead>
          <tbody className="divide-y divide-zinc-100">
            {rates.plans.map((p) => {
              const custom = mode[p.id] === 'custom';
              const typed = parsePercentBps(value[p.id]);
              const eff = custom ? (typed.ok ? typed.bps : null) : p.planDefaultBps;
              return (
                <tr key={p.id}>
                  <td className="py-2 font-medium">{p.name}</td>
                  <td>{p.active ? <Badge tone="green">Ativo</Badge> : <Badge>Inativo</Badge>}</td>
                  <td>{rateLabel(p.planDefaultBps)}<div className="text-xs text-zinc-500">{RATE_SOURCE_LABELS[p.planDefaultSource]}</div></td>
                  <td>
                    <div className="flex items-center gap-2">
                      <select className="input max-w-36" value={mode[p.id]} onChange={(e) => setMode({ ...mode, [p.id]: e.target.value as 'default' | 'custom' })}>
                        <option value="default">Usar padrão</option>
                        <option value="custom">Personalizar</option>
                      </select>
                      {custom && <input className="input max-w-24" inputMode="decimal" placeholder="%" value={value[p.id] ?? ''} onChange={(e) => setValue({ ...value, [p.id]: e.target.value })} />}
                    </div>
                  </td>
                  <td>{eff === null || eff === undefined ? <Badge tone="red">Sem regra</Badge> : <b>{rateLabel(eff)}</b>}</td>
                </tr>
              );
            })}
            <tr>
              <td className="py-2 text-zinc-600">Só módulos avulsos</td><td /><td colSpan={2} className="text-xs text-zinc-500">Usa a taxa geral</td>
              <td>{rates.noPlan.effectiveBps === null ? <Badge tone="red">Sem regra</Badge> : rateLabel(rates.noPlan.effectiveBps)}</td>
            </tr>
          </tbody>
        </CardTable>
      </div>
      <ErrorBox message={error} />
      {msg && <div className="text-sm text-emerald-700">{msg}</div>}
      <button className="btn-primary" onClick={save} disabled={saving}>{saving ? 'Salvando...' : 'Salvar comissões'}</button>
    </section>
  );
}

function GoalsSection({ sellerId, month }: { sellerId: string; month: string }) {
  const [data, setData] = useState<Goals | null>(null);
  const [f, setF] = useState({ visits: '', contracts: '', revenue: '' });
  const [sug, setSug] = useState<Suggestion | null>(null);
  const [prem, setPrem] = useState({ full: '', conv: '', ticket: '', ramp: '50, 75, 100' });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fillForm = (g: GoalValues | null) => setF({ visits: g?.qualifiedVisits?.toString() ?? '', contracts: g?.contracts?.toString() ?? '', revenue: centsText(g?.revenueCents) });
  const load = useCallback(() => {
    setSug(null);
    setMsg(null);
    api<Goals>(`/admin/sales/sellers/${sellerId}/goals/${month}`).then((g) => { setData(g); fillForm(g.goal); }).catch((e) => setError(e.message));
  }, [sellerId, month]);
  useEffect(load, [load]);

  async function suggest() {
    setError(null);
    const body: Record<string, unknown> = {};
    if (prem.full.trim()) body.fullContracts = intOrNull(prem.full);
    if (prem.conv.trim()) {
      const c = parsePercentBps(prem.conv);
      if (!c.ok || !c.bps) return setError('Conversão: informe um percentual maior que 0.');
      body.conversionBps = c.bps;
    }
    if (prem.ticket.trim()) body.avgTicketCents = parseBRL(prem.ticket);
    const ramp = prem.ramp.split(/[;,\s]+/).filter(Boolean).map(Number);
    if (ramp.some((n) => !Number.isInteger(n) || n < 0 || n > 100)) return setError('Rampa: use números de 0 a 100 separados por vírgula.');
    body.ramp = ramp;
    try {
      const s = await api<Suggestion>(`/admin/sales/sellers/${sellerId}/goals/${month}/suggest`, { method: 'POST', body });
      setSug(s);
      setPrem((p) => ({
        ...p,
        full: p.full || String(s.premises.fullContracts),
        conv: p.conv || pctText(s.premises.conversionBps),
        ticket: p.ticket || centsText(s.premises.avgTicketCents),
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro.');
    }
  }

  async function save() {
    if (saving) return;
    setError(null);
    setMsg(null);
    const revenueCents = f.revenue.trim() ? parseBRL(f.revenue) : null;
    if (f.revenue.trim() && revenueCents === null) return setError('Faturamento: valor inválido.');
    setSaving(true);
    try {
      const g = await api<Goals>(`/admin/sales/sellers/${sellerId}/goals/${month}`, { method: 'PUT', body: { qualifiedVisits: intOrNull(f.visits), contracts: intOrNull(f.contracts), revenueCents } });
      setData(g);
      fillForm(g.goal);
      setMsg('Meta salva.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  if (!data) return error ? <ErrorBox message={error} /> : <Spinner />;
  const r = monthRange(month);
  return (
    <section className="card space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">Metas mensais · <span>{monthLabel(month)}</span></h2>
        <span className="text-xs text-zinc-500">Vigência: {dateBR(r.from.toISOString())} a {dateBR(new Date(r.to.getTime() - 1).toISOString())} (fuso comercial){data.goal?.version ? ` · versão ${data.goal.version}` : ''}</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="label">Visitas qualificadas<input className="input" inputMode="numeric" value={f.visits} onChange={(e) => setF({ ...f, visits: e.target.value.replace(/\D/g, '') })} /></label>
        <label className="label">Contratos fechados<input className="input" inputMode="numeric" value={f.contracts} onChange={(e) => setF({ ...f, contracts: e.target.value.replace(/\D/g, '') })} /></label>
        <label className="label">Faturamento contratado (R$)<input className="input" inputMode="decimal" value={f.revenue} onChange={(e) => setF({ ...f, revenue: e.target.value })} /></label>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className="btn-ghost" disabled={!data.previous} onClick={() => data.previous && fillForm(data.previous)} title={data.previous ? goalText(data.previous) : 'Sem meta no mês anterior'}>
          Copiar de {monthLabel(shiftMonth(month, -1))}
        </button>
        <button className="btn-primary" onClick={save} disabled={saving}>{saving ? 'Salvando...' : 'Salvar meta'}</button>
      </div>

      <details className="rounded-xl border border-zinc-200 p-3" open={!!sug}>
        <summary className="cursor-pointer text-sm font-medium">Sugerir meta pelo histórico</summary>
        <div className="mt-3 grid gap-3 sm:grid-cols-4">
          <label className="label">Meta plena de contratos<input className="input" inputMode="numeric" placeholder="pelo histórico" value={prem.full} onChange={(e) => setPrem({ ...prem, full: e.target.value.replace(/\D/g, '') })} /></label>
          <label className="label">Conversão visita → contrato (%)<input className="input" inputMode="decimal" placeholder="pelo histórico" value={prem.conv} onChange={(e) => setPrem({ ...prem, conv: e.target.value })} /></label>
          <label className="label">Ticket médio (R$)<input className="input" inputMode="decimal" placeholder="pelo histórico" value={prem.ticket} onChange={(e) => setPrem({ ...prem, ticket: e.target.value })} /></label>
          <label className="label">Rampa do vendedor novo (%)<input className="input" value={prem.ramp} onChange={(e) => setPrem({ ...prem, ramp: e.target.value })} /></label>
        </div>
        <button className="btn-ghost mt-3" onClick={suggest}>Calcular sugestão</button>
        {sug && (
          <div className="mt-3 space-y-2 text-sm">
            <div className="text-xs text-zinc-600">
              Últimos {sug.observed.days} dias: {sug.observed.contracts} contrato(s) ({sug.observed.contractsPerMonth}/mês), {sug.observed.visitedLeads} lead(s) com visita qualificada
              ({sug.observed.qualifiedVisits} visitas), conversão {sug.observed.conversionBps === null ? 'indisponível' : rateLabel(sug.observed.conversionBps)},
              ticket {sug.observed.avgTicketCents === null ? 'indisponível' : formatBRL(sug.observed.avgTicketCents)}. Mês {sug.premises.monthIndex + 1} do vendedor: rampa de {sug.premises.rampPct}%.
            </div>
            {sug.note && <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">{sug.note}</div>}
            <div className="rounded-lg bg-zinc-50 p-3">
              Sugestão: <b>{sug.suggestion.contracts}</b> contratos · <b>{sug.suggestion.qualifiedVisits ?? '—'}</b> visitas qualificadas · <b>{sug.suggestion.revenueCents === null ? '—' : formatBRL(sug.suggestion.revenueCents)}</b>
            </div>
            <button className="btn-ghost" onClick={() => fillForm({ qualifiedVisits: sug.suggestion.qualifiedVisits, contracts: sug.suggestion.contracts, revenueCents: sug.suggestion.revenueCents })}>
              Usar sugestão (confira e salve)
            </button>
          </div>
        )}
      </details>

      {data.history.length > 0 && (
        <div>
          <div className="mb-1 text-xs font-medium text-zinc-500">Alterações</div>
          <ul className="space-y-1 text-xs text-zinc-600">
            {data.history.map((h, i) => (
              <li key={i}>{new Date(h.at).toLocaleString('pt-BR', { timeZone: 'America/Cuiaba' })} · {h.by ?? 'sistema'}: {h.before ? `${goalText(h.before)} → ` : 'criou '}{goalText(h.after)}</li>
            ))}
          </ul>
        </div>
      )}
      <ErrorBox message={error} />
      {msg && <div className="text-sm text-emerald-700">{msg}</div>}
    </section>
  );
}

function PerformanceSection({ sellerId, month }: { sellerId: string; month: string }) {
  const [data, setData] = useState<Performance | null>(null);
  const [pick, setPick] = useState<string[]>([]);
  const [payout, setPayout] = useState({ paidOn: new Date().toISOString().slice(0, 10), reference: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<Performance>(`/admin/sales/sellers/${sellerId}/performance?month=${month}`).then((d) => { setData(d); setPick([]); }).catch((e) => setError(e.message));
  }, [sellerId, month]);
  useEffect(load, [load]);

  async function act(fn: () => Promise<unknown>, ok: string) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      await fn();
      setMsg(ok);
      load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro.');
    } finally {
      setBusy(false);
    }
  }

  const rowActions = (r: StatementRow) => (
    <RowActions row={r} busy={busy} onError={setError}
      onRate={(bps) => act(() => api(`/admin/sales/commissions/${r.id}/rate`, { method: 'POST', body: { bps } }), 'Taxa definida.')}
      onReversal={(refundedCents, reason, requestKey) => act(() => api(`/admin/sales/commissions/${r.id}/reversal`, { method: 'POST', body: { refundedCents, reason, requestKey } }), 'Estorno registrado.')} />
  );

  if (!data) return error ? <ErrorBox message={error} /> : <Spinner />;
  const pending = data.statement.flatMap((r) => r.entries.filter((e) => e.status === 'PENDING_RELEASE').map((e) => ({ ...e, row: r })));
  const available = data.commission.openBalance.availableCents;
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold">Desempenho e comissões</h2>
      <SellerPerformanceView data={data} rowActions={rowActions} />

      <div className="card space-y-3">
        <h3 className="font-semibold">Aprovar lançamentos a liberar</h3>
        {!data.ruleApproved && <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">Aprove a regra em Vendedores → Comissão comercial padrão para liberar e pagar.</div>}
        {pending.length === 0 ? (
          <div className="text-sm text-zinc-500">Nada a liberar nesta competência.</div>
        ) : (
          <>
            <ul className="divide-y divide-zinc-100 text-sm">
              {pending.map((e) => (
                <li key={e.id} className="flex items-center gap-3 py-2">
                  <input type="checkbox" checked={pick.includes(e.id)} disabled={e.row.status.code === 'REVIEW'} onChange={(ev) => setPick(ev.target.checked ? [...pick, e.id] : pick.filter((x) => x !== e.id))} />
                  <div className="flex-1">
                    <div className="font-medium">{e.row.restaurantName}</div>
                    <div className="text-xs text-zinc-500">{e.note} · {dateBR(e.occurredAt)}</div>
                  </div>
                  <div className={e.amountCents < 0 ? 'text-red-700' : ''}>{formatBRL(e.amountCents)}</div>
                </li>
              ))}
            </ul>
            <div className="flex gap-2">
              <button className="btn-ghost" onClick={() => setPick(pending.filter((e) => e.row.status.code !== 'REVIEW').map((e) => e.id))}>Marcar todos</button>
              <button className="btn-primary" disabled={busy || !pick.length || !data.ruleApproved} onClick={() => act(() => api('/admin/sales/commission-entries/approve', { method: 'POST', body: { entryIds: pick } }), 'Lançamentos aprovados.')}>
                Aprovar {pick.length} selecionado(s)
              </button>
            </div>
          </>
        )}
      </div>

      <div className="card space-y-3">
        <h3 className="font-semibold">Baixa (repasse ao vendedor)</h3>
        <div className="text-sm">Saldo disponível (todas as competências): <b>{formatBRL(available)}</b></div>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="label">Data do repasse<input type="date" className="input" value={payout.paidOn} onChange={(e) => setPayout({ ...payout, paidOn: e.target.value })} /></label>
          <label className="label sm:col-span-2">Referência (comprovante, Pix, transferência)<input className="input" value={payout.reference} onChange={(e) => setPayout({ ...payout, reference: e.target.value })} /></label>
        </div>
        <button className="btn-primary" disabled={busy || available <= 0 || !payout.reference.trim() || !data.ruleApproved}
          onClick={() => act(() => api(`/admin/sales/sellers/${sellerId}/payouts`, { method: 'POST', body: payout }), 'Repasse registrado.')}>
          Registrar repasse de {formatBRL(Math.max(0, available))}
        </button>
      </div>
      <ErrorBox message={error} />
      {msg && <div className="text-sm text-emerald-700">{msg}</div>}
    </section>
  );
}

/** Ações do admin em cada contrato do extrato: definir taxa (sem regra) e registrar estorno, em formulário no próprio lugar. */
function RowActions({ row, busy, onError, onRate, onReversal }: {
  row: StatementRow; busy: boolean; onError: (m: string) => void;
  onRate: (bps: number) => void; onReversal: (cents: number, reason: string, requestKey: string) => void;
}) {
  const [open, setOpen] = useState<'rate' | 'reversal' | null>(null);
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const [key] = useState(() => `${row.id}:${Date.now()}`);
  if (open === 'rate') {
    return (
      <div className="flex items-center justify-end gap-1">
        <input className="input w-20" inputMode="decimal" placeholder="%" value={a} onChange={(e) => setA(e.target.value)} />
        <button className="btn-primary px-2 text-xs" disabled={busy} onClick={() => {
          const p = parsePercentBps(a);
          if (!p.ok || p.bps === null) return onError(p.ok ? 'Informe o percentual.' : p.error);
          onRate(p.bps);
          setOpen(null);
        }}>OK</button>
        <button className="text-xs text-zinc-500" onClick={() => setOpen(null)}>Cancelar</button>
      </div>
    );
  }
  if (open === 'reversal') {
    return (
      <div className="flex flex-col items-end gap-1">
        <input className="input w-32" inputMode="decimal" placeholder="Valor devolvido R$" value={a} onChange={(e) => setA(e.target.value)} />
        <input className="input w-48" placeholder="Motivo" value={b} onChange={(e) => setB(e.target.value)} />
        <div className="flex gap-2">
          <button className="btn-primary px-2 text-xs" disabled={busy} onClick={() => {
            const cents = parseBRL(a);
            if (!cents || b.trim().length < 3) return onError('Informe o valor devolvido e o motivo do estorno.');
            onReversal(cents, b.trim(), key);
            setOpen(null);
          }}>Registrar</button>
          <button className="text-xs text-zinc-500" onClick={() => setOpen(null)}>Cancelar</button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-end gap-1">
      {row.status.code === 'REVIEW' && <button className="text-xs text-sky-700 hover:underline" onClick={() => setOpen('rate')}>Definir taxa</button>}
      {row.receivedEligibleCents > row.reversedEligibleCents && <button className="text-xs text-red-700 hover:underline" onClick={() => setOpen('reversal')}>Registrar estorno</button>}
    </div>
  );
}
