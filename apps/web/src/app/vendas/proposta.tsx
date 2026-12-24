'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { bpsLabel, commercialStatus, formatBRL, paymentProviderLabel, type PaymentProviderChoice } from '@delivery360/shared';
import { CityField } from '@/components/city-field';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { SegmentField } from '@/components/segment-field';
import { useVisibleTab } from '@/lib/use-visible-tab';
import { api, ApiError } from '@/lib/api';
import { ContractActions } from './contrato-presencial';
import { modeLabel } from './modalidade';
import { emptySelection, Montador, previewOf, proposalBody, Resumo, selectionFromProposal, sellsOnline, type Selection } from './montador';
import { brDateTime, CHARGE_STATUS, newKey, ORIGIN_LABEL, PROPOSAL_STATUS, STATUS, type Catalog, type Lead, type ProposalDetail, type Route, type SalesRules } from './tipos';

type Step = 'pacote' | 'cliente' | 'confirmar' | 'pagamento';
const STEPS: { id: Step; label: string }[] = [
  { id: 'pacote', label: 'Plano e valores' },
  { id: 'cliente', label: 'Cliente' },
  { id: 'confirmar', label: 'Confirmar' },
  { id: 'pagamento', label: 'Assinatura e pagamento' },
];

type LeadLite = Pick<Lead, 'id' | 'restaurantName' | 'contactName' | 'phone' | 'email' | 'segment' | 'city' | 'status'> & { seller?: { name: string } };
interface VisitLite { id: string; restaurantName: string; contactName: string; phone: string; city: string | null; visitedAt: string; leadId: string | null; lead: LeadLite | null }

const emptyNew = { restaurantName: '', segment: '', contactName: '', phone: '', email: '', city: '' };

/**
 * Tela inicial do vendedor: escolher plano e módulos → revisar valores → cliente → confirmar → assinatura e cobrança.
 * Funciona sem cliente escolhido; a seleção fica guardada ao voltar uma etapa.
 */
