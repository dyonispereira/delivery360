'use client';

import { useEffect, useState } from 'react';
import { ErrorBox, Spinner, Toggle } from '@/components/ui';
import { api } from '@/lib/api';

type Kind = 'WINBACK' | 'BIRTHDAY' | 'FEEDBACK';
interface Automation {
  kind: Kind;
  enabled: boolean;
  message: string;
  couponCode: string | null;
  days: number;
  delayMinutes: number;
  sent30d: number;
}
interface Campaign {
  id: string;
  name: string;
  message: string;
  audience: 'ALL' | 'ACTIVE' | 'INACTIVE';
  days: number;
  couponCode: string | null;
  status: 'DRAFT' | 'SENDING' | 'DONE' | 'CANCELLED';
  total: number;
  sent: number;
  failed: number;
  pending: number;
  skipped: number;
  createdAt: string;
}
interface Preview {
  count: number;
  sample: string;
  minutes: number;
  dailyLimit: number;
}
interface CouponRow {
  code: string;
  active: boolean;
  fundedBy: string;
}

const KIND_INFO: Record<Kind, { title: string; help: string }> = {
  WINBACK: { title: 'Cliente sumido', help: 'Vai uma vez para quem não pede há alguns dias. Um cupom ajuda a voltar.' },
  BIRTHDAY: { title: 'Aniversário', help: 'Vai às 9h do dia para quem informou o aniversário e autorizou ofertas. 29/02 recebe em 28/02 nos anos sem 29.' },
  FEEDBACK: { title: 'Pedir avaliação', help: 'Depois que o pedido foi entregue ou retirado, pede a nota com o link do pedido.' },
};
const AUDIENCE_LABEL = { ALL: 'Todos os clientes', ACTIVE: 'Quem pediu nos últimos dias', INACTIVE: 'Quem não pede há alguns dias' };
const STATUS_LABEL = { DRAFT: 'Rascunho', SENDING: 'Enviando', DONE: 'Enviada', CANCELLED: 'Parada' };
const VARS = ['{nome}', '{loja}', '{link}', '{cupom}'];

function CouponSelect({ id, value, coupons, disabled, onChange }: { id: string; value: string | null; coupons: CouponRow[]; disabled?: boolean; onChange: (v: string | null) => void }) {
  return (
    <select id={id} className="input" disabled={disabled} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">Sem cupom</option>
      {coupons.map((c) => (
        <option key={c.code} value={c.code}>{c.code}</option>
      ))}
    </select>
  );
}

