'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { BR_TIMEZONES, formatBRL, monthOf, parsePercentBps, rateLabel } from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { Badge, ErrorBox, Spinner, Toggle } from '@/components/ui';
import { MonthPicker, dateBR } from '@/components/seller-performance';
import { api } from '@/lib/api';

interface SellerRow {
  id: string;
  name: string;
  email: string;
  active: boolean;
  goal: { qualifiedVisits: number | null; contracts: number | null; revenueCents: number | null } | null;
  contracts: number;
  contractedCents: number;
  pendingReleaseCents: number;
  availableCents: number;
  needsReview: number;
}
interface Config {
  defaultBps: number | null;
  ruleApproved: boolean;
  timezone: string;
  plans: { id: string; name: string; active: boolean; bps: number | null }[];
}
interface RetroRow {
  proposalId: string;
  restaurantName: string;
  seller: string;
  planName: string | null;
  billingMode: string;
  signedAt: string;
  baseCents: number;
  rateBps: number | null;
  paidCents: number;
  commissionCents: number;
}

const pctText = (bps: number | null) => (bps === null ? '' : String(bps / 100).replace('.', ','));

/** Vendedores: lista com metas e saldo, cadastro, comissão comercial padrão e retroativo. */
export default function VendedoresPage() {
  const [month, setMonth] = useState(monthOf(new Date()));
  const [sellers, setSellers] = useState<SellerRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    api<SellerRow[]>(`/admin/sales/sellers?month=${month}`).then(setSellers).catch((e) => setError(e.message));
  }, [month]);
  useEffect(load, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const s = await api<{ id: string }>('/admin/staff', { method: 'POST', body: { ...form, staffRole: 'SELLER' } });
      window.location.href = `/admin/vendedores/${s.id}`;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold">Vendedores</h1>
        <MonthPicker month={month} onChange={setMonth} />
      </div>
      <ErrorBox message={error} />

      <form onSubmit={create} className="card grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="sm:col-span-2 lg:col-span-4 font-semibold">Novo vendedor</div>
        <input className="input" placeholder="Nome" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input className="input" type="email" placeholder="E-mail de acesso" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
        <input className="input" type="password" placeholder="Senha (mín. 8)" required minLength={8} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
        <button className="btn-primary" disabled={saving}>{saving ? 'Salvando...' : 'Cadastrar e configurar'}</button>
      </form>

      {!sellers ? (
        <Spinner />
      ) : sellers.length === 0 ? (
        <div className="card text-sm text-zinc-500">Nenhum vendedor cadastrado.</div>
      ) : (
        <div className="card overflow-x-auto p-0">
          <CardTable className="w-full min-w-[760px] text-sm">
            <thead className="text-left text-xs text-zinc-500">
              <tr><th className="px-4 py-2">Vendedor</th><th>Meta de contratos</th><th>Contratos no mês</th><th className="text-right">Contratado</th><th className="text-right">A liberar</th><th className="text-right">Disponível</th><th /></tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {sellers.map((s) => (
                <tr key={s.id}>
                  <td className="px-4 py-2">
                    <div className="font-medium">{s.name} {!s.active && <Badge tone="red">Inativo</Badge>}</div>
                    <div className="text-xs text-zinc-500">{s.email}</div>
                  </td>
                  <td>{s.goal?.contracts ?? <span className="text-xs text-zinc-500">Sem meta cadastrada</span>}</td>
                  <td>{s.contracts}</td>
                  <td className="text-right">{formatBRL(s.contractedCents)}</td>
                  <td className="text-right">{formatBRL(s.pendingReleaseCents)}{s.needsReview > 0 && <div><Badge tone="red">{s.needsReview} sem regra</Badge></div>}</td>
                  <td className="text-right">{formatBRL(s.availableCents)}</td>
                  <td className="px-4 text-right"><Link className="btn-ghost" href={`/admin/vendedores/${s.id}?mes=${month}`}>Editar</Link></td>
                </tr>
              ))}
            </tbody>
          </CardTable>
        </div>
      )}

      <CommercialDefault />
      <Retroactive />
    </div>
  );
}

