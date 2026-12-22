'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { bpsLabel, formatBRL, freePlanNotice, type FreePlanMethod, type FreePlanMonths, type FreePlanStatus } from '@delivery360/shared';
import { ErrorBox, Spinner } from '@/components/ui';
import { CardFields, cardError, cardPayload, emptyCard, type CardState } from '@/components/card-form';
import { api } from '@/lib/api';

type Limit = FreePlanStatus | null;
interface Pix { qrCode: string; copyPaste: string; amountCents: number; months: FreePlanMonths }

/** Avisa as outras partes da tela (faixa do topo) que a situação mudou. */
const CHANGED = 'd360:plano-gratis';
const dayOf = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });

/** Faixa no topo de todas as telas do dono e do gerente: perto do limite (amarela) ou no limite (vermelha). */
export function FreePlanBanner({ tenantId }: { tenantId: string }) {
  const [limit, setLimit] = useState<Limit>(null);
  const pathname = usePathname();
  useEffect(() => {
    let alive = true;
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      api<{ limit: Limit }>('/commission-invoices/limite', { tenant: tenantId }).then((r) => alive && setLimit(r.limit)).catch(() => undefined);
    };
    setLimit(null);
    load();
    const t = setInterval(load, 60_000);
    window.addEventListener(CHANGED, load);
    document.addEventListener('visibilitychange', load);
    return () => {
      alive = false;
      clearInterval(t);
      window.removeEventListener(CHANGED, load);
      document.removeEventListener('visibilitychange', load);
    };
  }, [tenantId]);
  const notice = limit && freePlanNotice(limit);
  if (!notice || pathname === '/app/faturas') return null;
  const reached = limit.state === 'LIMIT';
  return (
    <div role="status" className={`mb-4 flex flex-wrap items-center gap-3 rounded-xl p-3 text-sm ${reached ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900'}`}>
      <p className="min-w-0 flex-1"><b>{notice.title}.</b> {notice.text}</p>
      <Link href="/app/faturas" className="btn-primary shrink-0">{reached ? 'Pagar e liberar' : 'Liberar pedidos sem limite'}</Link>
    </div>
  );
}