function AutomationCard({ initial, coupons, onError }: { initial: Automation; coupons: CouponRow[]; onError: (m: string | null) => void }) {
  const [a, setA] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const info = KIND_INFO[a.kind];
  const set = (patch: Partial<Automation>) => {
    setA({ ...a, ...patch });
    setSaved(false);
  };

  async function save(next = a) {
    if (saving) return;
    setSaving(true);
    onError(null);
    try {
      const body = { enabled: next.enabled, message: next.message, couponCode: next.couponCode, ...(next.kind === 'WINBACK' ? { days: next.days } : {}), ...(next.kind === 'FEEDBACK' ? { delayMinutes: next.delayMinutes } : {}) };
      setA(await api<Automation>(`/cardapio/whatsapp/marketing/automations/${next.kind}`, { method: 'PUT', tenant: true, body }));
      setSaved(true);
    } catch (e) {
      onError((e as Error).message);
      setA({ ...next, enabled: a.enabled });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3 rounded-xl border border-zinc-200 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-medium">{info.title}</h3>
          <p className="text-xs text-zinc-500">{info.help}</p>
        </div>
        <Toggle checked={a.enabled} disabled={saving} onChange={(v) => void save({ ...a, enabled: v })} />
      </div>
      <textarea className="input min-h-36 text-sm" rows={6} aria-label={`Mensagem: ${info.title}`} value={a.message} onChange={(e) => set({ message: e.target.value })} />
      <div className="grid gap-2 sm:grid-cols-2">
        {a.kind !== 'FEEDBACK' && (
          <div>
            <label className="label" htmlFor={`au-cp-${a.kind}`}>Cupom ({'{cupom}'})</label>
            <CouponSelect id={`au-cp-${a.kind}`} value={a.couponCode} coupons={coupons} onChange={(v) => set({ couponCode: v })} />
          </div>
        )}
        {a.kind === 'WINBACK' && (
          <div>
            <label className="label" htmlFor="au-days">Sem pedir há (dias)</label>
            <input id="au-days" className="input" type="number" min={7} max={180} value={a.days} onChange={(e) => set({ days: Number(e.target.value) })} />
          </div>
        )}
        {a.kind === 'FEEDBACK' && (
          <div>
            <label className="label" htmlFor="au-delay">Quanto tempo depois</label>
            <select id="au-delay" className="input" value={a.delayMinutes} onChange={(e) => set({ delayMinutes: Number(e.target.value) })}>
              {[30, 60, 120, 240].map((m) => (
                <option key={m} value={m}>{m < 60 ? `${m} minutos` : `${m / 60} hora${m > 60 ? 's' : ''}`}</option>
              ))}
            </select>
          </div>
        )}
      </div>
      <div className="flex items-center gap-3 text-sm">
        <button type="button" className="btn-ghost" disabled={saving} onClick={() => void save()}>{saving ? 'Salvando...' : 'Salvar texto'}</button>
        {saved && <span className="text-emerald-700">Salvo.</span>}
        <span className="ml-auto text-xs text-zinc-500">{a.sent30d} enviadas em 30 dias</span>
      </div>
    </div>
  );
}

/** WhatsApp marketing: mensagens automáticas e campanhas pelo número da loja. */
function Stat({ label, value, tone = 'text-zinc-900', hint }: { label: string; value: number; tone?: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-zinc-200 p-3">
      <p className={`text-2xl font-bold ${tone}`}>{value}</p>
      <p className="text-xs text-zinc-500">
        {label}
        {hint && <span className="block">{hint}</span>}
      </p>
    </div>
  );
}

export function MarketingPanel() {
  const [connected, setConnected] = useState<boolean | null>(null);
  const [autos, setAutos] = useState<Automation[] | null>(null);
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [coupons, setCoupons] = useState<CouponRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ name: '', audience: 'ALL' as Campaign['audience'], days: 30, message: 'Oi, {nome}! Hoje tem novidade na {loja}. Peça aqui: {link}', couponCode: null as string | null });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [consent, setConsent] = useState<{ granted: number; revoked: number; unknown: number; birthdaysThisMonth: number; fromInvite: number } | null>(null);

  const loadCampaigns = () => api<Campaign[]>('/cardapio/whatsapp/marketing/campaigns', { tenant: true }).then(setCampaigns);
  useEffect(() => {
    api<{ connected: boolean }>('/cardapio/whatsapp', { tenant: true }).then((s) => setConnected(s.connected)).catch(() => setConnected(false));
    api<Automation[]>('/cardapio/whatsapp/marketing/automations', { tenant: true }).then(setAutos).catch((e) => setError(e.message));
    api<CouponRow[]>('/cardapio/coupons', { tenant: true }).then((c) => setCoupons(c.filter((x) => x.active && x.fundedBy === 'RESTAURANT'))).catch(() => undefined);
    void loadCampaigns().catch((e) => setError(e.message));
    api<NonNullable<typeof consent>>('/cardapio/whatsapp/marketing/consent', { tenant: true }).then(setConsent).catch(() => undefined);
  }, []);
  // Enquanto tem campanha enviando, atualiza os números.
  useEffect(() => {
    if (!campaigns.some((c) => c.status === 'SENDING')) return;
    const t = setInterval(() => void loadCampaigns().catch(() => undefined), 15_000);
    return () => clearInterval(t);
  }, [campaigns]);

  if (!autos) return error ? <ErrorBox message={error} /> : <Spinner />;
  const setF = (patch: Partial<typeof form>) => {
    setForm({ ...form, ...patch });
    setPreview(null);
  };

  async function showPreview() {
    setError(null);
    setBusy(true);
    try {
      const { message, audience, days, couponCode } = form;
      setPreview(await api<Preview>('/cardapio/whatsapp/marketing/preview', { method: 'POST', tenant: true, body: { message, audience, days, couponCode } }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    if (busy || !preview) return;
    if (!window.confirm(`Enviar para ${preview.count} cliente${preview.count === 1 ? '' : 's'}? Depois de começar, dá para parar, mas não dá para desfazer o que já saiu.`)) return;
    setError(null);
    setBusy(true);
    try {
      const c = await api<Campaign>('/cardapio/whatsapp/marketing/campaigns', { method: 'POST', tenant: true, body: form });
      await api(`/cardapio/whatsapp/marketing/campaigns/${c.id}/send`, { method: 'POST', tenant: true });
      await loadCampaigns();
      setPreview(null);
      setF({ name: '' });
    } catch (e) {
      setError((e as Error).message);
      await loadCampaigns().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  async function stop(id: string) {
    setError(null);
    try {
      await api(`/cardapio/whatsapp/marketing/campaigns/${id}/cancel`, { method: 'POST', tenant: true });
      await loadCampaigns();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <div className="space-y-5">
      {connected === false && (
        <div className="card border-amber-300 bg-amber-50 text-sm text-amber-900">
          Conecte o WhatsApp da loja em <b>Loja online</b> (QR Code) para as mensagens saírem. Você já pode deixar tudo pronto aqui.
        </div>
      )}
      <ErrorBox message={error} />

      {consent && (
        <section className="card space-y-3" aria-label="Clientes que autorizaram ofertas">
          <div>
            <h2 className="font-semibold">Quem recebe as ofertas</h2>
            <p className="text-sm text-zinc-500">
              Campanhas, aniversário e cliente sumido vão só para quem marcou &quot;Quero receber ofertas&quot; no cardápio. Os avisos do pedido continuam para todos.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Autorizaram" value={consent.granted} tone="text-emerald-700" />
            <Stat label="Ainda não escolheram" value={consent.unknown} />
            <Stat label="Não querem receber" value={consent.revoked} />
            <Stat label="Aniversariantes do mês" value={consent.birthdaysThisMonth} hint="que autorizaram" />
          </div>
          {consent.fromInvite > 0 && <p className="text-xs text-zinc-500">{consent.fromInvite} se cadastraram pelo convite do cardápio, sem pedido.</p>}
        </section>
      )}

      <section className="card space-y-4">
        <div>
          <h2 className="font-semibold">Mensagens automáticas</h2>
          <p className="text-sm text-zinc-500">Ligue e esqueça: saem sozinhas pelo WhatsApp da loja. Use {VARS.join(', ')} no texto.</p>
        </div>
        <div className="grid gap-4 lg:grid-cols-3">
          {autos.map((a) => (
            <AutomationCard key={a.kind} initial={a} coupons={coupons} onError={setError} />
          ))}
        </div>
      </section>

      <section className="card space-y-4">
        <div>
          <h2 className="font-semibold">Nova campanha</h2>
          <p className="text-sm text-zinc-500">Uma mensagem para a sua base de clientes. Ex.: promoção do fim de semana, prato novo, rodízio.</p>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className="label" htmlFor="cp-name">Nome (só para você)</label>
            <input id="cp-name" className="input" placeholder="Promoção de sexta" value={form.name} onChange={(e) => setF({ name: e.target.value })} />
          </div>
          <div>
            <label className="label" htmlFor="cp-aud">Para quem</label>
            <select id="cp-aud" className="input" value={form.audience} onChange={(e) => setF({ audience: e.target.value as Campaign['audience'] })}>
              {(Object.keys(AUDIENCE_LABEL) as Campaign['audience'][]).map((k) => (
                <option key={k} value={k}>{AUDIENCE_LABEL[k]}</option>
              ))}
            </select>
          </div>
          {form.audience !== 'ALL' ? (
            <div>
              <label className="label" htmlFor="cp-days">Dias</label>
              <input id="cp-days" className="input" type="number" min={1} max={365} value={form.days} onChange={(e) => setF({ days: Number(e.target.value) })} />
            </div>
          ) : (
            <div>
              <label className="label" htmlFor="cp-coupon">Cupom</label>
              <CouponSelect id="cp-coupon" value={form.couponCode} coupons={coupons} onChange={(v) => setF({ couponCode: v })} />
            </div>
          )}
        </div>
        {form.audience !== 'ALL' && (
          <div className="sm:w-1/3">
            <label className="label" htmlFor="cp-coupon2">Cupom</label>
            <CouponSelect id="cp-coupon2" value={form.couponCode} coupons={coupons} onChange={(v) => setF({ couponCode: v })} />
          </div>
        )}
        <div>
          <label className="label" htmlFor="cp-msg">Mensagem</label>
          <textarea id="cp-msg" className="input min-h-28" value={form.message} onChange={(e) => setF({ message: e.target.value })} />
          <div className="mt-1 flex flex-wrap gap-1">
            {VARS.map((v) => (
              <button key={v} type="button" className="rounded-md bg-zinc-100 px-2 py-0.5 text-xs text-zinc-700" onClick={() => setF({ message: `${form.message} ${v}` })}>
                + {v}
              </button>
            ))}
          </div>
        </div>
        {preview && (
          <div className="space-y-2 rounded-xl bg-emerald-50 p-3 text-sm">
            <p className="font-medium text-emerald-900">
              Vai para {preview.count} cliente{preview.count === 1 ? '' : 's'} · {preview.count > preview.dailyLimit ? `leva cerca de ${Math.ceil(preview.count / preview.dailyLimit)} dias` : `leva cerca de ${preview.minutes} minuto${preview.minutes === 1 ? '' : 's'}`} (no máximo {preview.dailyLimit} por dia, das 9h às 21h)
            </p>
            <p className="whitespace-pre-wrap rounded-lg bg-white p-3 text-zinc-800 shadow-sm">{preview.sample}</p>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn-ghost" disabled={busy || form.message.trim().length < 5} onClick={() => void showPreview()}>Ver prévia</button>
          <button type="button" className="btn-primary" disabled={busy || !preview || !preview.count || form.name.trim().length < 2} onClick={() => void send()}>
            {busy ? 'Enviando...' : 'Enviar campanha'}
          </button>
        </div>
        <p className="text-xs text-zinc-500">
          Para o WhatsApp não bloquear o número da loja: as mensagens saem uma a uma (20 a 40 segundos entre elas), só das 9h às 21h, no máximo
          {' '}{preview?.dailyLimit ?? 250} por dia, só para quem pediu no último ano, e cada uma tem o link &quot;Não quer mais receber?&quot;.
        </p>
      </section>

      {campaigns.length > 0 && (
        <section className="card space-y-3">
          <h2 className="font-semibold">Campanhas enviadas</h2>
          <ul className="divide-y divide-zinc-100 text-sm">
            {campaigns.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-3 py-2">
                <span className="min-w-40 flex-1">
                  <span className="font-medium">{c.name}</span>
                  <span className="block text-xs text-zinc-500">{AUDIENCE_LABEL[c.audience]}{c.audience !== 'ALL' ? ` (${c.days} dias)` : ''}{c.couponCode ? ` · cupom ${c.couponCode}` : ''}</span>
                </span>
                <span className="text-xs text-zinc-600">{STATUS_LABEL[c.status]}</span>
                <span className="text-xs text-zinc-600">{c.sent} de {c.total} enviadas{c.failed ? ` · ${c.failed} com erro` : ''}{c.skipped ? ` · ${c.skipped} não enviada${c.skipped === 1 ? '' : 's'}` : ''}</span>
                {c.status === 'SENDING' && <button type="button" className="text-xs text-red-600 hover:underline" onClick={() => void stop(c.id)}>Parar</button>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
