'use client';

import { useCallback, useEffect, useState } from 'react';
import { commissionLabel, formatBRL, MODULE_CODES, MODULES, planSavingsCents, type ModuleCode, type PlanSummary } from '@delivery360/shared';
import { Badge, ErrorBox, Spinner, Toggle } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session-context';

interface Form {
  name: string;
  description: string;
  monthly: string;
  setup: string;
  /** Plano grátis: pedidos por mês sem mensalidade (vazio = sem limite) e o preço depois disso. */
  freeOrders: string;
  overLimit: string;
  /** Vazio = comissão padrão da rede. */
  pct: string;
  fixed: string;
  sortOrder: string;
  highlight: boolean;
  active: boolean;
  modules: ModuleCode[];
}

const blank: Form = { name: '', description: '', monthly: '', setup: '', freeOrders: '', overLimit: '', pct: '', fixed: '', sortOrder: '0', highlight: false, active: true, modules: ['cardapio'] };

/** "289,90" → 28990; vazio → null. */
const toHundredths = (v: string) => (v.trim() === '' ? null : Math.round(Number(v.replace(/\./g, '').replace(',', '.')) * 100));
const show = (n: number | null) => (n == null ? '' : (n / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 }));

const toForm = (p: PlanSummary): Form => ({
  name: p.name,
  description: p.description ?? '',
  monthly: show(p.monthlyCents),
  setup: show(p.setupCents),
  freeOrders: p.freeOrdersPerMonth ? String(p.freeOrdersPerMonth) : '',
  overLimit: p.freeOrdersPerMonth ? show(p.overLimitCents) : '',
  pct: show(p.commissionBps),
  fixed: show(p.commissionFixedCents),
  sortOrder: String(p.sortOrder),
  highlight: p.highlight,
  active: p.active,
  modules: p.modules,
});

function rateText(p: PlanSummary, network: string) {
  if (p.commissionBps == null && p.commissionFixedCents == null) return `${network} (padrão da rede)`;
  return commissionLabel({ bps: p.commissionBps ?? 0, fixedCents: p.commissionFixedCents ?? 0 });
}

