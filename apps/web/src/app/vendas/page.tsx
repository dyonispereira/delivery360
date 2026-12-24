'use client';

import { ThemeButton } from '@/components/theme';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { bpsLabel, CONTACT_SITUATIONS, formatBRL, visitResultLabel, visitResultTone } from '@delivery360/shared';
import { CityField } from '@/components/city-field';
import { Popup } from '@/components/popup';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { SegmentField } from '@/components/segment-field';
import { Wordmark } from '@/components/icons';
import { DeadlineBadge, FollowUpForm, justReceived, LeadHistory, situationText, TransferLead, waitIsOver } from './acompanhamento';
import { ContractActions } from './contrato-presencial';
import { modeLabel } from './modalidade';
import { PropostaFlow } from './proposta';
import { VisitasTab } from './visitas';
import { DesempenhoTab } from './desempenho';
import { DiagnosticoTab } from './diagnostico';
import { api } from '@/lib/api';
import { useVisibleTab } from '@/lib/use-visible-tab';
import { useSession } from '@/lib/session-context';
import { brDateTime, ORIGIN_LABEL, PROPOSAL_STATUS, readRoute, routeUrl, STATUS, type Lead, type LeadDetail, type LeadStatus, type Proposal, type Route, type Tab } from './tipos';

const emptyLead = { restaurantName: '', segment: '', contactName: '', phone: '', email: '', city: '', source: '', notes: '' };
const TABS: { id: Tab; label: string }[] = [
  { id: 'proposta', label: 'Proposta' },
  { id: 'leads', label: 'Leads' },
  { id: 'visitas', label: 'Visitas' },
  { id: 'diagnostico', label: 'Diagnóstico grátis' },
  { id: 'desempenho', label: 'Meu desempenho' },
];

