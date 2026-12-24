'use client';

import { useCallback, useEffect, useState } from 'react';
import { VISIT_NEEDS_NOTES, VISIT_RESULTS, visitFormError, visitResultLabel, visitResultTone, type CommercialStatus, type VisitResultCode } from '@delivery360/shared';
import { CityField } from '@/components/city-field';
import { Popup } from '@/components/popup';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { brDateTime, fromLocalInput, ORIGIN_LABEL, PROPOSAL_STATUS, STATUS, toLocalInput, type LeadStatus, type Origin, type ProposalStatus, type Route } from './tipos';

type Next = { action: 'GENERATE' | 'CONTINUE' | 'PAY' | 'TRACK' | 'DONE'; proposalId: string | null };
interface Visit {
  id: string;
  restaurantName: string;
  contactName: string;
  phone: string;
  city: string | null;
  visitedAt: string;
  result: VisitResultCode;
  notes: string | null;
  returnAt: string | null;
  acceptedAt: string | null;
  leadId: string | null;
  seller: { id: string; name: string };
  lead: { id: string; restaurantName: string; status: LeadStatus } | null;
  commercial: CommercialStatus | null;
  next: Next;
}
interface VisitDetail extends Visit {
  proposals: { id: string; status: ProposalStatus; origin: Origin; planName: string | null; createdAt: string; charges: { status: string; valueCents: number; paidAt: string | null }[] }[];
  history: { action: string; at: string; by: string | null; before: { result?: string; notes?: string } | null; after: { result?: string; notes?: string } | null }[];
  otherVisits: { id: string; visitedAt: string; result: string; notes: string | null; seller: { name: string } }[];
}
type LeadLite = { id: string; restaurantName: string; contactName: string; phone: string; city: string | null; status: LeadStatus };

const NEXT_LABEL: Record<Next['action'], string> = {
  GENERATE: 'Gerar proposta',
  CONTINUE: 'Continuar proposta',
  PAY: 'Ir para pagamento',
  TRACK: 'Acompanhar pagamento',
  DONE: 'Ver proposta paga',
};

const nowLocal = () => toLocalInput(new Date());

