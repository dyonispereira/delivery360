'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { formatBRL } from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { PaymentIssues } from '../payment-issues';
import { PitchEditor } from './argumentos';
import { LeadRulesCard } from './carteira';

interface Overview {
  settings: { maxDiscountBps: number; sellerCommissionBps: number; asaasConfigured: boolean };
  sellers: { id: string; name: string; email: string; active: boolean; staffRole: string; funnel: Record<string, number>; closed: number; salesCents: number; commissionCents: number }[];
  closed: { id: string; paidAt: string; valueCents: number; restaurantName: string; tenantId: string | null; planName: string | null; monthlyNetCents: number; seller: string; billingMode?: 'MONTHLY' | 'ANNUAL' }[];
  open: { id: string; leadId: string; restaurantName: string; seller: string; status: string; contract: string | null; charge: string | null; closingCents: number; billingMode?: 'MONTHLY' | 'ANNUAL'; updatedAt: string }[];
  onboarding: { id: string; name: string; since: string; seller: string | null }[];
}
interface Settings {
  maxDiscountBps: number;
  sellerCommissionBps: number;
  proposalValidDays: number;
  annualDefaultBps: number;
  annualSellerMaxBps: number;
  annualAdminMaxBps: number;
  contractTemplate: string;
  customTemplate: boolean;
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const monthStart = () => `${today().slice(0, 8)}01`;
const pct = (bps: number) => (bps / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
const toBps = (v: string) => Math.round(Number(v.replace(',', '.') || 0) * 100);
const br = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
const STATUS: Record<string, string> = { SENT: 'Enviada', SIGNING: 'Aguardando assinatura', SIGNED: 'Assinada, falta pagar' };
const FUNNEL = [['NEW', 'Novos'], ['CONTACT', 'Em contato'], ['PROPOSAL', 'Proposta'], ['WON', 'Ganhos'], ['LOST', 'Perdidos']] as const;

/** Gestão das vendas da GestorPec: funil por vendedor, vendas fechadas, comissão, propostas abertas e fila de implantação. */
export default function AdminVendasPage() {
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [data, setData] = useState<Overview | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [form, setForm] = useState({ maxDiscount: '', sellerCommission: '', validDays: '7', annualDefault: '35', annualSeller: '40', annualAdmin: '45', template: '' });
  const [showTemplate, setShowTemplate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api<Overview>(`/admin/sales/overview?from=${from}&to=${to}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao carregar.');
    }
  }, [from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    void api<Settings>('/admin/sales/settings').then((s) => {
      setSettings(s);
      setForm({ maxDiscount: pct(s.maxDiscountBps), sellerCommission: pct(s.sellerCommissionBps), validDays: String(s.proposalValidDays),
        annualDefault: pct(s.annualDefaultBps), annualSeller: pct(s.annualSellerMaxBps), annualAdmin: pct(s.annualAdminMaxBps), template: s.contractTemplate });
    });
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    setMsg(null);
    try {
      const s = await api<Settings>('/admin/sales/settings', {
        method: 'PUT',
        body: { maxDiscountBps: toBps(form.maxDiscount), sellerCommissionBps: toBps(form.sellerCommission), proposalValidDays: Number(form.validDays),
          annualDefaultBps: toBps(form.annualDefault), annualSellerMaxBps: toBps(form.annualSeller), annualAdminMaxBps: toBps(form.annualAdmin), contractTemplate: form.template },
      });
      setSettings(s);
      setMsg('Regras salvas.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  async function act(fn: () => Promise<unknown>, ok: string) {
    if (saving) return;
    setSaving(true);
    setError(null);
    setMsg(null);
    try {
      await fn();
      setMsg(ok);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro.');
    } finally {
      setSaving(false);
    }
  }

  const release = (id: string, name: string) => {
    if (!window.confirm(`Liberar o acesso de ${name}? Confirme que a implantação terminou.`)) return;
    void act(() => api(`/admin/tenants/${id}`, { method: 'PATCH', body: { status: 'ACTIVE' } }), `${name} liberado.`);
  };

  if (!data) return error ? <ErrorBox message={error} /> : <Spinner />;
  const total = data.closed.reduce((s, c) => s + c.valueCents, 0);
  const mrr = data.closed.reduce((s, c) => s + c.monthlyNetCents, 0);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Vendas</h1>
          <p className="text-sm text-zinc-500">
            Vendedores, propostas, contratos e pagamentos. Cadastre vendedores em <Link className="underline" href="/admin/equipe">Equipe</Link> (papel &quot;Vendedor&quot;). Eles usam o <Link className="underline" href="/vendas">Portal do Vendedor</Link>.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <div className="dates">
            <label><span className="label">De</span><input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
            <label><span className="label">Até</span><input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
          </div>
          <button className="btn-ghost" disabled={saving} onClick={() => act(() => api('/admin/sales/refresh', { method: 'POST' }), 'Contratos e pagamentos conferidos.')}>Conferir assinaturas e pagamentos</button>
        </div>
      </div>

      <PaymentIssues />
      <ErrorBox message={error} />
      {msg && <p className="text-sm text-emerald-700">{msg}</p>}
      {!data.settings.asaasConfigured && (
        <p className="rounded bg-amber-50 p-3 text-sm text-amber-800">
          {!data.settings.asaasConfigured && 'Asaas da GestorPec não configurado: cobrança só simulada (teste).'}
        </p>
      )}

      <div className="kpis sm:grid-cols-4">
        <div className="card"><span className="text-xs text-zinc-500">Vendas fechadas</span><p className="text-2xl font-semibold">{data.closed.length}</p></div>
        <div className="card"><span className="text-xs text-zinc-500">Recebido no fechamento</span><p className="text-2xl font-semibold">{formatBRL(total)}</p></div>
        <div className="card"><span className="text-xs text-zinc-500">Mensalidade nova (MRR)</span><p className="text-2xl font-semibold">{formatBRL(mrr)}</p></div>
        <div className="card"><span className="text-xs text-zinc-500">Aguardando implantação</span><p className="text-2xl font-semibold">{data.onboarding.length}</p></div>
      </div>

      <section className="card space-y-2">
        <h2 className="font-semibold">Fila de implantação</h2>
        {data.onboarding.length === 0 ? (
          <p className="text-sm text-zinc-500">Nenhum restaurante esperando.</p>
        ) : (
          <ul className="divide-y divide-zinc-100 text-sm">
            {data.onboarding.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span><b>{t.name}</b> · desde {br(t.since)}{t.seller ? ` · vendedor ${t.seller}` : ''}</span>
                <span className="flex gap-2">
                  <Link className="btn-ghost" href={`/admin/restaurantes/${t.id}`}>Configurar</Link>
                  <button className="btn-primary" disabled={saving} onClick={() => release(t.id, t.name)}>Liberar acesso</button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card overflow-x-auto">
        <h2 className="mb-2 font-semibold">Vendedores</h2>
        <CardTable className="w-full text-sm">
          <thead className="text-left text-xs text-zinc-500">
            <tr>
              <th className="py-1">Vendedor</th>
              {FUNNEL.map(([k, l]) => <th key={k} className="py-1 text-right">{l}</th>)}
              <th className="py-1 text-right">Fechou no período</th>
              <th className="py-1 text-right">Valor</th>
              <th className="py-1 text-right">Comissão lançada</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {data.sellers.map((s) => (
              <tr key={s.id} className={s.active ? '' : 'opacity-50'}>
                <td className="py-1.5">{s.name}<span className="block text-xs text-zinc-400">{s.email}</span></td>
                {FUNNEL.map(([k]) => <td key={k} className="text-right">{s.funnel[k] ?? 0}</td>)}
                <td className="text-right">{s.closed}</td>
                <td className="text-right">{formatBRL(s.salesCents)}</td>
                <td className="text-right font-medium"><a className="hover:underline" href={`/admin/vendedores/${s.id}`}>{formatBRL(s.commissionCents)}</a></td>
              </tr>
            ))}
            {data.sellers.length === 0 && <tr><td colSpan={9} className="py-2 text-zinc-500">Nenhum vendedor cadastrado ainda.</td></tr>}
          </tbody>
        </CardTable>
      </section>

      <LeadRulesCard />

      <section className="card overflow-x-auto">
        <h2 className="mb-2 font-semibold">Propostas em andamento</h2>
        <CardTable className="w-full text-sm">
          <thead className="text-left text-xs text-zinc-500">
            <tr><th className="py-1">Restaurante</th><th>Vendedor</th><th>Situação</th><th className="text-right">Fechamento</th><th className="text-right">Atualizada</th></tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {data.open.map((p) => (
              <tr key={p.id}>
                <td className="py-1.5">{p.restaurantName}</td>
                <td>{p.seller}</td>
                <td>{p.billingMode === 'ANNUAL' && <Badge tone="green">anual</Badge>} <Badge tone={p.status === 'SIGNED' ? 'green' : 'amber'}>{STATUS[p.status] ?? p.status}</Badge>{p.charge === 'OVERDUE' && <Badge tone="red">pagamento vencido</Badge>}</td>
                <td className="text-right">{formatBRL(p.closingCents)}</td>
                <td className="text-right">{br(p.updatedAt)}</td>
              </tr>
            ))}
            {data.open.length === 0 && <tr><td colSpan={5} className="py-2 text-zinc-500">Nenhuma proposta aberta.</td></tr>}
          </tbody>
        </CardTable>
      </section>

      <section className="card overflow-x-auto">
        <h2 className="mb-2 font-semibold">Vendas fechadas no período</h2>
        <CardTable titleCol={1} className="w-full text-sm">
          <thead className="text-left text-xs text-zinc-500">
            <tr><th className="py-1">Data</th><th>Restaurante</th><th>Pacote</th><th>Vendedor</th><th className="text-right" title="No anual, o valor pago dividido por 12">Mensalidade</th><th className="text-right">Pago no fechamento</th></tr>
          </thead>
          <tbody className="divide-y divide-zinc-100">
            {data.closed.map((c) => (
              <tr key={c.id}>
                <td className="py-1.5">{br(c.paidAt)}</td>
                <td>{c.tenantId ? <Link className="underline" href={`/admin/restaurantes/${c.tenantId}`}>{c.restaurantName}</Link> : c.restaurantName}</td>
                <td>{c.planName ?? 'Módulos avulsos'}{c.billingMode === 'ANNUAL' && <> <Badge tone="green">anual à vista</Badge></>}</td>
                <td>{c.seller}</td>
                <td className="text-right">{formatBRL(c.monthlyNetCents)}</td>
                <td className="text-right">{formatBRL(c.valueCents)}</td>
              </tr>
            ))}
            {data.closed.length === 0 && <tr><td colSpan={6} className="py-2 text-zinc-500">Nenhuma venda no período.</td></tr>}
          </tbody>
        </CardTable>
      </section>

      {settings && (
        <form onSubmit={save} className="card space-y-3">
          <h2 className="font-semibold">Regras das vendas</h2>
          <div className="grid gap-3 sm:grid-cols-3">
            <label><span className="label">Desconto máximo do vendedor (%)</span><input className="input" inputMode="decimal" value={form.maxDiscount} onChange={(e) => setForm({ ...form, maxDiscount: e.target.value })} /></label>
            <div className="text-xs text-zinc-500"><span className="label">Comissão do vendedor</span>Por plano e por vendedor em <a className="underline" href="/admin/vendedores">Vendedores</a>.</div>
            <label><span className="label">Validade da proposta (dias)</span><input className="input" type="number" min={1} max={90} value={form.validDays} onChange={(e) => setForm({ ...form, validDays: e.target.value })} /></label>
          </div>
          <fieldset className="space-y-2 rounded-xl border border-orange-200 bg-orange-50/40 p-3">
            <legend className="px-1 text-sm font-semibold">Desconto anual à vista</legend>
            <p className="text-xs text-zinc-600">Vale só para o plano anual pago de uma vez, sobre 12 mensalidades do pacote (a implantação fica fora). Não depende do desconto máximo acima.</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <label><span className="label">Oferta padrão (%)</span><input className="input" inputMode="decimal" value={form.annualDefault} onChange={(e) => setForm({ ...form, annualDefault: e.target.value })} /></label>
              <label><span className="label">Limite do vendedor (%)</span><input className="input" inputMode="decimal" value={form.annualSeller} onChange={(e) => setForm({ ...form, annualSeller: e.target.value })} /></label>
              <label><span className="label">Limite do super admin (%)</span><input className="input" inputMode="decimal" value={form.annualAdmin} onChange={(e) => setForm({ ...form, annualAdmin: e.target.value })} /></label>
            </div>
            <p className="text-xs text-zinc-500">A ordem precisa ser: padrão ≤ vendedor ≤ super admin. Acima do limite do vendedor, só o super admin aplica.</p>
          </fieldset>
          <button type="button" className="btn-ghost" onClick={() => setShowTemplate((v) => !v)}>{showTemplate ? 'Esconder modelo do contrato' : 'Editar modelo do contrato'}</button>
          {showTemplate && (
            <div className="space-y-1">
              <p className="text-xs text-zinc-500">
                {settings.customTemplate ? 'Modelo próprio.' : 'Modelo padrão (RASCUNHO: revise com o jurídico).'} Campos: {'{{contratante}} {{cnpj}} {{responsavel}} {{cpf}} {{endereco}} {{itens}} {{mensalidade}} {{implantacao}} {{modalidade}} {{condicao}} {{vendedor}} {{data}}'}. {'Sem {{condicao}}, a condição de pagamento entra no fim.'}
              </p>
              <textarea className="input font-mono text-xs" rows={18} value={form.template} onChange={(e) => setForm({ ...form, template: e.target.value })} />
            </div>
          )}
          <button className="btn-primary" disabled={saving}>{saving ? 'Salvando...' : 'Salvar regras'}</button>
        </form>
      )}

      <PitchEditor />
    </div>
  );
}