export function PropostaFlow({ route, go }: { route: Route; go: (r: Route) => void }) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [rules, setRules] = useState<SalesRules | null>(null);
  const [sel, setSel] = useState<Selection>(emptySelection());
  const [step, setStep] = useState<Step>('pacote');
  const stepsRef = useVisibleTab<HTMLOListElement>(step);
  const [lead, setLead] = useState<LeadLite | null>(null);
  const [newLead, setNewLead] = useState(emptyNew);
  const [confirmNew, setConfirmNew] = useState(false);
  const [matches, setMatches] = useState<LeadLite[] | null>(null);
  const [visit, setVisit] = useState<VisitLite | null>(null);
  const [proposal, setProposal] = useState<ProposalDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const requestKey = useRef(newKey());

  const loadCatalog = useCallback(async () => {
    const c = await api<Catalog>('/sales/catalog');
    setCatalog(c);
    return c;
  }, []);

  useEffect(() => {
    void loadCatalog().catch((e) => setError(e instanceof Error ? e.message : 'Erro ao carregar os planos.'));
    void api<SalesRules>('/sales/settings').then((r) => {
      setRules(r);
      setSel((s) => (s.planId || s.mods.length ? s : emptySelection(r)));
    }).catch(() => undefined);
  }, [loadCatalog]);

  // Lead escolhido por link (Leads → "Montar proposta").
  useEffect(() => {
    if (!route.lead || route.proposta) return;
    void api<LeadLite>(`/sales/leads/${route.lead}`).then(setLead).catch((e) => setError(e instanceof Error ? e.message : 'Lead não encontrado.'));
  }, [route.lead, route.proposta]);

  // Conversão de visita: cliente já ligado ou dados da visita para conferir.
  useEffect(() => {
    if (!route.visita) { setVisit(null); return; }
    void api<VisitLite>(`/sales/visits/${route.visita}`).then((v) => {
      setVisit(v);
      if (v.lead) setLead(v.lead);
      else setNewLead({ restaurantName: v.restaurantName, segment: '', contactName: v.contactName, phone: v.phone, email: '', city: v.city ?? '' });
    }).catch((e) => setError(e instanceof Error ? e.message : 'Visita não encontrada.'));
  }, [route.visita]);

  const loadProposal = useCallback(async (id: string) => {
    const p = await api<ProposalDetail>(`/sales/proposals/${id}`);
    setProposal(p);
    return p;
  }, []);

  // Retomar proposta existente: reabre com a seleção anterior.
  useEffect(() => {
    if (!route.proposta) return;
    void loadProposal(route.proposta).then((p) => {
      setLead(p.lead);
      setStep('pagamento');
      setSel(selectionFromProposal(p, catalog));
    }).catch((e) => setError(e instanceof Error ? e.message : 'Proposta não encontrada.'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route.proposta, loadProposal, catalog !== null]);

  // Procura cliente parecido (mesmo WhatsApp ou nome) antes de cadastrar outro.
  useEffect(() => {
    if (lead || step !== 'cliente') return;
    const phone = newLead.phone.replace(/\D/g, '');
    const name = newLead.restaurantName.trim();
    if (phone.length < 8 && name.length < 3) { setMatches(null); return; }
    const t = setTimeout(() => {
      const q = new URLSearchParams({ phone, name });
      void api<LeadLite[]>(`/sales/leads/match?${q}`).then(setMatches).catch(() => setMatches(null));
    }, 350);
    return () => clearTimeout(t);
  }, [newLead.phone, newLead.restaurantName, lead, step]);

  // Abre já com o plano em destaque escolhido: valores e resumo visíveis na primeira tela.
  const preselected = useRef(false);
  useEffect(() => {
    if (!catalog || preselected.current || route.proposta) return;
    preselected.current = true;
    const star = catalog.plans.find((p) => p.active && p.highlight);
    if (star) setSel((s) => (s.planId || s.mods.length ? s : { ...s, planId: star.id }));
  }, [catalog, route.proposta]);

  const preview = previewOf(catalog, sel);
  const annualOver = !!preview && preview.bps > (rules?.annualMaxBps ?? 4000) && preview.mode === 'ANNUAL';
  const canContinue = !!preview && !preview.empty && !annualOver;

  /** Com cardápio digital, o vendedor pergunta por onde o cliente quer receber antes de fechar. */
  const askProvider = sellsOnline(catalog, sel);

  function changeSel(s: Selection) {
    setSel(s);
    requestKey.current = newKey(); // mudou a seleção: é outra confirmação
    setNotice(null);
  }

  const newLeadOk = newLead.restaurantName.trim().length >= 2 && newLead.contactName.trim().length >= 2 && newLead.phone.replace(/\D/g, '').length >= 10;
  const clientOk = !!lead || (newLeadOk && (!matches?.length || confirmNew));

  async function confirm() {
    if (saving || !preview || !clientOk) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const p = await api<{ id: string }>('/sales/proposals', {
        method: 'POST',
        body: {
          ...proposalBody(catalog, sel),
          requestKey: requestKey.current,
          expectedClosingCents: preview.closing,
          ...(visit ? { visitId: visit.id } : {}),
          ...(lead ? { leadId: lead.id } : { lead: { ...newLead, email: newLead.email.trim() || undefined, city: newLead.city.trim() || undefined } }),
        },
      });
      const full = await loadProposal(p.id);
      setLead(full.lead);
      setStep('pagamento');
      go({ aba: 'proposta', proposta: p.id, ...(visit ? { visita: visit.id } : {}) });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && /preços/i.test(e.message)) {
        await loadCatalog().catch(() => undefined);
        setNotice(e.message);
      } else setError(e instanceof Error ? e.message : 'Erro ao gerar a proposta.');
    } finally {
      setSaving(false);
    }
  }

  async function charge() {
    if (saving || !proposal) return;
    setSaving(true);
    setError(null);
    try {
      setProposal(await api<ProposalDetail>(`/sales/proposals/${proposal.id}/charge`, { method: 'POST' }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao gerar a cobrança.');
    } finally {
      setSaving(false);
    }
  }

  function startOver() {
    setProposal(null);
    setLead(null);
    setVisit(null);
    setNewLead(emptyNew);
    setConfirmNew(false);
    setSel(emptySelection(rules));
    requestKey.current = newKey();
    setStep('pacote');
    go({ aba: 'proposta' });
  }

  if (!catalog) return <div className="card">{error ? <ErrorBox message={error} /> : <Spinner label="Carregando planos..." />}</div>;
  const idx = STEPS.findIndex((s) => s.id === step);
  const reachable = (s: Step) => s === 'pacote' || (s === 'cliente' && canContinue) || (s === 'confirmar' && canContinue && clientOk) || (s === 'pagamento' && !!proposal);

  return (
    <div className="space-y-4 pb-24 lg:pb-0">
      {visit && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Proposta da visita a <b>{visit.restaurantName}</b> em {brDateTime(visit.visitedAt)}. A venda fica com origem <b>Visita</b>.
        </div>
      )}
      <ol ref={stepsRef} className="flex gap-1 overflow-x-auto text-xs sm:text-sm" aria-label="Etapas">
        {STEPS.map((s, i) => (
          <li key={s.id} className="flex-1" aria-current={step === s.id ? 'step' : undefined}>
            <button
              type="button"
              disabled={!reachable(s.id)}
              onClick={() => setStep(s.id)}
              className={`w-full whitespace-nowrap rounded-lg border px-2 py-1.5 ${step === s.id ? 'border-zinc-900 bg-zinc-900 text-white' : i < idx ? 'border-zinc-300 bg-white text-zinc-700' : 'border-zinc-200 bg-white text-zinc-400'}`}
            >
              {i + 1}. {s.label}
            </button>
          </li>
        ))}
      </ol>
      <ErrorBox message={error} />
      {notice && <p className="rounded-lg bg-amber-50 p-2 text-sm text-amber-900">{notice}</p>}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="card min-w-0">
          {step === 'pacote' && <Montador catalog={catalog} rules={rules} sel={sel} onChange={changeSel} />}

          {step === 'cliente' && (
            <div className="space-y-4">
              <h3 className="font-semibold">Cliente</h3>
              {lead ? (
                <div className="rounded-xl border border-zinc-200 p-3 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <b>{lead.restaurantName}</b>
                    <Badge tone={STATUS[lead.status].tone}>{STATUS[lead.status].label}</Badge>
                  </div>
                  <p className="text-zinc-600">{lead.contactName} · {lead.phone}{lead.segment ? ` · ${lead.segment}` : ''}{lead.city ? ` · ${lead.city}` : ''}</p>
                  {!(visit?.leadId) && <button className="btn-ghost mt-2" onClick={() => { setLead(null); go({ aba: 'proposta', ...(visit ? { visita: visit.id } : {}) }); }}>Trocar cliente</button>}
                </div>
              ) : (
                <>
                  <p className="text-sm text-zinc-500">Preencha os dados. Se o cliente já estiver cadastrado, ele aparece abaixo para você usar o mesmo.</p>
                  <div className="grid items-start gap-3 sm:grid-cols-2">
                    <input className="input" placeholder="Nome do restaurante" value={newLead.restaurantName} onChange={(e) => { setNewLead({ ...newLead, restaurantName: e.target.value }); setConfirmNew(false); }} />
                    <SegmentField id="proposta-ramo" value={newLead.segment} onChange={(segment) => setNewLead((n) => ({ ...n, segment }))} />
                    <input className="input" placeholder="Nome do contato" value={newLead.contactName} onChange={(e) => setNewLead({ ...newLead, contactName: e.target.value })} />
                    <input className="input" inputMode="tel" placeholder="WhatsApp (DDD + número)" value={newLead.phone} onChange={(e) => { setNewLead({ ...newLead, phone: e.target.value }); setConfirmNew(false); }} />
                    <input className="input" type="email" placeholder="E-mail (opcional)" value={newLead.email} onChange={(e) => setNewLead({ ...newLead, email: e.target.value })} />
                    <CityField label="Cidade" placeholder="Cidade" value={newLead.city} onChange={(city) => setNewLead((l) => ({ ...l, city }))} />
                  </div>
                  {matches && matches.length > 0 && (
                    <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">
                      <p className="font-medium text-amber-900">Encontramos {matches.length === 1 ? 'um cliente parecido' : 'clientes parecidos'}. É algum destes?</p>
                      {matches.map((m) => (
                        <div key={m.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white p-2">
                          <span><b>{m.restaurantName}</b> · {m.contactName} · {m.phone}{m.city ? ` · ${m.city}` : ''} <Badge tone={STATUS[m.status].tone}>{STATUS[m.status].label}</Badge></span>
                          <button className="btn-primary" disabled={m.status === 'WON'} onClick={() => setLead(m)}>{m.status === 'WON' ? 'Já é cliente' : 'Usar este'}</button>
                        </div>
                      ))}
                      <label className="flex items-center gap-2">
                        <input type="checkbox" checked={confirmNew} onChange={(e) => setConfirmNew(e.target.checked)} />
                        Não é nenhum destes: cadastrar como cliente novo
                      </label>
                    </div>
                  )}
                </>
              )}
              <div className="flex flex-wrap gap-2">
                <button className="btn-ghost" onClick={() => setStep('pacote')}>Voltar</button>
                <button className="btn-primary" disabled={!clientOk} onClick={() => setStep('confirmar')}>Revisar e confirmar</button>
              </div>
            </div>
          )}

          {step === 'confirmar' && preview && (
            <div className="space-y-4">
              <h3 className="font-semibold">Confirmar proposta</h3>
              <div className="rounded-xl bg-zinc-50 p-3 text-sm">
                <p><b>{lead?.restaurantName ?? newLead.restaurantName}</b> · {lead?.contactName ?? newLead.contactName} · {lead?.phone ?? newLead.phone}</p>
                <p className="text-zinc-500">{lead ? 'Cliente já cadastrado.' : 'Cliente novo: será cadastrado ao confirmar.'}{visit ? ' Ligado à visita.' : ''}</p>
              </div>
              {askProvider && <ReceiveChoice value={sel.provider} onChange={(provider) => changeSel({ ...sel, provider })} />}
              <Resumo preview={preview} />
              <p className="text-xs text-zinc-500">Os valores são conferidos de novo no servidor. Se algum preço mudou, mostramos o novo total antes de gerar.</p>
              <div className="flex flex-wrap gap-2">
                <button className="btn-ghost" disabled={saving} onClick={() => setStep('cliente')}>Voltar</button>
                <button className="btn-primary" disabled={saving || !canContinue || !clientOk || (askProvider && !sel.provider)} onClick={confirm}>
                  {saving ? 'Gerando...' : notice ? `Confirmar novo total de ${formatBRL(preview.closing)}` : 'Confirmar proposta'}
                </button>
              </div>
            </div>
          )}

          {step === 'pagamento' && proposal && (
            <Pagamento proposal={proposal} saving={saving} onCharge={charge} onReload={() => void loadProposal(proposal.id)} onNew={startOver} onEdit={() => setStep('pacote')} />
          )}
          {step === 'pagamento' && !proposal && <Spinner />}
        </div>

        <aside className="hidden lg:block">
          <div className="card sticky top-4 space-y-3">
            <h3 className="font-semibold">Resumo</h3>
            {preview && <Resumo preview={preview} />}
            {step === 'pacote' && (
              <button className="btn-primary w-full" disabled={!canContinue} onClick={() => setStep('cliente')}>Continuar para cadastro</button>
            )}
          </div>
        </aside>
      </div>

      {/* Celular: total e botão sempre à mão. */}
      {step === 'pacote' && preview && (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-zinc-200 bg-white/95 p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur lg:hidden">
          <div className="mx-auto flex max-w-6xl items-center justify-between gap-3">
            <div className="text-sm">
              <span className="block text-xs text-zinc-500">{preview.empty ? 'Escolha um plano' : preview.mode === 'ANNUAL' ? `Anual à vista · economia ${formatBRL(preview.annual.savingsCents)}` : 'Paga hoje'}</span>
              <b className="text-base">{preview.empty ? '—' : formatBRL(preview.closing)}</b>
            </div>
            <button className="btn-primary" disabled={!canContinue} onClick={() => setStep('cliente')}>Continuar para cadastro</button>
          </div>
        </div>
      )}
    </div>
  );
}

const RECEIVE_OPTIONS: { value: PaymentProviderChoice; title: string; text: string }[] = [
  { value: 'asaas', title: 'Asaas', text: 'Pix e cartão no site, e Pix no caixa. A loja abre uma conta Asaas com o CNPJ dela.' },
  { value: 'mercadopago', title: 'Mercado Pago', text: 'Pix e cartão no site, e Pix no caixa. Bom para quem já tem conta: é só autorizar a conexão.' },
];

/** Pergunta do fechamento: em qual conta o cliente quer receber as vendas online. */
function ReceiveChoice({ value, onChange }: { value: string; onChange: (v: PaymentProviderChoice) => void }) {
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-semibold">Pergunte ao cliente: por onde você quer receber as vendas online?</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {RECEIVE_OPTIONS.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={value === o.value}
            onClick={() => onChange(o.value)}
            className={`rounded-xl border p-3 text-left text-sm ${value === o.value ? 'border-zinc-900 ring-1 ring-zinc-900' : 'border-zinc-200 hover:border-zinc-400'}`}
          >
            <b className="block">{o.title}</b>
            <span className="text-zinc-600">{o.text}</span>
          </button>
        ))}
      </div>
      <p className="mt-2 text-xs text-zinc-500">O dinheiro cai direto na conta do restaurante. Dá para trocar depois.</p>
    </fieldset>
  );
}