/** Comissão comercial padrão: taxa geral, por plano, aprovação da regra e fuso comercial. */
function CommercialDefault() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [general, setGeneral] = useState('');
  const [plans, setPlans] = useState<Record<string, string>>({});
  const [approved, setApproved] = useState(false);
  const [tz, setTz] = useState('America/Cuiaba');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fill = (c: Config) => {
    setCfg(c);
    setGeneral(pctText(c.defaultBps));
    setPlans(Object.fromEntries(c.plans.map((p) => [p.id, pctText(p.bps)])));
    setApproved(c.ruleApproved);
    setTz(c.timezone);
  };
  useEffect(() => {
    api<Config>('/admin/sales/commission-config').then(fill).catch((e) => setError(e.message));
  }, []);

  async function save() {
    if (saving || !cfg) return;
    setError(null);
    setMsg(null);
    const g = parsePercentBps(general);
    if (!g.ok) return setError(`Taxa geral: ${g.error}`);
    const rows = [];
    for (const p of cfg.plans) {
      const r = parsePercentBps(plans[p.id]);
      if (!r.ok) return setError(`${p.name}: ${r.error}`);
      rows.push({ planId: p.id, bps: r.bps });
    }
    setSaving(true);
    try {
      fill(await api<Config>('/admin/sales/commission-config', { method: 'PUT', body: { defaultBps: g.bps, ruleApproved: approved, timezone: tz, plans: rows } }));
      setMsg('Salvo. Vale para os próximos fechamentos.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  if (!cfg) return error ? <ErrorBox message={error} /> : <Spinner />;
  return (
    <section className="card space-y-4">
      <div>
        <h2 className="font-semibold">Comissão comercial padrão</h2>
        <p className="text-xs text-zinc-500">
          Ordem: percentual personalizado do vendedor → padrão do plano → taxa geral. Vazio = herda; 0 = sem comissão (regra explícita).
          Base: 1ª mensalidade após desconto (mensal) ou total anual após desconto (anual à vista), sem implantação.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="label">Taxa geral (%)
          <input className="input" inputMode="decimal" placeholder="Sem regra" value={general} onChange={(e) => setGeneral(e.target.value)} />
        </label>
        <label className="label">Fuso comercial
          <select className="input" value={tz} onChange={(e) => setTz(e.target.value)}>
            {BR_TIMEZONES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        </label>
        <div className="flex items-center gap-3 pt-5">
          <Toggle checked={approved} onChange={setApproved} />
          <span className="text-sm">Regra aprovada pelo comercial<span className="block text-xs text-zinc-500">Desligado: apura, mas não libera nem paga.</span></span>
        </div>
      </div>
      {cfg.defaultBps === null && <div className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">Sem taxa geral: contrato de plano sem taxa própria fica em revisão antes de liberar.</div>}
      <div className="overflow-x-auto">
        <CardTable className="w-full text-sm">
          <thead className="text-left text-xs text-zinc-500"><tr><th className="py-2">Plano</th><th>Situação</th><th>Taxa do plano (%)</th><th>Efetiva</th></tr></thead>
          <tbody className="divide-y divide-zinc-100">
            {cfg.plans.map((p) => {
              const own = parsePercentBps(plans[p.id]);
              const g = parsePercentBps(general);
              const eff = own.ok && own.bps !== null ? own.bps : g.ok ? g.bps : null;
              return (
                <tr key={p.id}>
                  <td className="py-2 font-medium">{p.name}</td>
                  <td>{p.active ? <Badge tone="green">Ativo</Badge> : <Badge>Inativo</Badge>}</td>
                  <td className="max-md:order-last max-md:basis-full!"><input className="input md:max-w-32" inputMode="decimal" placeholder="Herda o geral" value={plans[p.id] ?? ''} onChange={(e) => setPlans({ ...plans, [p.id]: e.target.value })} /></td>
                  <td>{eff === null ? <Badge tone="red">Sem regra</Badge> : rateLabel(eff)}</td>
                </tr>
              );
            })}
          </tbody>
        </CardTable>
      </div>
      <ErrorBox message={error} />
      {msg && <div className="text-sm text-emerald-700">{msg}</div>}
      <button className="btn-primary" onClick={save} disabled={saving}>{saving ? 'Salvando...' : 'Salvar comissão padrão'}</button>
    </section>
  );
}

/** Contratos assinados antes da ativação: prévia e inclusão administrativa (auditada). */
function Retroactive() {
  const today = new Date().toISOString().slice(0, 10);
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [rows, setRows] = useState<RetroRow[] | null>(null);
  const [pick, setPick] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(apply: boolean) {
    if (busy) return;
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const r = await api<{ preview: RetroRow[]; applied?: number }>('/admin/sales/commissions/retroactive', { method: 'POST', body: { from, to, ...(apply ? { proposalIds: pick } : {}) } });
      if (apply) {
        setMsg(`${r.applied} contrato(s) incluído(s).`);
        setRows(null);
        setPick([]);
      } else setRows(r.preview);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card space-y-3">
      <div>
        <h2 className="font-semibold">Retroativo</h2>
        <p className="text-xs text-zinc-500">Contratos assinados antes da ativação não entram sozinhos. Veja a prévia e inclua só os aprovados.</p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div className="dates">
          <label className="label">De<input type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="label">Até<input type="date" className="input" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        <button className="btn-ghost" onClick={() => run(false)} disabled={busy}>Ver prévia</button>
      </div>
      {rows && (rows.length === 0 ? (
        <div className="text-sm text-zinc-500">Nenhum contrato sem comissão no período.</div>
      ) : (
        <>
          <ul className="divide-y divide-zinc-100 text-sm">
            {rows.map((r) => (
              <li key={r.proposalId} className="flex items-center gap-3 py-2">
                <input type="checkbox" checked={pick.includes(r.proposalId)} onChange={(e) => setPick(e.target.checked ? [...pick, r.proposalId] : pick.filter((x) => x !== r.proposalId))} />
                <div className="flex-1">
                  <div className="font-medium">{r.restaurantName} · {r.seller}</div>
                  <div className="text-xs text-zinc-500">{r.planName ?? 'Avulsos'} · {r.billingMode === 'ANNUAL' ? 'anual' : 'mensal'} · {dateBR(r.signedAt)} · base {formatBRL(r.baseCents)} · {rateLabel(r.rateBps)}</div>
                </div>
                <div className="text-right">{formatBRL(r.commissionCents)}<div className="text-xs text-zinc-500">recebido {formatBRL(r.paidCents)}</div></div>
              </li>
            ))}
          </ul>
          <button className="btn-primary" onClick={() => run(true)} disabled={busy || !pick.length}>Incluir {pick.length} selecionado(s)</button>
        </>
      ))}
      <ErrorBox message={error} />
      {msg && <div className="text-sm text-emerald-700">{msg}</div>}
    </section>
  );
}