/** Aba Visitas: registrar, buscar, filtrar e converter em proposta. */
export function VisitasTab({ route, go, isAdmin }: { route: Route; go: (r: Route) => void; isAdmin: boolean }) {
  const [visits, setVisits] = useState<Visit[] | null>(null);
  /** Muda quando uma visita é salva: a janela dela recarrega com os dados novos. */
  const [revision, setRevision] = useState(0);
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [result, setResult] = useState('');
  const [sellerId, setSellerId] = useState('');
  const [sellers, setSellers] = useState<{ id: string; name: string }[]>([]);
  const [editing, setEditing] = useState<VisitDetail | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (q.trim()) params.set('q', q.trim());
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (result) params.set('result', result);
    if (sellerId) params.set('sellerId', sellerId);
    try {
      setVisits(await api<Visit[]>(`/sales/visits?${params}`));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao carregar.');
    }
  }, [q, from, to, result, sellerId]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);
  useEffect(() => {
    if (isAdmin) void api<{ id: string; name: string }[]>('/sales/sellers').then(setSellers).catch(() => undefined);
  }, [isAdmin]);

  const selected = route.visita;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <input className="input w-full sm:w-64" placeholder="Buscar estabelecimento, contato ou WhatsApp" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="dates">
          <label className="text-xs text-zinc-500">De<input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="text-xs text-zinc-500">Até<input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
        <select className="input w-full sm:w-56" value={result} onChange={(e) => setResult(e.target.value)} aria-label="Resultado">
          <option value="">Todos os resultados</option>
          {VISIT_RESULTS.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
        </select>
        {isAdmin && (
          <select className="input w-full sm:w-44" value={sellerId} onChange={(e) => setSellerId(e.target.value)} aria-label="Vendedor">
            <option value="">Todos os vendedores</option>
            {sellers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
        <button className="btn-primary ml-auto" onClick={() => { setEditing('new'); go({ aba: 'visitas' }); }}>Registrar visita</button>
      </div>
      <ErrorBox message={error} />

      {editing && (
        <VisitForm
          key={editing === 'new' ? 'new' : editing.id}
          visit={editing === 'new' ? null : editing}
          isAdmin={isAdmin}
          sellers={sellers}
          onCancel={() => setEditing(null)}
          onSaved={(v) => { setEditing(null); setRevision((n) => n + 1); void load(); go({ aba: 'visitas', visita: v.id }); }}
        />
      )}

      <div>
        <div className="card divide-y divide-zinc-100 p-0">
          {visits === null ? (
            <Spinner />
          ) : visits.length === 0 ? (
            <p className="p-4 text-sm text-zinc-500">Nenhuma visita por aqui. Clique em &quot;Registrar visita&quot; depois de cada visita.</p>
          ) : (
            visits.map((v) => (
              <button key={v.id} onClick={() => go({ aba: 'visitas', visita: v.id })} className={`block w-full px-4 py-3 text-left hover:bg-zinc-50 ${selected === v.id ? 'bg-zinc-50' : ''}`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{v.restaurantName}</span>
                  <Badge tone={visitResultTone(v.result)}>{visitResultLabel(v.result)}</Badge>
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-zinc-500">
                  <span>{brDateTime(v.visitedAt)}</span>
                  <span>· {v.contactName}</span>
                  <span>· {v.seller.name}</span>
                  {v.returnAt && <span className="text-amber-700">· retorno {brDateTime(v.returnAt)}</span>}
                  {v.commercial && <Badge tone={v.commercial.tone}>{v.commercial.label}</Badge>}
                </div>
              </button>
            ))
          )}
        </div>
        {selected && <VisitPanel key={`${selected}:${revision}`} id={selected} go={go} onEdit={(v) => setEditing(v)} onClose={() => go({ aba: 'visitas' })} />}
      </div>
    </div>
  );
}

function VisitPanel({ id, go, onEdit, onClose }: { id: string; onClose: () => void; go: (r: Route) => void; onEdit: (v: VisitDetail) => void }) {
  const [v, setV] = useState<VisitDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api<VisitDetail>(`/sales/visits/${id}`).then(setV).catch((e) => setError(e instanceof Error ? e.message : 'Erro ao carregar.'));
  }, [id]);

  if (!v) return <Popup title="Visita" onClose={onClose}>{error ? <ErrorBox message={error} /> : <Spinner />}</Popup>;
  const action = () => {
    if (v.next.action === 'GENERATE') go({ aba: 'proposta', visita: v.id });
    else go({ aba: 'proposta', visita: v.id, proposta: v.next.proposalId ?? undefined });
  };
  const accepted = v.result === 'ACCEPTED';

  return (
    <Popup
      label={v.restaurantName}
      title={<span className="flex flex-wrap items-center gap-2">{v.restaurantName} <Badge tone={visitResultTone(v.result)}>{visitResultLabel(v.result)}</Badge></span>}
      onClose={onClose}
    >
      <div className="card space-y-2 text-sm">
        <p className="text-zinc-600">
          {v.contactName} · <a className="underline" href={`https://wa.me/55${v.phone.replace(/^55/, '')}`} target="_blank" rel="noreferrer">{v.phone}</a>
          {v.city ? ` · ${v.city}` : ''}
        </p>
        <p className="text-zinc-500">Visita em {brDateTime(v.visitedAt)} · responsável {v.seller.name}</p>
        {v.returnAt && <p className="text-amber-700">Próximo retorno: {brDateTime(v.returnAt)}</p>}
        {v.notes && <p className="whitespace-pre-line rounded-lg bg-zinc-50 p-2 text-zinc-700"><span className="label">Observações (interno)</span>{v.notes}</p>}
        <p>
          Cliente: {v.lead ? <button className="underline" onClick={() => go({ aba: 'leads', lead: v.lead!.id })}>{v.lead.restaurantName}</button> : <span className="text-zinc-500">ainda sem cadastro (vincula ao gerar a proposta)</span>}
          {v.lead && <> · <Badge tone={STATUS[v.lead.status].tone}>{STATUS[v.lead.status].label}</Badge></>}
        </p>
        {v.commercial && <p>Situação comercial: <Badge tone={v.commercial.tone}>{v.commercial.label}</Badge></p>}
        {accepted && v.next.action !== 'DONE' && (
          <p className="rounded-lg bg-emerald-50 p-2 text-emerald-800">
            Cliente fechou com o Restora360{v.acceptedAt ? ` em ${brDateTime(v.acceptedAt)}` : ''}.{' '}
            {v.next.action === 'GENERATE' ? 'Falta gerar a proposta.' : v.next.action === 'PAY' ? 'Falta gerar a cobrança.' : v.next.action === 'TRACK' ? 'Cobrança aguardando pagamento.' : 'Falta assinar o contrato.'}
          </p>
        )}
        <div className="flex flex-wrap gap-2 pt-1">
          <button className="btn-primary" onClick={action}>{NEXT_LABEL[v.next.action]}</button>
          <button className="btn-ghost" onClick={() => onEdit(v)}>Editar resultado e observações</button>
        </div>
      </div>

      {v.proposals.length > 0 && (
        <div className="card space-y-2 text-sm">
          <h3 className="font-semibold">Propostas desta visita</h3>
          {v.proposals.map((p) => (
            <button key={p.id} onClick={() => go({ aba: 'proposta', visita: v.id, proposta: p.id })} className={`flex w-full flex-wrap items-center justify-between gap-2 rounded border border-zinc-200 p-2 text-left ${p.status === 'CANCELLED' ? 'opacity-50' : ''}`}>
              <span>{p.planName ?? 'Módulos avulsos'} · {brDateTime(p.createdAt)} · origem {ORIGIN_LABEL[p.origin]}</span>
              <Badge tone={p.status === 'PAID' ? 'green' : p.status === 'CANCELLED' ? 'red' : 'amber'}>{PROPOSAL_STATUS[p.status]}</Badge>
            </button>
          ))}
        </div>
      )}

      <div className="card space-y-2 text-sm">
        <h3 className="font-semibold">Histórico de alterações</h3>
        <ul className="space-y-1">
          {v.history.map((h, i) => (
            <li key={i} className="text-zinc-600">
              {brDateTime(h.at)} · {h.by ?? 'sistema'}:{' '}
              {h.action === 'sales.visit_create'
                ? `registrou (${visitResultLabel(h.after?.result ?? '')})`
                : h.before?.result !== h.after?.result
                  ? `mudou de ${visitResultLabel(h.before?.result ?? '')} para ${visitResultLabel(h.after?.result ?? '')}`
                  : 'editou os dados ou observações'}
            </li>
          ))}
        </ul>
      </div>

      {v.otherVisits.length > 0 && (
        <div className="card space-y-2 text-sm">
          <h3 className="font-semibold">Outras visitas a este cliente</h3>
          {v.otherVisits.map((o) => (
            <button key={o.id} onClick={() => go({ aba: 'visitas', visita: o.id })} className="block w-full rounded border border-zinc-200 p-2 text-left">
              <span className="flex items-center justify-between gap-2">
                <span>{brDateTime(o.visitedAt)} · {o.seller.name}</span>
                <Badge tone={visitResultTone(o.result)}>{visitResultLabel(o.result)}</Badge>
              </span>
              {o.notes && <span className="mt-1 block truncate text-xs text-zinc-500">{o.notes}</span>}
            </button>
          ))}
        </div>
      )}
    </Popup>
  );
}

function VisitForm({ visit, isAdmin, sellers, onCancel, onSaved }: {
  visit: VisitDetail | null;
  isAdmin: boolean;
  sellers: { id: string; name: string }[];
  onCancel: () => void;
  onSaved: (v: VisitDetail) => void;
}) {
  const [form, setForm] = useState({
    restaurantName: visit?.restaurantName ?? '',
    contactName: visit?.contactName ?? '',
    phone: visit?.phone ?? '',
    city: visit?.city ?? '',
    visitedAt: visit ? toLocalInput(visit.visitedAt) : nowLocal(),
    result: (visit?.result ?? '') as VisitResultCode | '',
    notes: visit?.notes ?? '',
    returnAt: toLocalInput(visit?.returnAt),
    sellerId: visit?.seller.id ?? '',
  });
  const [lead, setLead] = useState<LeadLite | null>(visit?.lead ? { ...visit.lead, contactName: visit.contactName, phone: visit.phone, city: visit.city } : null);
  const [matches, setMatches] = useState<LeadLite[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  // Sugere o lead existente pelo WhatsApp ou nome (vincular é opcional).
  useEffect(() => {
    if (lead) return;
    const phone = form.phone.replace(/\D/g, '');
    const name = form.restaurantName.trim();
    if (phone.length < 8 && name.length < 3) { setMatches([]); return; }
    const t = setTimeout(() => {
      void api<LeadLite[]>(`/sales/leads/match?${new URLSearchParams({ phone, name })}`).then(setMatches).catch(() => setMatches([]));
    }, 350);
    return () => clearTimeout(t);
  }, [form.phone, form.restaurantName, lead]);

  const needsNotes = VISIT_NEEDS_NOTES.includes(form.result as VisitResultCode);
  const meaning = VISIT_RESULTS.find((r) => r.code === form.result)?.meaning;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const local = visitFormError({ result: form.result, notes: form.notes, returnAt: fromLocalInput(form.returnAt) });
    if (local) { setError(local); return; }
    setSaving(true);
    setError(null);
    try {
      const body = {
        restaurantName: form.restaurantName, contactName: form.contactName, phone: form.phone, city: form.city || undefined,
        visitedAt: fromLocalInput(form.visitedAt), result: form.result, notes: form.notes || undefined,
        returnAt: fromLocalInput(form.returnAt), leadId: lead?.id ?? null,
        ...(isAdmin && form.sellerId ? { sellerId: form.sellerId } : {}),
      };
      const saved = visit
        ? await api<VisitDetail>(`/sales/visits/${visit.id}`, { method: 'PUT', body })
        : await api<VisitDetail>('/sales/visits', { method: 'POST', body });
      onSaved(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Popup title={visit ? 'Editar visita' : 'Registrar visita'} subtitle={visit?.restaurantName} onClose={onCancel}>
    <form onSubmit={save} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label><span className="label">Estabelecimento</span><input className="input" required value={form.restaurantName} onChange={(e) => set({ restaurantName: e.target.value })} /></label>
        <label><span className="label">Nome do contato</span><input className="input" required value={form.contactName} onChange={(e) => set({ contactName: e.target.value })} /></label>
        <label><span className="label">WhatsApp</span><input className="input" inputMode="tel" required placeholder="DDD + número" value={form.phone} onChange={(e) => set({ phone: e.target.value })} /></label>
        <label><span className="label">Cidade</span><CityField label="Cidade" value={form.city} onChange={(city) => set({ city })} /></label>
        <label><span className="label">Data e hora da visita</span><input className="input" type="datetime-local" required value={form.visitedAt} onChange={(e) => set({ visitedAt: e.target.value })} /></label>
        {isAdmin ? (
          <label>
            <span className="label">Vendedor responsável</span>
            <select className="input" value={form.sellerId} onChange={(e) => set({ sellerId: e.target.value })}>
              <option value="">Eu mesmo</option>
              {sellers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
        ) : (
          <p className="self-end text-xs text-zinc-500">Responsável: você.</p>
        )}
        <label className="sm:col-span-2 lg:col-span-1">
          <span className="label">Resultado</span>
          <select className="input" required value={form.result} onChange={(e) => set({ result: e.target.value as VisitResultCode })}>
            <option value="">Escolha...</option>
            {VISIT_RESULTS.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
          </select>
          {meaning && <span className="mt-1 block text-xs text-zinc-500">{meaning}</span>}
        </label>
        <label>
          <span className="label">Próximo retorno{form.result === 'RETURN_SCHEDULED' ? ' (obrigatório)' : ' (opcional)'}</span>
          <input className="input" type="datetime-local" required={form.result === 'RETURN_SCHEDULED'} value={form.returnAt} onChange={(e) => set({ returnAt: e.target.value })} />
        </label>
      </div>
      <label className="block">
        <span className="label">Observações{needsNotes ? ' (obrigatório)' : ''}</span>
        <textarea
          className="input"
          rows={3}
          value={form.notes}
          onChange={(e) => set({ notes: e.target.value })}
          placeholder={form.result === 'ACCEPTED' ? 'Condições combinadas (plano, modalidade, desconto) e o próximo passo.' : needsNotes ? 'Motivo da recusa (preço, já usa outro sistema, sócio não quis...).' : 'O que foi conversado, objeções e próximo passo.'}
        />
        <span className="mt-1 block text-xs text-zinc-500">Só a equipe vê. Nunca aparece para o cliente.</span>
      </label>
      <div className="text-sm">
        {lead ? (
          <p>Vinculada ao lead <b>{lead.restaurantName}</b>{!visit?.leadId && <> · <button type="button" className="underline" onClick={() => setLead(null)}>desvincular</button></>}</p>
        ) : matches.length > 0 ? (
          <div className="space-y-1 rounded-lg bg-amber-50 p-2">
            <p className="text-amber-900">Já existe lead parecido. Quer vincular?</p>
            {matches.map((m) => (
              <button type="button" key={m.id} className="btn-ghost mr-2" onClick={() => setLead(m)}>{m.restaurantName} · {m.phone}</button>
            ))}
          </div>
        ) : (
          <p className="text-xs text-zinc-500">Sem lead vinculado: dá para vincular depois, ao gerar a proposta.</p>
        )}
      </div>
      <div className="popup-foot">
        <ErrorBox message={error} />
        <div className="flex flex-wrap gap-2">
          <button className="btn-primary" disabled={saving}>{saving ? 'Salvando...' : 'Salvar visita'}</button>
          <button type="button" className="btn-ghost" onClick={onCancel}>Cancelar</button>
        </div>
      </div>
    </form>
    </Popup>
  );
}