function Pagamento({ proposal: p, saving, onCharge, onReload, onNew, onEdit }: {
  proposal: ProposalDetail;
  saving: boolean;
  onCharge: () => void;
  onReload: () => void;
  onNew: () => void;
  onEdit: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const status = commercialStatus(p);
  const charge = p.charges.find((c) => c.status !== 'CANCELLED') ?? null;
  const whats = `https://wa.me/55${p.lead.phone.replace(/^55/, '')}?text=${encodeURIComponent(`Olá, ${p.lead.contactName}! Segue a proposta da Restora360 para o ${p.lead.restaurantName}: ${p.link}`)}`;
  /** Plano grátis: fecha na assinatura, sem cobrança. */
  const free = p.closingCents === 0;
  const open = !['CANCELLED', 'PAID'].includes(p.status);

  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold">{p.lead.restaurantName}</h3>
        <span className="flex gap-1">
          {p.origin && <Badge>{`Origem: ${ORIGIN_LABEL[p.origin]}`}</Badge>}
          <Badge tone={status.tone}>{status.code === 'NONE' ? PROPOSAL_STATUS[p.status] : status.label}</Badge>
        </span>
      </div>
      <p className="text-zinc-600">
        {p.items.map((i) => i.name).join(' + ')} · <b>{free ? 'Grátis, sem mensalidade' : modeLabel(p.billingMode)}</b> ·{' '}
        {free ? 'nada a pagar na assinatura' : p.billingMode === 'ANNUAL' && p.annual
          ? `${formatBRL(p.annual.totalCents)} por 12 meses (${bpsLabel(p.annual.discountBps)} de desconto) · hoje ${formatBRL(p.closingCents)}`
          : `${formatBRL(p.monthlyNetCents)}/mês · hoje ${formatBRL(p.closingCents)}`}
      </p>
      {p.paymentProvider && <p className="text-zinc-600">Vai receber as vendas online pelo <b>{paymentProviderLabel(p.paymentProvider)}</b>.</p>}
      <p className="text-xs text-zinc-500">Proposta de {brDateTime(p.createdAt)}{p.validUntil && open ? `, vale até ${p.validUntil.slice(0, 10).split('-').reverse().join('/')}` : ''}.</p>

      {open && (
        <div className="flex flex-wrap gap-2">
          <a className="btn-ghost" href={whats} target="_blank" rel="noreferrer">Enviar no WhatsApp</a>
          <button className="btn-ghost" onClick={async () => { try { await navigator.clipboard.writeText(p.link); setCopied(true); } catch { window.prompt('Copie o link:', p.link); } }}>{copied ? 'Link copiado!' : 'Copiar link'}</button>
          <a className="btn-ghost" href={p.link} target="_blank" rel="noreferrer">Abrir página do cliente</a>
        </div>
      )}

      {(['SENT', 'SIGNING'].includes(p.status) || p.contract?.provider === 'in_person') && (
        <div className="rounded-xl border border-zinc-200 p-3">
          <b className="mb-1 block">Contrato</b>
          <ContractActions key={p.contract?.signedAt ?? 'pending'} proposalId={p.id} signed={p.contract?.provider === 'in_person'}
            free={free} emailSent={!!p.contract?.emailSentAt} paymentLink={p.link} onSigned={onReload}
            defaults={{ name: p.lead.contactName, email: p.lead.email ?? '', phone: p.lead.phone }} />
        </div>
      )}

      {!free && ['SIGNED', 'PAID'].includes(p.status) && (
        <div className="rounded-xl border border-zinc-200 p-3">
          <b className="mb-1 block">Cobrança</b>
          {charge ? (
            <div className="space-y-2">
              <p>
                {formatBRL(charge.valueCents)} · <b>{CHARGE_STATUS[charge.status] ?? charge.status}</b>
                {charge.paidAt ? ` em ${brDateTime(charge.paidAt)}` : ''}
                {charge.simulated ? ' (simulada, ambiente de teste)' : ''}
              </p>
              <div className="flex flex-wrap gap-2">
                {charge.invoiceUrl && charge.status !== 'PAID' && <a className="btn-primary" href={charge.invoiceUrl} target="_blank" rel="noreferrer">Abrir cobrança</a>}
                {charge.status !== 'PAID' && <button className="btn-ghost" disabled={saving} onClick={onCharge}>{saving ? 'Conferindo...' : 'Atualizar situação'}</button>}
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <p className="text-zinc-600">Contrato assinado. Gere a cobrança (uma só por proposta) ou envie o link para o cliente pagar por Pix ou cartão.</p>
              <button className="btn-primary" disabled={saving} onClick={onCharge}>{saving ? 'Gerando...' : 'Gerar cobrança'}</button>
            </div>
          )}
        </div>
      )}

      {p.status === 'PAID' && <p className="rounded bg-emerald-50 p-2 text-emerald-800">{free ? 'Contrato assinado!' : 'Pago!'} Negócio ganho. O restaurante foi criado aguardando implantação.</p>}

      <div className="flex flex-wrap gap-2 border-t border-zinc-100 pt-3">
        {['SENT', 'DRAFT'].includes(p.status) && <button className="btn-ghost" onClick={onEdit}>Mudar plano ou valores</button>}
        <button className="btn-ghost" onClick={onNew}>Nova proposta</button>
      </div>
    </div>
  );
}
