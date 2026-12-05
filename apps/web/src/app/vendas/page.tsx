'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { annualQuote, bpsLabel, formatBRL, type BillingMode } from '@delivery360/shared';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { Wordmark } from '@/components/icons';
import { ContractActions } from './contrato-presencial';
import { BillingChoice, modeLabel } from './modalidade';
import { PitchPanel, type Pitch } from './argumento';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session-context';

type LeadStatus = 'NEW' | 'CONTACT' | 'PROPOSAL' | 'WON' | 'LOST';
type ProposalStatus = 'DRAFT' | 'SENT' | 'SIGNING' | 'SIGNED' | 'PAID' | 'CANCELLED';

interface Lead {
  id: string;
  restaurantName: string;
  contactName: string;
  phone: string;
  email: string | null;
  city: string | null;
  source: string | null;
  notes: string | null;
  status: LeadStatus;
  lostReason: string | null;
  updatedAt: string;
  seller: { id: string; name: string };
  lastProposal?: { status: ProposalStatus; monthlyCents: number; discountMonthlyCents: number } | null;
}
interface Proposal {
  id: string;
  status: ProposalStatus;
  planName: string | null;
  items: { kind: 'plan' | 'module'; name: string; monthlyCents: number; setupCents: number }[];
  monthlyCents: number;
  setupCents: number;
  discountMonthlyCents: number;
  discountSetupCents: number;
  closingCents: number;
  monthlyNetCents: number;
  billingMode?: BillingMode;
  annual?: { discountBps: number; listCents: number; totalCents: number; savingsCents: number; perMonthCents: number; months: number } | null;
  validUntil: string | null;
  link: string;
  createdAt: string;
  contract: { status: string; signedAt: string | null; provider: string; emailSentAt: string | null } | null;
  charges: { status: string; valueCents: number; paidAt: string | null }[];
}
interface LeadDetail extends Lead {
  tenant: { id: string; name: string; status: string } | null;
  proposals: Proposal[];
}
interface Catalog {
  plans: { id: string; name: string; description: string | null; monthlyCents: number; setupCents: number; modules: string[]; active: boolean; highlight: boolean; pitch?: Pitch }[];
  modules: { code: string; name: string; monthlyCents: number; setupCents: number; active: boolean; service: boolean; pitch?: Pitch }[];
}

type SalesSettings = { maxDiscountBps: number; annualDefaultBps: number; annualMaxBps: number };
type PlanSelection = { plan: Catalog['plans'][number]; mode: BillingMode; annualBps: number; requestId: string };

const STATUS: Record<LeadStatus, { label: string; tone: 'zinc' | 'green' | 'amber' | 'red' }> = {
  NEW: { label: 'Novo', tone: 'zinc' },
  CONTACT: { label: 'Em contato', tone: 'amber' },
  PROPOSAL: { label: 'Proposta enviada', tone: 'amber' },
  WON: { label: 'Ganho', tone: 'green' },
  LOST: { label: 'Perdido', tone: 'red' },
};
const PROPOSAL_STATUS: Record<ProposalStatus, string> = {
  DRAFT: 'Rascunho',
  SENT: 'Enviada ao cliente',
  SIGNING: 'Aguardando assinatura',
  SIGNED: 'Assinada, aguardando pagamento',
  PAID: 'Paga',
  CANCELLED: 'Cancelada',
};

const emptyLead = { restaurantName: '', contactName: '', phone: '', email: '', city: '', source: '', notes: '' };
const toCents = (v: string) => Math.round(Number(v.replace(/\./g, '').replace(',', '.') || 0) * 100);