function PlanForm({ initial, onSave, onCancel }: { initial: Form; onSave: (body: object) => Promise<void>; onCancel: () => void }) {
  const [f, setF] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const monthlyCents = toHundredths(f.monthly) ?? 0;
    const setupCents = toHundredths(f.setup) ?? 0;
    const freeOrdersPerMonth = f.freeOrders.trim() ? Number(f.freeOrders) : null;
    const overLimitCents = toHundredths(f.overLimit) ?? 0;
    const commissionBps = toHundredths(f.pct);
    const commissionFixedCents = toHundredths(f.fixed);
    if ([monthlyCents, setupCents, commissionBps ?? 0, commissionFixedCents ?? 0, overLimitCents, freeOrdersPerMonth ?? 0].some((n) => !Number.isFinite(n) || n < 0)) {
      setError('Confira os valores: use números como 289,00 ou 2,89.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave({
        name: f.name,
        description: f.description || null,
        monthlyCents,
        setupCents,
        freeOrdersPerMonth,
        overLimitCents,
        // Percentual ou fixo preenchido = taxa própria do plano (o outro vira 0). Os dois vazios = padrão da rede.
        commissionBps: commissionBps == null && commissionFixedCents == null ? null : (commissionBps ?? 0),
        commissionFixedCents: commissionBps == null && commissionFixedCents == null ? null : (commissionFixedCents ?? 0),
        sortOrder: Number(f.sortOrder) || 0,
        highlight: f.highlight,
        active: f.active,
        modules: f.modules,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível salvar.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="grid gap-4 md:grid-cols-2" onSubmit={submit}>
      <div>
        <label className="label">Nome do plano</label>
        <input className="input" value={f.name} onChange={set('name')} required />
      </div>
      <div>
        <label className="label">Mensalidade (R$)</label>
        <input className="input" inputMode="decimal" placeholder="0,00" value={f.monthly} onChange={set('monthly')} />
      </div>
      <div>
        <label className="label">Implantação (R$, cobrada no fechamento)</label>
        <input className="input" inputMode="decimal" placeholder="0,00" value={f.setup} onChange={set('setup')} />
      </div>
      <div>
        <label className="label">Pedidos grátis por mês</label>
        <input className="input" inputMode="numeric" placeholder="vazio = sem limite" value={f.freeOrders} onChange={(e) => setF({ ...f, freeOrders: e.target.value.replace(/\D/g, '') })} />
      </div>
      <div>
        <label className="label">Preço por mês depois do limite (R$)</label>
        <input className="input" inputMode="decimal" placeholder="só para plano com pedidos grátis" value={f.overLimit} onChange={set('overLimit')} disabled={!f.freeOrders} />
      </div>
      {f.freeOrders && (
        <p className="text-xs text-zinc-500 md:col-span-2">
          Contam os pedidos do cardápio digital (entrega e retirada). No limite, a cobrança sai sozinha (só Pix ou cartão), com destaque para 12 meses à vista
          com o desconto anual padrão do portal de vendas, e o cardápio digital não recebe pedido novo até o pagamento.
        </p>
      )}
      <div>
        <label className="label">Frase curta</label>
        <input className="input" value={f.description} onChange={set('description')} placeholder="Para quem quer enxergar o lucro." />
      </div>
      <div>
        <label className="label">Comissão por venda (%)</label>
        <input className="input" inputMode="decimal" placeholder="vazio = padrão da rede" value={f.pct} onChange={set('pct')} />
      </div>
      <div>
        <label className="label">Comissão fixa por venda (R$)</label>
        <input className="input" inputMode="decimal" placeholder="vazio = padrão da rede" value={f.fixed} onChange={set('fixed')} />
      </div>
      <div className="md:col-span-2">
        <p className="label">Módulos incluídos</p>
        <div className="flex flex-wrap gap-2">
          {MODULE_CODES.map((code) => {
            const on = f.modules.includes(code);
            return (
              <button
                type="button"
                key={code}
                className={`rounded-xl border px-3 py-2 text-sm ${on ? 'border-orange-400 bg-orange-50 font-semibold text-orange-700' : 'border-zinc-200 text-zinc-500'}`}
                onClick={() => setF({ ...f, modules: on ? f.modules.filter((m) => m !== code) : [...f.modules, code] })}
              >
                {MODULES[code].name}
              </button>
            );
          })}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3 md:col-span-2">
        <label className="flex items-center gap-2 text-sm">
          <Toggle checked={f.highlight} onChange={(v) => setF({ ...f, highlight: v })} /> Destaque
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Toggle checked={f.active} onChange={(v) => setF({ ...f, active: v })} /> À venda
        </label>
        <label className="flex items-center gap-2 text-sm">
          Ordem <input className="input w-20" inputMode="numeric" value={f.sortOrder} onChange={set('sortOrder')} />
        </label>
      </div>
      <div className="md:col-span-2">
        <ErrorBox message={error} />
      </div>
      <div className="flex gap-2 md:col-span-2">
        <button className="btn-primary" disabled={saving}>
          {saving ? 'Salvando...' : 'Salvar plano'}
        </button>
        <button type="button" className="btn-ghost" onClick={onCancel} disabled={saving}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

export default function PlanosPage() {
  const { user } = useSession();
  const [plans, setPlans] = useState<PlanSummary[] | null>(null);
  const [network, setNetwork] = useState('');
  const [modules, setModules] = useState<ModuleRow[]>([]);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<PlanSummary[]>('/admin/plans')
      .then(setPlans)
      .catch((e) => setError(e instanceof Error ? e.message : 'Erro ao carregar.'));
    api<ModuleRow[]>('/admin/modules')
      .then(setModules)
      .catch(() => setModules([]));
    api<{ default: { label: string } }>('/admin/commission')
      .then((s) => setNetwork(s.default.label))
      .catch(() => setNetwork(''));
  }, []);
  useEffect(load, [load]);

  if (user?.staffRole !== 'SUPER_ADMIN') return <p className="text-sm text-zinc-500">Só o super admin mexe nos planos.</p>;
  if (!plans) return error ? <ErrorBox message={error} /> : <Spinner />;

  const savings = (p: PlanSummary) => planSavingsCents(p, modules);
  const save = (id?: string) => async (body: object) => {
    await api(id ? `/admin/plans/${id}` : '/admin/plans', { method: id ? 'PUT' : 'POST', body });
    setEditing(null);
    load();
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Planos</h1>
          <p className="max-w-2xl text-sm text-zinc-500">
            Mensalidade, comissão por venda e módulos de cada plano. A mensalidade entra na fatura mensal da Restora360 (Asaas da GestorPec),
            junto com a comissão das vendas online em que o split não saiu, depois do teste grátis. Mudar os módulos aqui não mexe em quem já está no plano: para aplicar,
            troque o plano na ficha do restaurante.
          </p>
        </div>
        {editing !== 'new' && (
          <button className="btn-primary" onClick={() => setEditing('new')}>
            Novo plano
          </button>
        )}
      </div>

      {editing === 'new' && (
        <section className="card">
          <h2 className="mb-4 font-semibold">Novo plano</h2>
          <PlanForm initial={blank} onSave={save()} onCancel={() => setEditing(null)} />
        </section>
      )}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {plans.map((p) =>
          editing === p.id ? (
            <section key={p.id} className="card md:col-span-2 xl:col-span-3">
              <h2 className="mb-4 font-semibold">Editar {p.name}</h2>
              <PlanForm initial={toForm(p)} onSave={save(p.id)} onCancel={() => setEditing(null)} />
            </section>
          ) : (
            <section key={p.id} className={`card flex flex-col gap-3 ${p.highlight ? 'ring-2 ring-orange-400' : ''}`}>
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-lg font-bold">{p.name}</h2>
                  {p.description && <p className="text-sm text-zinc-500">{p.description}</p>}
                </div>
                <div className="flex flex-col items-end gap-1">
                  {p.highlight && <Badge tone="amber">destaque</Badge>}
                  {!p.active && <Badge tone="red">fora de venda</Badge>}
                </div>
              </div>
              <p className="text-2xl font-bold">
                {p.monthlyCents ? formatBRL(p.monthlyCents) : p.freeOrdersPerMonth ? 'Grátis' : 'Sem mensalidade'}
                {p.monthlyCents > 0 && <span className="text-sm font-normal text-zinc-500">/mês</span>}
              </p>
              <dl className="space-y-1 text-sm">
                <div className="flex justify-between gap-2">
                  <dt className="text-zinc-500">Comissão por venda</dt>
                  <dd className="text-right">{rateText(p, network)}</dd>
                </div>
                {p.freeOrdersPerMonth && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-zinc-500">Grátis até</dt>
                    <dd className="text-right">{p.freeOrdersPerMonth} pedidos/mês, depois {formatBRL(p.overLimitCents)}</dd>
                  </div>
                )}
                {p.setupCents > 0 && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-zinc-500">Implantação</dt>
                    <dd>{formatBRL(p.setupCents)}</dd>
                  </div>
                )}
                {savings(p) > 0 && (
                  <div className="flex justify-between gap-2">
                    <dt className="text-zinc-500">Economia x avulsos</dt>
                    <dd className="text-emerald-700">{formatBRL(savings(p))}/mês</dd>
                  </div>
                )}
                <div className="flex justify-between gap-2">
                  <dt className="text-zinc-500">Restaurantes</dt>
                  <dd>{p.tenants}</dd>
                </div>
              </dl>
              <div className="flex flex-wrap gap-1">
                {p.modules.map((m) => (
                  <Badge key={m}>{MODULES[m].name}</Badge>
                ))}
              </div>
              <button className="btn-ghost mt-auto self-start" onClick={() => setEditing(p.id)}>
                Editar
              </button>
            </section>
          ),
        )}
      </div>

      <section className="card space-y-3">
        <div>
          <h2 className="font-semibold">Módulos avulsos</h2>
          <p className="text-sm text-zinc-500">
            Preço de cada módulo vendido separado. Na fatura mensal, o restaurante paga o plano + os módulos ligados que não estão no plano.
          </p>
        </div>
        <div className="divide-y divide-zinc-100">
          {modules.map((m) => (
            <ModulePrice key={m.code} module={m} onSaved={load} />
          ))}
        </div>
      </section>
    </div>
  );
}

