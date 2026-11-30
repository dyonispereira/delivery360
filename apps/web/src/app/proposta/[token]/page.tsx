'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { formatBRL } from '@delivery360/shared';
import { ErrorBox, Spinner } from '@/components/ui';
import { Wordmark } from '@/components/icons';
import { CardFields, cardError, cardPayload, emptyCard, type CardState } from '@/components/card-form';
import { api } from '@/lib/api';

interface View {
  restaurantName: string;
  seller: string;
  status: 'DRAFT' | 'SENT' | 'SIGNING' | 'SIGNED' | 'PAID' | 'CANCELLED';
  expired: boolean;
  validUntil: string | null;
  items: { kind: 'plan' | 'module'; name: string; monthlyCents: number; setupCents: number }[];
  monthlyCents: number;
  setupCents: number;
  discountMonthlyCents: number;
  discountSetupCents: number;
  closingCents: number;
  customer: Record<string, string | null>;
  contract: { status: string; signUrl: string | null; simulated: boolean } | null;
  charge: { status: string; valueCents: number; simulated: boolean } | null;
}

const digits = (s: string) => s.replace(/\D/g, '');
const STEPS = ['Proposta', 'Contrato', 'Pagamento', 'Pronto'];

/** Página que o vendedor manda ao cliente: confere o pacote, assina o contrato e paga (Pix ou cartão). */
export default function PropostaPage() {
  const { token } = useParams<{ token: string }>();
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ legalName: '', cnpj: '', responsibleName: '', responsibleCpf: '', responsibleEmail: '', responsiblePhone: '', address: '', password: '' });
  const [pix, setPix] = useState<{ qrCode?: string; copyPaste?: string; simulated?: boolean } | null>(null);
  const [payWith, setPayWith] = useState<'pix' | 'card'>('pix');
  const [card, setCard] = useState<CardState>(emptyCard());
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      const v = await api<View>(`/public/sales/proposals/${token}`);
      setView(v);
      setForm((f) => ({
        ...f,
        legalName: f.legalName || v.customer.legalName || '',
        cnpj: f.cnpj || v.customer.cnpj || '',
        responsibleName: f.responsibleName || v.customer.responsibleName || '',
        responsibleCpf: f.responsibleCpf || v.customer.responsibleCpf || '',
        responsibleEmail: f.responsibleEmail || v.customer.responsibleEmail || '',
        responsiblePhone: f.responsiblePhone || v.customer.responsiblePhone || '',
        address: f.address || v.customer.address || '',
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Proposta não encontrada.');
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  // Esperando assinatura ou Pix: confere sozinho a cada 8 segundos.
  useEffect(() => {
    if (!view || !['SIGNING', 'SIGNED'].includes(view.status) || view.contract?.status === 'EDIT') return;
    const t = setInterval(() => {
      void api<View>(`/public/sales/proposals/${token}/check`, { method: 'POST' }).then(setView).catch(() => undefined);
    }, 8000);
    return () => clearInterval(t);
  }, [view, token]);

  useEffect(() => {
    if (view?.status !== 'SIGNED' || pix) return;
    void api<{ paid: boolean; qrCode?: string; copyPaste?: string; simulated?: boolean }>(`/public/sales/proposals/${token}/pix`)
      .then((r) => (r.paid ? load() : setPix(r)))
      .catch((e) => setError(e instanceof Error ? e.message : 'Erro ao gerar o Pix.'));
  }, [view, pix, token, load]);

  async function run(fn: () => Promise<View>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setView(await fn());
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Algo deu errado. Tente de novo.');
    } finally {
      setBusy(false);
    }
  }

  const sign = (e: React.FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const v = await api<View>(`/public/sales/proposals/${token}/sign`, {
        method: 'POST',
        body: { ...form, cnpj: digits(form.cnpj), responsibleCpf: digits(form.responsibleCpf), responsiblePhone: digits(form.responsiblePhone) },
      });
      if (v.contract?.signUrl) window.open(v.contract.signUrl, '_blank', 'noopener');
      return v;
    });
  };

  const payCard = () => {
    const err = cardError(card);
    if (err) return setError(err);
    const c = cardPayload(card);
    void run(() =>
      api<View>(`/public/sales/proposals/${token}/pay-card`, {
        method: 'POST',
        body: { card: { holderName: c.holderName, number: c.number, expiryMonth: c.expiryMonth, expiryYear: c.expiryYear, ccv: c.ccv }, postalCode: c.postalCode, addressNumber: c.addressNumber },
      }),
    );
  };

  if (!view) return <div className="mx-auto max-w-lg p-6">{error ? <ErrorBox message={error} /> : <Spinner />}</div>;

  const step = view.status === 'PAID' ? 3 : view.status === 'SIGNED' ? 2 : view.status === 'SIGNING' ? 1 : 0;
  const monthlyNet = Math.max(0, view.monthlyCents - view.discountMonthlyCents);
  const setupNet = Math.max(0, view.setupCents - view.discountSetupCents);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  return (
    <div className="min-h-screen bg-zinc-50">
      <header className="border-b border-zinc-200 bg-white px-4 py-3">
        <div className="mx-auto flex max-w-2xl items-center justify-between">
          <Wordmark />
          <span className="text-xs text-zinc-500">Vendedor: {view.seller}</span>
        </div>
      </header>
      <main className="mx-auto max-w-2xl space-y-4 p-4">
        <ol className="flex gap-2 text-xs">
          {STEPS.map((s, i) => (
            <li key={s} className={`flex-1 truncate rounded-full px-1 py-1 text-center ${i <= step ? 'bg-zinc-900 text-white' : 'bg-zinc-200 text-zinc-500'}`}>{i + 1}. {s}</li>
          ))}
        </ol>

        <section className="card space-y-2">
          <h1 className="text-xl font-semibold">Proposta para {view.restaurantName}</h1>
          <ul className="divide-y divide-zinc-100 text-sm">
            {view.items.map((i) => (
              <li key={i.name} className="flex justify-between py-1.5">
                <span>{i.kind === 'plan' ? 'Plano' : 'Módulo'} <b>{i.name}</b></span>
                <span>{formatBRL(i.monthlyCents)}/mês{i.setupCents ? ` + ${formatBRL(i.setupCents)}` : ''}</span>
              </li>
            ))}
          </ul>
          <div className="space-y-1 rounded bg-zinc-50 p-3 text-sm">
            {view.discountMonthlyCents > 0 && <div className="flex justify-between text-green-700"><span>Desconto na mensalidade</span><span>− {formatBRL(view.discountMonthlyCents)}</span></div>}
            {view.discountSetupCents > 0 && <div className="flex justify-between text-green-700"><span>Desconto na implantação</span><span>− {formatBRL(view.discountSetupCents)}</span></div>}
            <div className="flex justify-between"><span>Mensalidade</span><b>{formatBRL(monthlyNet)}</b></div>
            <div className="flex justify-between"><span>Implantação (uma vez)</span><b>{formatBRL(setupNet)}</b></div>
            <div className="flex justify-between border-t border-zinc-200 pt-1 text-base"><span>Hoje você paga</span><b>{formatBRL(view.closingCents)}</b></div>
            <p className="text-xs text-zinc-500">Implantação + 1ª mensalidade. As próximas mensalidades vêm na fatura mensal da Restora360.</p>
          </div>
        </section>

        <ErrorBox message={error} />

        {view.expired && view.status === 'SENT' ? (
          <section className="card text-sm">Esta proposta venceu. Fale com {view.seller} para receber uma nova.</section>
        ) : view.status === 'SENT' || (view.status === 'SIGNING' && view.contract?.status !== 'PENDING') ? (
          <form onSubmit={sign} className="card grid gap-3 sm:grid-cols-2">
            <h2 className="font-semibold sm:col-span-2">Seus dados para o contrato</h2>
            {view.contract?.status === 'REFUSED' && <p className="text-sm text-red-600 sm:col-span-2">O contrato anterior foi recusado. Confira os dados e envie de novo.</p>}
            <label className="sm:col-span-2"><span className="label">Razão social</span><input className="input" required value={form.legalName} onChange={set('legalName')} /></label>
            <label><span className="label">CNPJ</span><input className="input" required inputMode="numeric" value={form.cnpj} onChange={set('cnpj')} /></label>
            <label><span className="label">Endereço</span><input className="input" required value={form.address} onChange={set('address')} /></label>
            <label><span className="label">Responsável (quem assina)</span><input className="input" required value={form.responsibleName} onChange={set('responsibleName')} /></label>
            <label><span className="label">CPF do responsável</span><input className="input" required inputMode="numeric" value={form.responsibleCpf} onChange={set('responsibleCpf')} /></label>
            <label><span className="label">E-mail (será o seu login)</span><input className="input" type="email" required value={form.responsibleEmail} onChange={set('responsibleEmail')} /></label>
            <label><span className="label">WhatsApp</span><input className="input" required inputMode="tel" value={form.responsiblePhone} onChange={set('responsiblePhone')} /></label>
            <label className="sm:col-span-2"><span className="label">Crie uma senha para acessar o sistema (mín. 8)</span><input className="input" type="password" required minLength={8} autoComplete="new-password" value={form.password} onChange={set('password')} /></label>
            <button className="btn-primary sm:col-span-2" disabled={busy}>{busy ? 'Gerando contrato...' : 'Gerar contrato e assinar'}</button>
            <p className="text-xs text-zinc-500 sm:col-span-2">A assinatura é digital, pela Autentique, com validade jurídica. O link também chega no seu e-mail.</p>
          </form>
        ) : view.status === 'SIGNING' ? (
          <section className="card space-y-3 text-sm">
            <h2 className="font-semibold">Falta assinar o contrato</h2>
            <p>Enviamos o contrato para {form.responsibleEmail || 'o seu e-mail'}. Assim que você assinar, esta página libera o pagamento sozinha.</p>
            {view.contract?.signUrl && <a className="btn-primary inline-block" href={view.contract.signUrl} target="_blank" rel="noreferrer">Abrir contrato para assinar</a>}
            {view.contract?.simulated && (
              <button className="btn-primary" disabled={busy} onClick={() => run(() => api<View>(`/public/sales/proposals/${token}/fake-sign`, { method: 'POST' }))}>
                Assinar (simulado, só em teste)
              </button>
            )}
            <button className="btn-ghost" disabled={busy} onClick={() => setView({ ...view, contract: view.contract ? { ...view.contract, status: 'EDIT' } : null })}>Corrigir meus dados</button>
          </section>
        ) : view.status === 'SIGNED' ? (
          <section className="card space-y-3">
            <h2 className="font-semibold">Contrato assinado! Agora o pagamento de {formatBRL(view.closingCents)}</h2>
            <div className="flex gap-2">
              <button className={payWith === 'pix' ? 'btn-primary' : 'btn-ghost'} onClick={() => setPayWith('pix')}>Pix</button>
              <button className={payWith === 'card' ? 'btn-primary' : 'btn-ghost'} onClick={() => setPayWith('card')}>Cartão de crédito</button>
            </div>
            {pix?.simulated || view.charge?.simulated ? (
              <button className="btn-primary" disabled={busy} onClick={() => run(() => api<View>(`/public/sales/proposals/${token}/fake-pay`, { method: 'POST' }))}>
                Pagar (simulado, só em teste)
              </button>
            ) : payWith === 'pix' ? (
              pix ? (
                <div className="space-y-2 text-sm">
                  <p>Aponte a câmera do app do banco para o QR Code ou use o Pix copia e cola. A confirmação aparece aqui sozinha.</p>
                  {pix.qrCode && <img alt="QR Code do Pix" className="mx-auto h-56 w-56" src={`data:image/png;base64,${pix.qrCode}`} />}
                  <textarea readOnly className="input font-mono text-xs" rows={3} value={pix.copyPaste ?? ''} />
                  <button
                    className="btn-primary w-full"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(pix.copyPaste ?? '');
                        setCopied(true);
                      } catch {
                        /* copie à mão */
                      }
                    }}
                  >
                    {copied ? 'Código copiado!' : 'Copiar código Pix'}
                  </button>
                </div>
              ) : (
                <Spinner label="Gerando o Pix..." />
              )
            ) : (
              <div className="space-y-3">
                <CardFields value={card} onChange={setCard} idPrefix="venda" />
                <button className="btn-primary w-full" disabled={busy} onClick={payCard}>{busy ? 'Pagando...' : `Pagar ${formatBRL(view.closingCents)}`}</button>
              </div>
            )}
          </section>
        ) : view.status === 'PAID' ? (
          <section className="card space-y-2 text-sm">
            <h2 className="text-lg font-semibold text-green-700">Tudo certo, bem-vindo à Restora360!</h2>
            <p>Pagamento confirmado. Seu acesso já foi criado: entre com o e-mail <b>{view.customer.responsibleEmail}</b> e a senha que você escolheu.</p>
            <p>Nossa equipe vai configurar o sistema com você. Até lá, o acesso mostra &quot;aguardando implantação&quot;. Avisamos pelo WhatsApp quando estiver liberado.</p>
            <a className="btn-primary inline-block" href="/login">Ir para o login</a>
          </section>
        ) : null}
      </main>
    </div>
  );
}