/** Portal do vendedor: abre na Proposta (montador central); Leads e Visitas nas abas. */
export default function VendasPage() {
  const { user, loading, logout } = useSession();
  const router = useRouter();
  const [route, setRoute] = useState<Route>({ aba: 'proposta' });
  const [ready, setReady] = useState(false);
  const tabsRef = useVisibleTab<HTMLElement>(`${route.aba}|${ready && !loading && !!user}`);

  useEffect(() => {
    if (loading) return;
    if (!user) router.replace('/login');
    else if (user.staffRole !== 'SELLER' && user.staffRole !== 'SUPER_ADMIN') router.replace(user.staffRole ? '/admin' : '/app');
  }, [user, loading, router]);

  // A aba e o registro aberto ficam na URL (links diretos e o botão voltar do navegador funcionam).
  useEffect(() => {
    setRoute(readRoute());
    setReady(true);
    const onPop = () => setRoute(readRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const go = useCallback((r: Route) => {
    const url = routeUrl(r);
    if (url !== `${window.location.pathname}${window.location.search}`) window.history.pushState(null, '', url);
    setRoute(r);
  }, []);

  if (loading || !user || !ready || (user.staffRole !== 'SELLER' && user.staffRole !== 'SUPER_ADMIN')) return <Spinner />;
  const isAdmin = user.staffRole === 'SUPER_ADMIN';

  return (
    <div className="min-h-screen">
      <header className="on-dark bg-[var(--noite)] text-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-4 py-3">
          <div className="flex items-center gap-3">
            <Wordmark dark />
            <span className="hidden text-sm font-medium text-[var(--noite-text)] sm:inline">Portal do Vendedor</span>
          </div>
          <div className="flex items-center gap-2 text-sm">
            {isAdmin && <a className="btn-ghost" href="/admin/vendas">Painel de vendas</a>}
            <a className="text-[var(--noite-text)] underline-offset-4 hover:text-white hover:underline" href="/conta">Segurança<span className="hidden md:inline"> da conta</span></a>
            <span className="hidden text-[var(--noite-text)] md:inline">{user.name}</span>
            <ThemeButton className="text-white hover:bg-white/10" />
            <button className="btn-ghost" onClick={logout}>Sair</button>
          </div>
        </div>
        <nav ref={tabsRef} className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4 [scrollbar-width:none]" aria-label="Seções">
          {TABS.map((t) => (
            <button
              key={t.id}
              onClick={() => go({ aba: t.id })}
              aria-current={route.aba === t.id ? 'page' : undefined}
              className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium min-h-11 whitespace-nowrap ${route.aba === t.id ? 'border-white text-white' : 'border-transparent text-[var(--noite-text)] hover:text-white'}`}
            >
              {t.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="mx-auto max-w-6xl p-4">
        {route.aba === 'proposta' && <PropostaFlow key={`${route.proposta ?? ''}|${route.visita ?? ''}|${route.lead ?? ''}`} route={route} go={go} />}
        {route.aba === 'leads' && <LeadsTab route={route} go={go} isAdmin={isAdmin} userId={user.id} />}
        {route.aba === 'visitas' && <VisitasTab route={route} go={go} isAdmin={isAdmin} />}
        {route.aba === 'diagnostico' && <DiagnosticoTab />}
        {route.aba === 'desempenho' && <DesempenhoTab route={route} go={go} />}
      </main>
    </div>
  );
}

function LeadsTab({ route, go, isAdmin, userId }: { route: Route; go: (r: Route) => void; isAdmin: boolean; userId: string }) {
  const [leads, setLeads] = useState<Lead[] | null>(null);
  const [filter, setFilter] = useState<LeadStatus | ''>('');
  const [q, setQ] = useState('');
  /** Dentro de "Em contato": código da situação, NONE (sem registro) ou LATE (a data combinada passou). */
  const [situation, setSituation] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [form, setForm] = useState(emptyLead);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const selected = route.lead ?? null;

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
    void load();
  }, [load]);

  async function createLead(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const lead = await api<Lead>('/sales/leads', { method: 'POST', body: { ...form, email: form.email || undefined } });
      setForm(emptyLead);
      setShowNew(false);
      await load();
      go({ aba: 'leads', lead: lead.id });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  const counts = (leads ?? []).reduce<Record<string, number>>((acc, l) => ({ ...acc, [l.status]: (acc[l.status] ?? 0) + 1 }), {});

  const bySituation = (l: Lead, code: string) => (code === 'LATE' ? waitIsOver(l) : (l.contactSituation ?? 'NONE') === code);
  const chips = [...CONTACT_SITUATIONS.map((s) => ({ code: s.code as string, label: s.label })), { code: 'NONE', label: 'Sem acompanhamento' }, { code: 'LATE', label: 'Hora de cobrar' }]
    .map((c) => ({ ...c, count: (leads ?? []).filter((l) => bySituation(l, c.code)).length }));
  const shown = leads && filter === 'CONTACT' && situation ? leads.filter((l) => bySituation(l, situation)) : leads;
  const received = isAdmin ? 0 : (leads ?? []).filter(justReceived).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <button className={`btn-ghost ${filter === '' ? '!border-zinc-900 !bg-zinc-900 !text-white' : ''}`} onClick={() => setFilter('')}>Todos</button>
        {(Object.keys(STATUS) as LeadStatus[]).map((s) => (
          <button key={s} className={`btn-ghost ${filter === s ? '!border-zinc-900 !bg-zinc-900 !text-white' : ''}`} onClick={() => setFilter(s)}>
            {STATUS[s].label}{!filter && counts[s] ? ` (${counts[s]})` : ''}
          </button>
        ))}
        <input className="input ml-auto w-full sm:w-64" placeholder="Buscar restaurante, contato ou WhatsApp" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn-primary" onClick={() => { setError(null); setShowNew(true); }}>Novo lead</button>
      </div>
      {filter === 'CONTACT' && !!leads?.length && (
        <div className="flex flex-wrap gap-2 text-sm">
          {chips.filter((c) => c.count || c.code === situation).map((c) => (
            <button key={c.code} aria-pressed={situation === c.code} onClick={() => setSituation(situation === c.code ? '' : c.code)}
              className={`rounded-full border px-3 py-1 ${situation === c.code ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-300 bg-white text-zinc-700'}`}>
              {c.label} ({c.count})
            </button>
          ))}
        </div>
      )}
      {received > 0 && (
        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          {received === 1 ? 'Você recebeu 1 lead de outro vendedor.' : `Você recebeu ${received} leads de outros vendedores.`} Entre em contato e registre o resultado.
        </p>
      )}
      {!showNew && <ErrorBox message={error} />}

      {showNew && (
        <Popup title="Novo lead" onClose={() => { setShowNew(false); setError(null); }}>
        <form onSubmit={createLead} className="grid items-start gap-3 sm:grid-cols-2">
          <input className="input" placeholder="Nome do restaurante" required value={form.restaurantName} onChange={(e) => setForm({ ...form, restaurantName: e.target.value })} />
          <SegmentField id="lead-ramo" value={form.segment} onChange={(segment) => setForm((f) => ({ ...f, segment }))} />
          <input className="input" placeholder="Nome do contato" required value={form.contactName} onChange={(e) => setForm({ ...form, contactName: e.target.value })} />
          <input className="input" placeholder="WhatsApp (DDD + número)" required value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
          <input className="input" type="email" placeholder="E-mail (opcional)" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          <CityField label="Cidade" placeholder="Cidade" value={form.city} onChange={(city) => setForm((f) => ({ ...f, city }))} />
          <input className="input" placeholder="Origem (indicação, Instagram, visita...)" value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} />
          <textarea className="input sm:col-span-2" rows={3} placeholder="Observações" value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          <div className="popup-foot sm:col-span-2">
            <ErrorBox message={error} />
            <button className="btn-primary" disabled={saving}>{saving ? 'Salvando...' : 'Salvar lead'}</button>
          </div>
        </form>
        </Popup>
      )}

      <div>
        <div className="card divide-y divide-zinc-100 p-0">
          {shown === null ? (
            <Spinner />
          ) : shown.length === 0 ? (
            <p className="p-4 text-sm text-zinc-500">Nenhum lead por aqui. Clique em &quot;Novo lead&quot; para começar.</p>
          ) : (
            shown.map((l) => (
              <button key={l.id} onClick={() => go({ aba: 'leads', lead: l.id })} className={`block w-full px-4 py-3 text-left hover:bg-zinc-50 ${selected === l.id ? 'bg-zinc-50' : ''}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{l.restaurantName}</span>
                  <Badge tone={STATUS[l.status].tone}>{STATUS[l.status].label}</Badge>
                </div>
                <div className="mt-0.5 text-xs text-zinc-500">
                  {l.contactName} · {l.city ?? 'sem cidade'}
                  {l.lastProposal && l.lastProposal.status !== 'CANCELLED' && l.lastProposal.monthlyCents > 0 ? ` · ${formatBRL(l.lastProposal.monthlyCents - l.lastProposal.discountMonthlyCents)}/mês` : ''}
                  {isAdmin ? ` · ${l.seller.name}` : ''}
                </div>
                {(l.status === 'CONTACT' || justReceived(l) || waitIsOver(l)) && (
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-zinc-600">
                    {l.status === 'CONTACT' && <span>{situationText(l)}</span>}
                    {justReceived(l) && <Badge tone="green">recebido, falta contato</Badge>}
                    {waitIsOver(l) && <Badge tone="amber">hora de cobrar</Badge>}
                    <DeadlineBadge deadline={l.deadline} />
                  </div>
                )}
              </button>
            ))
          )}
        </div>
        {selected && <LeadPanel key={selected} id={selected} go={go} onChanged={load} isAdmin={isAdmin} userId={userId} onClose={() => go({ aba: 'leads' })} />}
      </div>
    </div>
  );
}

interface LeadVisit { id: string; visitedAt: string; result: string; notes: string | null; seller: { id: string; name: string } }

/** Dados do lead como a API espera (o PUT grava o cadastro inteiro). */
const leadBody = (l: Lead) => ({
  restaurantName: l.restaurantName, contactName: l.contactName, phone: l.phone, email: l.email ?? undefined,
  city: l.city ?? undefined, source: l.source ?? undefined, notes: l.notes ?? undefined,
});

function LeadPanel({ id, go, onChanged, isAdmin, userId, onClose }: { id: string; onClose: () => void; go: (r: Route) => void; onChanged: () => void; isAdmin: boolean; userId: string }) {
  const [lead, setLead] = useState<LeadDetail | null>(null);
  const [visits, setVisits] = useState<LeadVisit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [segment, setSegment] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setLead(await api<LeadDetail>(`/sales/leads/${id}`));
      setVisits(await api<LeadVisit[]>(`/sales/visits?leadId=${id}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao carregar.');
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function saveSegment() {
    if (!lead || segment === null || saving) return;
    setSaving(true);
    setError(null);
    try {
      await api(`/sales/leads/${id}`, { method: 'PUT', body: { ...leadBody(lead), segment, status: lead.status, lostReason: lead.lostReason ?? undefined } });
      setSegment(null);
      await load();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  async function setStatus(status: LeadStatus) {
    if (!lead || saving) return;
    const lostReason = status === 'LOST' ? window.prompt('Por que perdemos este lead?') ?? '' : undefined;
    setSaving(true);
    setError(null);
    try {
      await api(`/sales/leads/${id}`, {
        method: 'PUT',
        body: { ...leadBody(lead), status, lostReason },
      });
      await load();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao salvar.');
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

  if (!lead) return <Popup size="xl" title="Lead" onClose={onClose}>{error ? <ErrorBox message={error} /> : <Spinner />}</Popup>;
  const closed = lead.status === 'WON';
  const whats = (p: Proposal) =>
    `https://wa.me/55${lead.phone.replace(/^55/, '')}?text=${encodeURIComponent(`Olá, ${lead.contactName}! Segue a proposta da Restora360 para o ${lead.restaurantName}. Por este link você confere os valores e, após a assinatura presencial, faz o pagamento: ${p.link}`)}`;

  return (
    <Popup
      size="xl"
      label={lead.restaurantName}
      title={<span className="flex flex-wrap items-center gap-2">{lead.restaurantName} <Badge tone={STATUS[lead.status].tone}>{STATUS[lead.status].label}</Badge></span>}
      onClose={onClose}
    >
      <div className="grid gap-4 lg:grid-cols-2">
      <div className="min-w-0 space-y-4">
      <div className="card space-y-2">
        <p className="text-sm text-zinc-600">
          {lead.contactName} · <a className="underline" href={`https://wa.me/55${lead.phone.replace(/^55/, '')}`} target="_blank" rel="noreferrer">{lead.phone}</a>
          {lead.email ? ` · ${lead.email}` : ''} {lead.city ? ` · ${lead.city}` : ''} {lead.source ? ` · origem: ${lead.source}` : ''}
        </p>
        {segment !== null ? (
          <div className="flex flex-wrap items-start gap-2">
            <div className="min-w-56 flex-1"><SegmentField id="lead-ramo-editar" value={segment} onChange={setSegment} /></div>
            <button className="btn-primary" disabled={saving} onClick={saveSegment}>{saving ? 'Salvando...' : 'Salvar ramo'}</button>
            <button className="btn-ghost" disabled={saving} onClick={() => setSegment(null)}>Cancelar</button>
          </div>
        ) : (
          <p className="text-sm text-zinc-600">
            Ramo: {lead.segment ?? 'não informado'}
            {!closed && <> · <button className="underline" onClick={() => setSegment(lead.segment ?? '')}>{lead.segment ? 'trocar' : 'informar'}</button></>}
          </p>
        )}
        {lead.notes && <p className="whitespace-pre-line text-sm text-zinc-500">{lead.notes}</p>}
        {lead.lostReason && <p className="text-sm text-red-600">Motivo da perda: {lead.lostReason}</p>}
        {lead.contactSituation && !closed && (
          <p className="flex flex-wrap items-center gap-2 text-sm">
            <span>Situação: <b className="font-medium">{situationText(lead)}</b></span>
            {waitIsOver(lead) && <Badge tone="amber">hora de cobrar</Badge>}
          </p>
        )}
        {lead.deadline && (
          <p className="flex flex-wrap items-center gap-2 text-sm text-zinc-600">
            <DeadlineBadge deadline={lead.deadline} />
            <span>Fica com {isAdmin ? lead.seller.name : 'você'} até {brDateTime(lead.deadline)}. Depois passa para outro vendedor.</span>
          </p>
        )}
        {closed ? (
          <p className="rounded bg-emerald-50 p-2 text-sm text-emerald-800">
            Venda fechada! Acesso criado para <b>{lead.tenant?.name}</b>, {lead.tenant?.status === 'ONBOARDING' ? 'aguardando implantação pela equipe.' : 'já liberado.'}
          </p>
        ) : (
          <div className="flex flex-wrap gap-2 pt-1">
            <button className="btn-primary" onClick={() => go({ aba: 'proposta', lead: lead.id })}>Montar proposta</button>
            {lead.status === 'PROPOSAL' && <button className="btn-ghost" disabled={saving} onClick={() => setStatus('CONTACT')}>Voltar para em contato</button>}
            {lead.status !== 'LOST' && <button className="btn-ghost" disabled={saving} onClick={() => setStatus('LOST')}>Marcar como perdido</button>}
          </div>
        )}
        <ErrorBox message={error} />
      </div>

      {!closed && <FollowUpForm lead={lead} onSaved={() => { void load(); onChanged(); }} />}
      {isAdmin && !closed && <TransferLead lead={lead} onSaved={() => { void load(); onChanged(); }} />}
      </div>
      <div className="min-w-0 space-y-4">
      <LeadHistory lead={lead} />

      {visits.length > 0 && (
        <div className="card space-y-2 text-sm">
          <h3 className="font-semibold">Visitas</h3>
          {visits.map((v) => (
            <button key={v.id} disabled={!isAdmin && v.seller.id !== userId} onClick={() => go({ aba: 'visitas', visita: v.id })} className="block w-full rounded border border-zinc-200 p-2 text-left">
              <span className="flex items-center justify-between gap-2">
                <span>{brDateTime(v.visitedAt)} · {v.seller.name}</span>
                <Badge tone={visitResultTone(v.result)}>{visitResultLabel(v.result)}</Badge>
              </span>
              {v.notes && <span className="mt-1 block truncate text-xs text-zinc-500">{v.notes}</span>}
            </button>
          ))}
        </div>
      )}

      {lead.proposals.length > 0 && (
        <div className="card space-y-3">
          <h3 className="font-semibold">Propostas</h3>
          {lead.proposals.map((p) => (
            <div key={p.id} className={`rounded border border-zinc-200 p-3 text-sm ${p.status === 'CANCELLED' ? 'opacity-50' : ''}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <b>{p.items.map((i) => i.name).join(' + ')}</b>
                <span className="flex gap-1">
                  {p.origin && <Badge>{ORIGIN_LABEL[p.origin]}</Badge>}
                  <Badge tone={p.status === 'PAID' ? 'green' : p.status === 'CANCELLED' ? 'red' : 'amber'}>{PROPOSAL_STATUS[p.status]}</Badge>
                </span>
              </div>
              <p className="text-zinc-600">
                <b className={p.billingMode === 'ANNUAL' ? 'text-[var(--brand)]' : ''}>{modeLabel(p.billingMode)}</b> ·{' '}
                {p.billingMode === 'ANNUAL' && p.annual
                  ? `${formatBRL(p.annual.totalCents)} por 12 meses (${bpsLabel(p.annual.discountBps)} de desconto) · hoje ${formatBRL(p.closingCents)}`
                  : p.closingCents === 0 ? 'grátis, nada a pagar na assinatura' : `${formatBRL(p.monthlyNetCents)}/mês · fechamento ${formatBRL(p.closingCents)}`}
                {p.discountMonthlyCents || p.discountSetupCents ? ` (desconto ${formatBRL(p.discountMonthlyCents)}/mês e ${formatBRL(p.discountSetupCents)} na implantação)` : ''}
                {p.validUntil && ['SENT', 'DRAFT'].includes(p.status) ? ` · vale até ${p.validUntil.slice(0, 10).split('-').reverse().join('/')}` : ''}
              </p>
              {(['SENT', 'SIGNING'].includes(p.status) || p.contract?.provider === 'in_person') && (
                <ContractActions free={p.closingCents === 0} key={p.contract?.signedAt ?? 'pending'} proposalId={p.id} signed={p.contract?.provider === 'in_person'}
                  emailSent={!!p.contract?.emailSentAt} paymentLink={p.link} onSigned={() => { void load(); }}
                  defaults={{ name: lead.contactName, email: lead.email ?? '', phone: lead.phone }} />
              )}
              <div className="mt-2 flex flex-wrap gap-2">
                {p.status !== 'CANCELLED' && <button className="btn-primary" onClick={() => go({ aba: 'proposta', proposta: p.id, ...(p.visitId ? { visita: p.visitId } : {}) })}>{p.status === 'SIGNED' ? 'Ir para pagamento' : p.status === 'PAID' ? 'Ver pagamento' : 'Continuar proposta'}</button>}
                {!['CANCELLED', 'PAID'].includes(p.status) && (
                  <>
                    <a className="btn-ghost" href={whats(p)} target="_blank" rel="noreferrer">Enviar no WhatsApp</a>
                    <button className="btn-ghost" onClick={() => copy(p.link)}>{copied === p.link ? 'Link copiado!' : 'Copiar link'}</button>
                    <button className="btn-ghost text-red-600" disabled={saving} onClick={() => cancel(p)}>Cancelar</button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      </div>
      </div>
    </Popup>
  );
}