interface ModuleRow {
  code: ModuleCode;
  name: string;
  description: string | null;
  monthlyCents: number;
  setupCents: number;
  service: boolean;
  active: boolean;
}

function ModulePrice({ module: m, onSaved }: { module: ModuleRow; onSaved: () => void }) {
  const [monthly, setMonthly] = useState(show(m.monthlyCents));
  const [setup, setSetup] = useState(show(m.setupCents));
  const [active, setActive] = useState(m.active);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = monthly !== show(m.monthlyCents) || setup !== show(m.setupCents) || active !== m.active;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;
    const monthlyCents = toHundredths(monthly) ?? 0;
    const setupCents = toHundredths(setup) ?? 0;
    if (!Number.isFinite(monthlyCents) || !Number.isFinite(setupCents) || monthlyCents < 0 || setupCents < 0) {
      setError('Confira os valores.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await api(`/admin/modules/${m.code}`, { method: 'PUT', body: { monthlyCents, setupCents, active } });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível salvar.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form className="flex flex-wrap items-end gap-3 py-3" onSubmit={submit}>
      <div className="min-w-48 flex-1">
        <div className="font-medium">
          {m.name} {m.service && <Badge>serviço da equipe</Badge>}
        </div>
        <div className="text-xs text-zinc-500">{m.description}</div>
      </div>
      <label className="label">
        Mensal (R$)
        <input className="input w-28" inputMode="decimal" value={monthly} onChange={(e) => setMonthly(e.target.value)} />
      </label>
      <label className="label">
        Implantação (R$)
        <input className="input w-28" inputMode="decimal" placeholder="0" value={setup} onChange={(e) => setSetup(e.target.value)} />
      </label>
      <label className="flex items-center gap-2 pb-2 text-sm">
        <Toggle checked={active} onChange={setActive} /> À venda
      </label>
      <button className="btn-ghost" disabled={saving || !dirty}>
        {saving ? 'Salvando...' : 'Salvar'}
      </button>
      {error && <p className="w-full text-xs text-red-700">{error}</p>}
    </form>
  );
}