/** Tela de Faturas: uso do mês e pagamento do limite do plano grátis (12 meses à vista em destaque; só Pix ou cartão). */
export function FreePlanPanel({ onPaid }: { onPaid: () => void }) {
  const [limit, setLimit] = useState<Limit>(null);
  const [months, setMonths] = useState<FreePlanMonths>(12);
  const [method, setMethod] = useState<FreePlanMethod>('PIX');
  const [open, setOpen] = useState(false);
  const [pix, setPix] = useState<Pix | null>(null);
  const [card, setCard] = useState<CardState>(emptyCard());
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const wasCovered = useRef(false);

  const apply = useCallback((next: Limit) => {
    setLimit(next);
    const covered = next?.state === 'COVERED';
    if (covered && !wasCovered.current) {
      setOpen(false);
      setPix(null);
      setNote(null);
      setCard(emptyCard());
      window.dispatchEvent(new Event(CHANGED));
      onPaid();
    }
    wasCovered.current = covered;
  }, [onPaid]);

  useEffect(() => {
    api<{ limit: Limit }>('/commission-invoices/limite', { tenant: true })
      .then((r) => {
        wasCovered.current = r.limit?.state === 'COVERED';
        setLimit(r.limit);
        setOpen(r.limit?.state === 'LIMIT');
      })
      .catch((e) => setError(e instanceof Error ? e.message : 'Não foi possível ver o uso do plano.'));
  }, []);

  // Com cobrança em aberto, confere sozinho se o pagamento caiu.
  const waiting = !!limit?.charge?.issued && limit.state !== 'COVERED';
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      api<{ limit: Limit }>('/commission-invoices/limite/conferir', { method: 'POST', tenant: true }).then((r) => apply(r.limit)).catch(() => undefined);
    }, 8_000);
    return () => clearInterval(t);
  }, [waiting, apply]);

  if (!limit) return error ? <ErrorBox message={error} /> : null;

  const price = months === 12 ? limit.annual.totalCents : limit.monthCents;
  const notice = freePlanNotice(limit);
  const covered = limit.state === 'COVERED';

  function pick(m: FreePlanMonths) {
    setMonths(m);
    setPix(null);
    setNote(null);
    setError(null);
  }

  async function run(fn: () => Promise<void>) {
    if (saving) return;
    setSaving(true);
    setError(null);
    setNote(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível concluir. Tente de novo.');
    } finally {
      setSaving(false);
    }
  }

  const makePix = () => run(async () => {
    const r = await api<{ status: Limit; pix: Pix | null }>('/commission-invoices/limite/pix', { method: 'POST', tenant: true, body: { months } });
    setPix(r.pix);
    setCopied(false);
    apply(r.status);
  });

  const payCard = () => {
    const wrong = cardError(card);
    if (wrong) return setError(wrong);
    const { holderName, number, expiryMonth, expiryYear, ccv, email, postalCode, addressNumber } = cardPayload(card);
    void run(async () => {
      setPix(null);
      const r = await api<{ status: Limit }>('/commission-invoices/limite/cartao', {
        method: 'POST', tenant: true, body: { months, card: { holderName, number, expiryMonth, expiryYear, ccv }, email, postalCode, addressNumber },
      });
      apply(r.status);
      if (r.status?.state !== 'COVERED') setNote('O cartão está em análise. Assim que for aprovado, o cardápio digital é liberado sozinho.');
    });
  };

  return (
    <section className="card space-y-4" data-testid="plano-gratis">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">{limit.planName}</h2>
          <p className="text-sm text-zinc-500">
            {covered
              ? `Pago: pedidos sem limite até ${dayOf(limit.coveredUntil!)}. Depois volta ao grátis, com ${limit.limit} pedidos por mês.`
              : `Sem mensalidade até ${limit.limit} pedidos por mês no cardápio digital. iFood e outros apps, balcão, telefone, salão e totem não contam.`}
          </p>
        </div>
        {covered && <span className="rounded-full bg-emerald-50 px-3 py-1 text-sm font-bold text-emerald-700">Sem limite</span>}
      </div>

      {!covered && (
        <div>
          <div className="flex justify-between text-sm"><span>Pedidos neste mês</span><b>{limit.used} de {limit.limit}</b></div>
          <div className="mt-1 h-2.5 overflow-hidden rounded-full bg-zinc-100" role="progressbar" aria-label="Pedidos grátis usados" aria-valuemin={0} aria-valuemax={limit.limit} aria-valuenow={Math.min(limit.used, limit.limit)}>
            <div className={`h-full rounded-full ${limit.state === 'LIMIT' ? 'bg-red-500' : limit.state === 'WARN' ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${Math.min(100, (limit.used / limit.limit) * 100)}%` }} />
          </div>
        </div>
      )}
      {notice && (
        <p role="status" className={`rounded-xl p-3 text-sm ${limit.state === 'LIMIT' ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900'}`}><b>{notice.title}.</b> {notice.text}</p>
      )}

      {!covered && !open && <button className={limit.state === 'OK' ? 'btn-ghost' : 'btn-primary'} onClick={() => setOpen(true)}>Liberar pedidos sem limite</button>}

      {!covered && open && (
        <>
          <div className="grid gap-3 md:grid-cols-[1.25fr_1fr]" role="radiogroup" aria-label="Período">
            <button type="button" role="radio" aria-checked={months === 12} onClick={() => pick(12)} disabled={saving}
              className={`rounded-2xl bg-[image:var(--grad-fire)] p-[2px] text-left ${months === 12 ? 'shadow-[0_12px_32px_-12px_rgba(229,37,42,0.55)]' : 'opacity-80'}`}>
              <span className="block h-full rounded-[14px] bg-white p-4">
                <span className="flex items-center justify-between gap-2">
                  <b>12 meses à vista</b>
                  <span className="rounded-full bg-[image:var(--grad-ember)] px-2 py-0.5 text-xs font-semibold text-white">Melhor preço</span>
                </span>
                <span className="mt-2 block text-sm text-zinc-500">De <s>{formatBRL(limit.annual.listCents)}</s> por</span>
                <span className="block text-3xl font-extrabold tracking-tight text-[var(--brand)]">{formatBRL(limit.annual.totalCents)}</span>
                <span className="block text-sm text-zinc-600">Sai a <b>{formatBRL(limit.annual.perMonthCents)}</b> por mês, em um único pagamento</span>
                <span className="mt-2 block rounded-lg bg-orange-50 px-2 py-1 text-sm font-semibold text-orange-800">
                  Você economiza {formatBRL(limit.annual.savingsCents)} ({bpsLabel(limit.annualBps)})
                </span>
                <span className="mt-2 block text-sm font-semibold text-orange-700">{months === 12 ? '✓ Escolhido' : 'Escolher 12 meses'}</span>
              </span>
            </button>
            <button type="button" role="radio" aria-checked={months === 1} onClick={() => pick(1)} disabled={saving}
              className={`rounded-2xl border-2 bg-white p-4 text-left ${months === 1 ? 'border-zinc-900' : 'border-zinc-200 hover:border-zinc-300'}`}>
              <b>1 mês</b>
              <span className="mt-2 block text-2xl font-bold tracking-tight">{formatBRL(limit.monthCents)}</span>
              <span className="block text-sm text-zinc-600">Vale 1 mês a partir do pagamento</span>
              <span className="mt-2 block text-sm font-semibold text-zinc-700">{months === 1 ? '✓ Escolhido' : 'Escolher 1 mês'}</span>
            </button>
          </div>

          <div className="flex gap-2" role="group" aria-label="Forma de pagamento">
            <button className={method === 'PIX' ? 'btn-primary' : 'btn-ghost'} aria-pressed={method === 'PIX'} disabled={saving} onClick={() => { setMethod('PIX'); setError(null); }}>Pix</button>
            <button className={method === 'CREDIT_CARD' ? 'btn-primary' : 'btn-ghost'} aria-pressed={method === 'CREDIT_CARD'} disabled={saving} onClick={() => { setMethod('CREDIT_CARD'); setError(null); }}>Cartão de crédito</button>
          </div>
          <ErrorBox message={error} />
          {note && <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{note}</p>}

          {method === 'PIX' ? (
            pix ? (
              <div className="space-y-2 text-sm">
                <p>Pague <b>{formatBRL(pix.amountCents)}</b> pelo QR Code ou Pix copia e cola. A liberação aparece aqui sozinha.</p>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img alt="QR Code do Pix" className="mx-auto h-56 w-56" src={`data:image/png;base64,${pix.qrCode}`} />
                <textarea readOnly aria-label="Pix copia e cola" className="input font-mono text-xs" rows={3} value={pix.copyPaste} />
                <button className="btn-primary w-full" onClick={async () => { try { await navigator.clipboard.writeText(pix.copyPaste); setCopied(true); } catch { /* copie à mão */ } }}>
                  {copied ? 'Código copiado!' : 'Copiar código Pix'}
                </button>
                <Spinner label="Aguardando o pagamento..." />
              </div>
            ) : (
              <button className="btn-primary w-full" disabled={saving} onClick={makePix}>{saving ? 'Gerando o Pix...' : `Gerar Pix de ${formatBRL(price)}`}</button>
            )
          ) : (
            <div className="space-y-3">
              <CardFields value={card} onChange={setCard} idPrefix="limite" />
              <button className="btn-primary w-full" disabled={saving} onClick={payCard}>{saving ? 'Pagando...' : `Pagar ${formatBRL(price)} em uma vez`}</button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
