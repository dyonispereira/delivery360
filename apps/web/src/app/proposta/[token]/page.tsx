'use client';

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { bpsLabel, commissionPitch, formatBRL, freePlanRule, type BillingMode, type CommissionRate } from '@delivery360/shared';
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
  items: { kind: 'plan' | 'module'; name: string; monthlyCents: number; setupCents: number; free?: { orders: number; monthCents: number; annualBps: number } }[];
  monthlyCents: number;
  setupCents: number;
  discountMonthlyCents: number;
  discountSetupCents: number;
  closingCents: number;
  billingMode?: BillingMode;
  annual?: { discountBps: number; listCents: number; totalCents: number; savingsCents: number; perMonthCents: number; months: number } | null;
  commission?: CommissionRate;
  charge: { status: string; valueCents: number; simulated: boolean } | null;
}

const STEPS = ['Proposta', 'Contrato', 'Pagamento', 'Pronto'];

/** Página que o vendedor manda ao cliente: confere o pacote, assina o contrato e paga (Pix ou cartão). */
export default function PropostaPage() {
  const { token } = useParams<{ token: string }>();
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pix, setPix] = useState<{ qrCode?: string; copyPaste?: string; simulated?: boolean } | null>(null);
  const [payWith, setPayWith] = useState<'pix' | 'card'>('pix');
  const [card, setCard] = useState<CardState>(emptyCard());
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      const v = await api<View>(`/public/sales/proposals/${token}`);
      setView(v);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Proposta não encontrada.');
    }
  }, [token]);

  useEffect(() => {
    void load();
  }, [load]);

  // Esperando assinatura ou Pix: confere sozinho a cada 8 segundos.
  useEffect(() => {
    if (!view || !['SENT', 'SIGNING', 'SIGNED'].includes(view.status)) return;
    const t = setInterval(() => {
      void api<View>(`/public/sales/proposals/${token}/check`, { method: 'POST' }).then(setView).catch(() => undefined);
    }, 8000);
    return () => clearInterval(t);
  }, [view, token]);

  useEffect(() => {
    if (view?.status !== 'SIGNED' || view.charge?.status === 'PAID' || pix) return;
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

  const free = view.items.find((i) => i.free)?.free ?? null;
  /** Nada a pagar: fecha na assinatura. */
  const noCharge = view.closingCents === 0;
  const steps = noCharge ? STEPS.filter((s) => s !== 'Pagamento') : STEPS;
  const step = noCharge ? (view.status === 'PAID' ? 2 : view.status === 'SENT' ? 0 : 1) : view.status === 'PAID' ? 3 : view.status === 'SIGNED' ? 2 : view.status === 'SIGNING' ? 1 : 0;
  const monthlyNet = Math.max(0, view.monthlyCents - view.discountMonthlyCents);
  const setupNet = Math.max(0, view.setupCents - view.discountSetupCents);
  const fee = view.commission ? commissionPitch(view.commission) : null;
  const annual = view.billingMode === 'ANNUAL' && view.annual ? view.annual : null;

  return (
    <div className="min-h-screen">
      <header className="bg-[var(--noite)] px-4 py-4 text-white">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-4">
          <Wordmark dark />
          <span className="text-right text-sm text-[var(--noite-text)]">Vendedor: {view.seller}</span>
        </div>
      </header>
      <main className="mx-auto max-w-2xl space-y-4 p-4">
        <ol className="flex gap-1.5 text-xs">
          {steps.map((s, i) => (
            <li key={s} className={`flex-auto whitespace-nowrap rounded px-1 py-1.5 text-center max-[380px]:text-[0.6875rem] ${i <= step ? 'bg-zinc-900 text-white' : 'bg-zinc-200 text-zinc-500'}`}>{i + 1}. {s}</li>
          ))}
        </ol>

        <section className="card space-y-2">
          <h1 className="text-xl font-semibold">Proposta para {view.restaurantName}</h1>
          <ul className="divide-y divide-zinc-100 text-sm">
            {view.items.map((i) => (
              <li key={i.name} className="flex justify-between py-1.5">
                <span>{i.kind === 'plan' ? 'Plano' : 'Módulo'} <b>{i.name}</b></span>
                <span>{i.free ? `Grátis até ${i.free.orders} pedidos/mês` : `${formatBRL(i.monthlyCents)}/mês`}{i.setupCents ? ` + ${formatBRL(i.setupCents)}` : ''}</span>
              </li>
            ))}
          </ul>
          {annual ? (
            <div className="rounded-xl border border-zinc-300">
              <div className="space-y-1 rounded-xl bg-white p-3 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">Modalidade: anual à vista</span>
                  <span className="rounded bg-zinc-900 px-2 py-0.5 text-xs font-semibold text-white">12 meses</span>
                </div>
                <div className="flex justify-between"><span>Mensalidade de referência</span><span>{formatBRL(view.monthlyCents)}/mês</span></div>
                <div className="flex justify-between"><span>12 meses sem desconto</span><s className="text-zinc-500">{formatBRL(annual.listCents)}</s></div>
                <div className="flex justify-between text-emerald-700"><span>Desconto anual ({bpsLabel(annual.discountBps)})</span><span>− {formatBRL(annual.savingsCents)}</span></div>
                <div className="flex justify-between"><span>Plano anual (cobre 12 meses)</span><b>{formatBRL(annual.totalCents)}</b></div>
                <p className="text-xs text-zinc-500">Equivale a {formatBRL(annual.perMonthCents)} por mês. Você economiza {formatBRL(annual.savingsCents)} em 12 meses.</p>
                {view.discountSetupCents > 0 && <div className="flex justify-between text-emerald-700"><span>Desconto na implantação</span><span>− {formatBRL(view.discountSetupCents)}</span></div>}
                <div className="flex justify-between"><span>Implantação (uma vez, sem o desconto anual)</span><b>{formatBRL(setupNet)}</b></div>
                <div className="flex justify-between border-t border-zinc-200 pt-1 text-base"><span>Total a pagar hoje</span><b className="text-[var(--brand)]">{formatBRL(view.closingCents)}</b></div>
                <p className="text-xs text-zinc-500">Pagamento único, por Pix ou cartão em uma vez. Cobre 12 meses de uso: nesse período não vem mensalidade do pacote contratado.</p>
              </div>
            </div>
          ) : noCharge ? (
            <div className="space-y-1 rounded bg-zinc-50 p-3 text-sm">
              <div className="flex justify-between"><span>Mensalidade</span><b>Grátis</b></div>
              <div className="flex justify-between border-t border-zinc-200 pt-1 text-base"><span>Hoje você paga</span><b>{formatBRL(0)}</b></div>
            </div>
          ) : (
            <div className="space-y-1 rounded bg-zinc-50 p-3 text-sm">
              <div className="flex justify-between"><span>Modalidade</span><b>Mensal</b></div>
              {view.discountMonthlyCents > 0 && <div className="flex justify-between text-emerald-700"><span>Desconto na mensalidade</span><span>− {formatBRL(view.discountMonthlyCents)}</span></div>}
              {view.discountSetupCents > 0 && <div className="flex justify-between text-emerald-700"><span>Desconto na implantação</span><span>− {formatBRL(view.discountSetupCents)}</span></div>}
              <div className="flex justify-between"><span>Mensalidade</span><b>{formatBRL(monthlyNet)}</b></div>
              <div className="flex justify-between"><span>Implantação (uma vez)</span><b>{formatBRL(setupNet)}</b></div>
              <div className="flex justify-between border-t border-zinc-200 pt-1 text-base"><span>Hoje você paga</span><b>{formatBRL(view.closingCents)}</b></div>
              <p className="text-xs text-zinc-500">Implantação + 1ª mensalidade. As próximas mensalidades vêm na fatura mensal da Restora360.</p>
            </div>
          )}
          {free && (
            <div className="space-y-1 rounded-xl bg-orange-50 p-3 text-sm text-orange-950 ring-1 ring-orange-200">
              <p><b>Como funciona o grátis.</b> {freePlanRule(free.orders, free.monthCents, free.annualBps)}</p>
              <p>Contam só os pedidos de entrega e retirada do cardápio digital. No limite, a cobrança aparece no painel e, até o pagamento, o cardápio digital não recebe pedidos novos. O painel avisa antes.</p>
            </div>
          )}
          {fee && (
            <p className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-900 ring-1 ring-emerald-200">
              <b>{fee.title}.</b> {fee.text}
            </p>
          )}
        </section>

        <ErrorBox message={error} />

        {view.expired && view.status === 'SENT' ? (
          <section className="card text-sm">Esta proposta venceu. Fale com {view.seller} para receber uma nova.</section>
        ) : view.status === 'SENT' || view.status === 'SIGNING' ? (
          <section className="card space-y-2 text-sm">
            <h2 className="font-semibold">Aguardando assinatura presencial</h2>
            <p>Revise e assine o contrato com {view.seller}. {noCharge ? 'Não há nada a pagar: o acesso é criado na assinatura.' : 'Depois, o pagamento será liberado nesta página.'}</p>
          </section>
        ) : view.status === 'SIGNED' && view.charge?.status === 'PAID' ? (
          <section className="card space-y-2 text-sm">
            <h2 className="text-lg font-semibold text-emerald-700">Pagamento confirmado!</h2>
            <p>Não precisa pagar de novo. Nossa equipe está conferindo o seu cadastro e avisa pelo WhatsApp quando o acesso estiver pronto.</p>
          </section>
        ) : view.status === 'SIGNED' ? (
          <section className="card space-y-3">
            <h2 className="font-semibold">Contrato assinado! Agora o pagamento de {formatBRL(view.closingCents)}{annual ? ' (anual à vista, pagamento único)' : ''}</h2>
            <div className="flex gap-2">
              <button className={payWith === 'pix' ? 'btn-dark' : 'btn-ghost'} onClick={() => setPayWith('pix')}>Pix</button>
              <button className={payWith === 'card' ? 'btn-dark' : 'btn-ghost'} onClick={() => setPayWith('card')}>Cartão de crédito</button>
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
                <button className="btn-primary w-full" disabled={busy} onClick={payCard}>{busy ? 'Pagando...' : `Pagar ${formatBRL(view.closingCents)}${annual ? ' em uma vez' : ''}`}</button>
              </div>
            )}
          </section>
        ) : view.status === 'PAID' ? (
          <section className="card space-y-2 text-sm">
            <h2 className="text-lg font-semibold text-emerald-700">Tudo certo, bem-vindo à Restora360!</h2>
            <p>{noCharge ? 'Contrato assinado.' : 'Pagamento confirmado.'} Seu acesso já foi criado: entre com o e-mail e a senha registrados no fechamento.</p>
            <p>Nossa equipe vai configurar o sistema com você. Até lá, o acesso mostra &quot;aguardando implantação&quot;. Avisamos pelo WhatsApp quando estiver liberado.</p>
            <a className="btn-primary inline-block" href="/login">Ir para o login</a>
          </section>
        ) : null}
      </main>
    </div>
  );
}