/** Portal do vendedor: leads, funil e montagem da proposta na hora do fechamento. */
export default function VendasPage() {
  const { user, loading, logout } = useSession();
  const router = useRouter();
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [filter, setFilter] = useState<LeadStatus | ''>('');
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [settings, setSettings] = useState<SalesSettings | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [planId, setPlanId] = useState('');
  const [mode, setMode] = useState<BillingMode>('ANNUAL');
  const [confirmed, setConfirmed] = useState<PlanSelection | null>(null);
  const firstLeadField = useRef<HTMLInputElement>(null);
  const planHeading = useRef<HTMLHeadingElement>(null);
  const [generatedLead, setGeneratedLead] = useState<string | null>(null);
  const [form, setForm] = useState(emptyLead);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace('/login');
    else if (user.staffRole !== 'SELLER' && user.staffRole !== 'SUPER_ADMIN') router.replace(user.staffRole ? '/admin' : '/app');
  }, [user, loading, router]);

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (filter) params.set('status', filter);
    if (q.trim()) params.set('q', q.trim());
    try {
      setLeads(await api<Lead[]>(`/sales/leads?${params}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao carregar.');
    }
  }, [filter, q]);

  useEffect(() => {
    if (user?.staffRole === 'SELLER' || user?.staffRole === 'SUPER_ADMIN') void load();
  }, [user, load]);

  const loadCatalog = useCallback(async () => {
    setCatalogError(null);
    try {
      const [plans, rules] = await Promise.all([api<Catalog>('/sales/catalog'), api<SalesSettings>('/sales/settings')]);
      setCatalog(plans);
      setSettings(rules);
    } catch (err) {
      setCatalogError(err instanceof Error ? err.message : 'Erro ao carregar os planos.');
    }
  }, []);

  useEffect(() => {
    if (user?.staffRole === 'SELLER' || user?.staffRole === 'SUPER_ADMIN') void loadCatalog();
  }, [user, loadCatalog]);

  useEffect(() => {
    if (showNew) firstLeadField.current?.focus();
  }, [showNew, confirmed]);

  async function createLead(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const body = { ...form, email: form.email || undefined };
      const lead = confirmed
        ? await api<{ id: string }>('/sales/leads/with-plan', {
          method: 'POST',
          body: {
            ...body, requestId: confirmed.requestId, planId: confirmed.plan.id, billingMode: confirmed.mode,
            annualDiscountBps: confirmed.mode === 'ANNUAL' ? confirmed.annualBps : undefined,
          },
        })
        : await api<Lead>('/sales/leads', { method: 'POST', body });
      if (confirmed) setGeneratedLead(lead.id);
      setForm(emptyLead);
      setShowNew(false);
      setConfirmed(null);
      setSelected(lead.id);
      if (filter || q) {
        setFilter('');
        setQ('');
      } else {
        void load();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  if (loading || !user || (user.staffRole !== 'SELLER' && user.staffRole !== 'SUPER_ADMIN')) return <Spinner />;

  const activePlans = catalog?.plans.filter((plan) => plan.active) ?? [];
  const plan = activePlans.find((item) => item.id === planId);
  const counts = (leads ?? []).reduce<Record<string, number>>((acc, l) => ({ ...acc, [l.status]: (acc[l.status] ?? 0) + 1 }), {});

  return (
    <div className="min-h-screen bg-zinc-50">
      <header className="flex items-center justify-between border-b border-zinc-200 bg-white px-4 py-3">
        <div className="flex items-center gap-3">
          <Wordmark />
          <span className="text-sm font-medium text-zinc-500">Portal de vendas</span>
        </div>
        <div className="flex items-center gap-3 text-sm">
          {user.staffRole === 'SUPER_ADMIN' && (
            <a className="btn-ghost" href="/admin/vendas">Painel de vendas</a>
          )}
          <span className="hidden text-zinc-500 sm:inline">{user.name}</span>
          <button className="btn-ghost" onClick={logout}>Sair</button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-4 p-4">
        <section aria-labelledby="sales-plans" className="space-y-4">
          <div>
            <h1 id="sales-plans" ref={planHeading} tabIndex={-1} className="text-2xl font-bold tracking-tight">Planos Restora360</h1>
            <p className="text-sm text-zinc-600">Escolha um plano e a modalidade de pagamento para iniciar a venda.</p>
          </div>
          <ErrorBox message={catalogError} />
          {catalogError && <button className="btn-ghost" onClick={() => void loadCatalog()}>Recarregar planos</button>}
          {!catalog && !catalogError && <Spinner />}
          {catalog && !activePlans.length && <p className="card text-sm text-zinc-600">Nenhum plano ativo no catálogo.</p>}
          {activePlans.length > 0 && (
            <fieldset disabled={saving || !!confirmed}>
              <legend className="sr-only">Escolha um plano</legend>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {activePlans.map((item) => (
                  <label key={item.id} className={`card flex cursor-pointer items-start gap-3 focus-within:ring-2 focus-within:ring-orange-400 ${planId === item.id ? 'ring-2 ring-orange-500' : ''}`}>
                    <input className="mt-1 accent-orange-600" type="radio" name="sales-plan" checked={planId === item.id} onChange={() => setPlanId(item.id)} />
                    <span className="min-w-0 space-y-1">
                      <span className="flex flex-wrap items-center gap-2 font-semibold">{item.name}{item.highlight && <Badge tone="green">Destaque</Badge>}</span>
                      <span className="block text-lg font-bold">{formatBRL(item.monthlyCents)}<span className="text-sm font-normal text-zinc-500"> / mês</span></span>
                      {item.setupCents > 0 && <span className="block text-xs text-zinc-500">Implantação {formatBRL(item.setupCents)}</span>}
                      {item.description && <span className="block text-sm text-zinc-600">{item.description}</span>}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          {plan && settings && !confirmed && !showNew && (
            <div className="card space-y-3">
              <h2 className="font-semibold">Condições de {plan.name}</h2>
              <BillingChoice mode={mode} onChange={setMode} monthlyCents={plan.monthlyCents} setupCents={plan.setupCents}
                annualBps={settings.annualDefaultBps} monthlyDiscountCents={0} />
              <button className="btn-primary" onClick={() => {
                setConfirmed({ plan, mode, annualBps: settings.annualDefaultBps, requestId: crypto.randomUUID() });
                setError(null);
                setShowNew(true);
              }}>Confirmar e cadastrar lead</button>
            </div>
          )}
        </section>
        <ErrorBox message={error} />

        {showNew && (
          <form onSubmit={createLead} className="card grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="flex flex-wrap items-center justify-between gap-2 sm:col-span-2 lg:col-span-3">
              <div>
                <h2 className="font-semibold">Cadastro do lead</h2>
                {confirmed && <p className="text-sm text-zinc-600">{confirmed.plan.name} · {modeLabel(confirmed.mode)}</p>}
              </div>
              <button type="button" className="btn-ghost" disabled={saving} onClick={() => {
                setShowNew(false);
                setConfirmed(null);
                setError(null);
                if (confirmed) planHeading.current?.focus();
              }}>{confirmed ? 'Voltar aos planos' : 'Fechar cadastro'}</button>
            </div>
            <fieldset disabled={saving} className="contents">
              <input ref={firstLeadField} className="input" aria-label="Nome do restaurante" placeholder="Nome do restaurante" required value={form.restaurantName} onChange={(e) => setForm({ ...form, restaurantName: e.target.value })} />
              <input className="input" placeholder="Nome do contato" required value={form.contactName} onChange={(e) => setForm({ ...form, contactName: e.target.value })} />
              <input className="input" placeholder="WhatsApp (DDD + número)" required value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
              <input className="input" type="email" placeholder="E-mail (opcional)" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              <input className="input" placeholder="Cidade" value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} />
              <input className="input" placeholder="Origem (indicação, Instagram, visita...)" value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} />
              <textarea className="input sm:col-span-2 lg:col-span-3" rows={2} placeholder="Observações" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              <button className="btn-primary sm:col-span-2 lg:col-span-1" disabled={saving}>{confirmed ? (saving ? 'Gerando proposta...' : 'Gerar proposta') : (saving ? 'Salvando...' : 'Salvar lead')}</button>
            </fieldset>
          </form>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button className={`btn-ghost ${filter === '' ? 'ring-2 ring-zinc-300' : ''}`} onClick={() => setFilter('')}>Todos</button>
          {(Object.keys(STATUS) as LeadStatus[]).map((s) => (
            <button key={s} className={`btn-ghost ${filter === s ? 'ring-2 ring-zinc-300' : ''}`} onClick={() => setFilter(s)}>
              {STATUS[s].label}{!filter && counts[s] ? ` (${counts[s]})` : ''}
            </button>
          ))}
          <input className="input ml-auto w-full sm:w-64" placeholder="Buscar restaurante, contato ou WhatsApp" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn-ghost" disabled={showNew} onClick={() => { setError(null); setShowNew(true); }}>Novo lead sem plano</button>
        </div>
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <div className="card divide-y divide-zinc-100 p-0">
            {leads === null ? (
              <Spinner />
            ) : leads.length === 0 ? (
              <p className="p-4 text-sm text-zinc-500">Nenhum lead por aqui. Escolha um plano acima para iniciar uma venda.</p>
            ) : (
              leads.map((l) => (
                <button key={l.id} onClick={() => setSelected(l.id)} className={`block w-full px-4 py-3 text-left hover:bg-zinc-50 ${selected === l.id ? 'bg-zinc-50' : ''}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{l.restaurantName}</span>
                    <Badge tone={STATUS[l.status].tone}>{STATUS[l.status].label}</Badge>
                  </div>
                  <div className="mt-0.5 text-xs text-zinc-500">
                    {l.contactName} · {l.city ?? 'sem cidade'}
                    {l.lastProposal && l.lastProposal.status !== 'CANCELLED' ? ` · ${formatBRL(l.lastProposal.monthlyCents - l.lastProposal.discountMonthlyCents)}/mês` : ''}
                    {user.staffRole === 'SUPER_ADMIN' ? ` · ${l.seller.name}` : ''}
                  </div>
                </button>
              ))
            )}
          </div>
          {selected ? <LeadPanel key={selected} id={selected} onChanged={load} focusProposal={selected === generatedLead} /> : <div className="card text-sm text-zinc-500">Escolha um lead para ver os detalhes e montar a proposta.</div>}
        </div>
      </main>
    </div>
  );
}

function LeadPanel({ id, onChanged, focusProposal }: { id: string; onChanged: () => void; focusProposal: boolean }) {
  const [lead, setLead] = useState<LeadDetail | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [maxDiscountBps, setMaxDiscountBps] = useState(0);
  const [annualLimits, setAnnualLimits] = useState({ defaultBps: 3500, maxBps: 4000 });
  const [mode, setMode] = useState<BillingMode>('ANNUAL');
  const [annualPct, setAnnualPct] = useState('35');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [planId, setPlanId] = useState<string>('');
  const [mods, setMods] = useState<string[]>([]);
  const [discMonthly, setDiscMonthly] = useState('');
  const [discSetup, setDiscSetup] = useState('');
  const [copied, setCopied] = useState<string | null>(null);
  const proposalsHeading = useRef<HTMLHeadingElement>(null);
  const hasProposals = !!lead?.proposals.length;

  useEffect(() => {
    if (focusProposal && hasProposals) proposalsHeading.current?.focus();
  }, [focusProposal, hasProposals]);

  const load = useCallback(async () => {
    try {
      setLead(await api<LeadDetail>(`/sales/leads/${id}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao carregar.');
    }
  }, [id]);

  useEffect(() => {
    void load();
    void api<Catalog>('/sales/catalog').then(setCatalog).catch(() => undefined);
    void api<{ maxDiscountBps: number; annualDefaultBps: number; annualMaxBps: number }>('/sales/settings')
      .then((s) => {
        setMaxDiscountBps(s.maxDiscountBps);
        setAnnualLimits({ defaultBps: s.annualDefaultBps, maxBps: s.annualMaxBps });
        setAnnualPct(String(s.annualDefaultBps / 100).replace('.', ','));
      })
      .catch(() => undefined);
  }, [load]);

  const plan = catalog?.plans.find((p) => p.id === planId) ?? null;
  const annualBps = Math.max(0, Math.round((Number(annualPct.replace(',', '.')) || 0) * 100));
  const annualOver = annualBps > annualLimits.maxBps;
  const preview = useMemo(() => {
    if (!catalog) return null;
    const inPlan = new Set(plan?.modules ?? []);
    const extras = catalog.modules.filter((m) => mods.includes(m.code) && !inPlan.has(m.code));
    const monthly = (plan?.monthlyCents ?? 0) + extras.reduce((s, m) => s + m.monthlyCents, 0);
    const setup = (plan?.setupCents ?? 0) + extras.reduce((s, m) => s + m.setupCents, 0);
    const dm = mode === 'ANNUAL' ? 0 : toCents(discMonthly);
    const ds = toCents(discSetup);
    const setupNet = Math.max(0, setup - ds);
    const annual = annualQuote(monthly, annualBps, setupNet);
    return { extras, monthly, setup, setupNet, dm, ds, annual, closing: mode === 'ANNUAL' ? annual.dueTodayCents : setupNet + Math.max(0, monthly - dm) };
  }, [catalog, plan, mods, discMonthly, discSetup, mode, annualBps]);

  async function setStatus(status: LeadStatus) {
    if (!lead || saving) return;
    const lostReason = status === 'LOST' ? window.prompt('Por que perdemos este lead?') ?? '' : undefined;
    setSaving(true);
    setError(null);
    try {
      await api(`/sales/leads/${id}`, {
        method: 'PUT',
        body: { restaurantName: lead.restaurantName, contactName: lead.contactName, phone: lead.phone, email: lead.email ?? undefined, city: lead.city ?? undefined, source: lead.source ?? undefined, notes: lead.notes ?? undefined, status, lostReason },
      });
      await load();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  async function createProposal() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await api(`/sales/leads/${id}/proposals`, {
        method: 'POST',
        body: {
          planId: planId || undefined, moduleCodes: mods, billingMode: mode,
          discountMonthlyCents: mode === 'ANNUAL' ? 0 : toCents(discMonthly), discountSetupCents: toCents(discSetup),
          ...(mode === 'ANNUAL' ? { annualDiscountBps: annualBps } : {}),
        },
      });
      setDiscMonthly('');
      setDiscSetup('');
      await load();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao gerar a proposta.');
    } finally {
      setSaving(false);
    }
  }

  async function cancel(p: Proposal) {
    if (saving || !window.confirm('Cancelar esta proposta? O link para o cliente deixa de funcionar.')) return;
    setSaving(true);
    try {
      await api(`/sales/proposals/${p.id}/cancel`, { method: 'POST' });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao cancelar.');
    } finally {
      setSaving(false);
    }
  }

  async function copy(link: string) {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(link);
    } catch {
      window.prompt('Copie o link:', link);
    }
  }

  if (!lead) return <div className="card">{error ? <ErrorBox message={error} /> : <Spinner />}</div>;
  const closed = lead.status === 'WON';
  const whats = (p: Proposal) =>
    `https://wa.me/55${lead.phone.replace(/^55/, '')}?text=${encodeURIComponent(`Olá, ${lead.contactName}! Segue a proposta da Restora360 para o ${lead.restaurantName}. Por este link você confere os valores e, após a assinatura presencial, faz o pagamento: ${p.link}`)}`;

  return (
    <div className="space-y-4">
      <div className="card space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">{lead.restaurantName}</h2>
          <Badge tone={STATUS[lead.status].tone}>{STATUS[lead.status].label}</Badge>
        </div>
        <p className="text-sm text-zinc-600">
          {lead.contactName} · <a className="underline" href={`https://wa.me/55${lead.phone.replace(/^55/, '')}`} target="_blank" rel="noreferrer">{lead.phone}</a>
          {lead.email ? ` · ${lead.email}` : ''} {lead.city ? ` · ${lead.city}` : ''} {lead.source ? ` · origem: ${lead.source}` : ''}
        </p>
        {lead.notes && <p className="whitespace-pre-line text-sm text-zinc-500">{lead.notes}</p>}
        {lead.lostReason && <p className="text-sm text-red-600">Motivo da perda: {lead.lostReason}</p>}
        {closed ? (
          <p className="rounded bg-green-50 p-2 text-sm text-green-800">
            Venda fechada! Acesso criado para <b>{lead.tenant?.name}</b>, {lead.tenant?.status === 'ONBOARDING' ? 'aguardando implantação pela equipe.' : 'já liberado.'}
          </p>
        ) : (
          <div className="flex flex-wrap gap-2 pt-1">
            {lead.status !== 'CONTACT' && <button className="btn-ghost" disabled={saving} onClick={() => setStatus('CONTACT')}>Marcar em contato</button>}
            {lead.status !== 'LOST' && <button className="btn-ghost" disabled={saving} onClick={() => setStatus('LOST')}>Marcar como perdido</button>}
          </div>
        )}
        <ErrorBox message={error} />
      </div>

      {lead.proposals.length > 0 && (
        <div className="card space-y-3">
          <h3 ref={proposalsHeading} tabIndex={-1} className="font-semibold">Propostas</h3>
          {lead.proposals.map((p) => (
            <div key={p.id} className={`rounded border border-zinc-200 p-3 text-sm ${p.status === 'CANCELLED' ? 'opacity-50' : ''}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b>{p.items.map((i) => i.name).join(' + ')}</b>
                <Badge tone={p.status === 'PAID' ? 'green' : p.status === 'CANCELLED' ? 'red' : 'amber'}>{PROPOSAL_STATUS[p.status]}</Badge>
              </div>
              <p className="text-zinc-600">
                <b className={p.billingMode === 'ANNUAL' ? 'text-[var(--brand)]' : ''}>{modeLabel(p.billingMode)}</b> ·{' '}
                {p.billingMode === 'ANNUAL' && p.annual
                  ? `${formatBRL(p.annual.totalCents)} por 12 meses (${bpsLabel(p.annual.discountBps)} de desconto) · hoje ${formatBRL(p.closingCents)}`
                  : `${formatBRL(p.monthlyNetCents)}/mês · fechamento ${formatBRL(p.closingCents)}`}
                {p.discountMonthlyCents || p.discountSetupCents ? ` (desconto ${formatBRL(p.discountMonthlyCents)}/mês e ${formatBRL(p.discountSetupCents)} na implantação)` : ''}
                {p.validUntil && ['SENT', 'DRAFT'].includes(p.status) ? ` · vale até ${p.validUntil.slice(0, 10).split('-').reverse().join('/')}` : ''}
              </p>
              {(['SENT', 'SIGNING'].includes(p.status) || p.contract?.provider === 'in_person') && (
                <ContractActions key={p.contract?.signedAt ?? 'pending'} proposalId={p.id} signed={p.contract?.provider === 'in_person'}
                  emailSent={!!p.contract?.emailSentAt} paymentLink={p.link} onSigned={() => { void load(); }}
                  defaults={{ name: lead.contactName, email: lead.email ?? '', phone: lead.phone }} />
              )}
              {!['CANCELLED', 'PAID'].includes(p.status) && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <a className="btn-primary" href={whats(p)} target="_blank" rel="noreferrer">Enviar no WhatsApp</a>
                  <button className="btn-ghost" onClick={() => copy(p.link)}>{copied === p.link ? 'Link copiado!' : 'Copiar link'}</button>
                  <a className="btn-ghost" href={p.link} target="_blank" rel="noreferrer">Abrir</a>
                  <button className="btn-ghost text-red-600" disabled={saving} onClick={() => cancel(p)}>Cancelar</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {!closed && catalog && (
        <div className="card space-y-3">
          <h3 className="font-semibold">Montar proposta</h3>
          <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <div className="space-y-3">
          <div>
            <span className="label">Plano</span>
            <div className="grid gap-2">
              <label className={`flex cursor-pointer items-start gap-2 rounded border p-2 text-sm ${planId === '' ? 'border-zinc-900' : 'border-zinc-200'}`}>
                <input type="radio" checked={planId === ''} onChange={() => setPlanId('')} />
                <span>Sem plano (só módulos avulsos)</span>
              </label>
              {catalog.plans.filter((p) => p.active).map((p) => (
                <label key={p.id} className={`flex cursor-pointer items-start gap-2 rounded border p-2 text-sm ${planId === p.id ? 'border-zinc-900' : 'border-zinc-200'}`}>
                  <input type="radio" checked={planId === p.id} onChange={() => setPlanId(p.id)} />
                  <span>
                    <b>{p.name}</b> {p.highlight && <Badge tone="green">destaque</Badge>}
                    <span className="block text-zinc-500">{formatBRL(p.monthlyCents)}/mês{p.setupCents ? ` + ${formatBRL(p.setupCents)} implantação` : ''}</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
          <div>
            <span className="label">Módulos avulsos</span>
            <div className="grid gap-1">
              {catalog.modules.filter((m) => m.active).map((m) => {
                const included = plan?.modules.includes(m.code);
                return (
                  <label key={m.code} className={`flex items-center gap-2 text-sm ${included ? 'text-zinc-400' : ''}`}>
                    <input
                      type="checkbox"
                      disabled={included}
                      checked={included || mods.includes(m.code)}
                      onChange={(e) => setMods((cur) => (e.target.checked ? [...cur, m.code] : cur.filter((c) => c !== m.code)))}
                    />
                    {m.name} {included ? '(no plano)' : `· ${formatBRL(m.monthlyCents)}/mês${m.setupCents ? ` + ${formatBRL(m.setupCents)}` : ''}`}
                  </label>
                );
              })}
            </div>
          </div>
          </div>
          <div className="md:sticky md:top-4 md:self-start">
            <span className="label">Como apresentar</span>
            <PitchPanel plan={plan} extras={preview?.extras ?? []} />
          </div>
          </div>
          {preview && preview.monthly > 0 && (
            <div className="space-y-2">
              <span className="label">Modalidade (mostre ao cliente)</span>
              <BillingChoice mode={mode} onChange={setMode} monthlyCents={preview.monthly} setupCents={preview.setupNet} annualBps={annualBps} monthlyDiscountCents={preview.dm} />
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            {mode === 'ANNUAL' ? (
              <label>
                <span className="label">Desconto anual à vista (%)</span>
                <input className="input" inputMode="decimal" value={annualPct} onChange={(e) => setAnnualPct(e.target.value)} aria-invalid={annualOver} />
                <span className={`mt-1 block text-xs ${annualOver ? 'text-red-600' : 'text-zinc-500'}`}>
                  Oferta padrão {bpsLabel(annualLimits.defaultBps)}. Você pode ir até {bpsLabel(annualLimits.maxBps)}.
                  {annualOver ? ' Acima disso, só o super admin.' : ''}
                </span>
              </label>
            ) : (
              <label>
                <span className="label">Desconto na mensalidade (R$)</span>
                <input className="input" inputMode="decimal" placeholder="0,00" value={discMonthly} onChange={(e) => setDiscMonthly(e.target.value)} />
              </label>
            )}
            <label>
              <span className="label">Desconto na implantação (R$)</span>
              <input className="input" inputMode="decimal" placeholder="0,00" value={discSetup} onChange={(e) => setDiscSetup(e.target.value)} />
            </label>
          </div>
          <p className="text-xs text-zinc-500">
            {maxDiscountBps > 0 ? `Desconto em R$: até ${(maxDiscountBps / 100).toLocaleString('pt-BR')}% sem aprovação.` : 'Desconto em R$ só com aprovação do admin.'}
            {mode === 'ANNUAL' ? ' No anual não tem desconto na mensalidade: o desconto é o percentual anual.' : ''}
          </p>
          {preview && (
            <div className="rounded-xl bg-zinc-50 p-3 text-sm">
              <div className="mb-1 flex justify-between"><span>Modalidade escolhida</span><b className={mode === 'ANNUAL' ? 'text-[var(--brand)]' : ''}>{modeLabel(mode)}</b></div>
              {mode === 'ANNUAL' ? (
                <>
                  <div className="flex justify-between"><span>Mensalidade de referência</span><span>{formatBRL(preview.monthly)}/mês</span></div>
                  <div className="flex justify-between"><span>12 meses sem desconto</span><span>{formatBRL(preview.annual.listCents)}</span></div>
                  <div className="flex justify-between"><span>Desconto anual ({bpsLabel(annualBps)})</span><span>− {formatBRL(preview.annual.savingsCents)}</span></div>
                  <div className="flex justify-between"><span>Plano anual (cobre 12 meses)</span><b>{formatBRL(preview.annual.totalCents)}</b></div>
                  <div className="flex justify-between"><span>Implantação</span><b>{formatBRL(preview.setupNet)}</b></div>
                  <div className="mt-1 flex justify-between border-t border-zinc-200 pt-1"><span>Total a pagar hoje (uma cobrança)</span><b>{formatBRL(preview.closing)}</b></div>
                </>
              ) : (
                <>
                  <div className="flex justify-between"><span>Mensalidade</span><b>{formatBRL(Math.max(0, preview.monthly - preview.dm))}</b></div>
                  <div className="flex justify-between"><span>Implantação</span><b>{formatBRL(preview.setupNet)}</b></div>
                  <div className="mt-1 flex justify-between border-t border-zinc-200 pt-1"><span>Cliente paga no fechamento (implantação + 1ª mensalidade)</span><b>{formatBRL(preview.closing)}</b></div>
                </>
              )}
            </div>
          )}
          <button className="btn-primary" disabled={saving || (!planId && mods.length === 0) || (mode === 'ANNUAL' && annualOver)} onClick={createProposal}>
            {saving ? 'Gerando...' : mode === 'ANNUAL' ? 'Gerar proposta anual à vista' : 'Gerar proposta mensal'}
          </button>
        </div>
      )}


    </div>
  );
}
