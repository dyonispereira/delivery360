'use client';

import { useState } from 'react';
import { formatBRL } from '@delivery360/shared';
import { api, type ApiError } from '@/lib/api';
import { useRequestKey } from '@/lib/request-key';

/** O que a loja sabe da mesa do QR Code (GET /public/mesa/:token). */
export interface MesaInfo {
  slug: string;
  storeName: string;
  tableName: string;
  enabled: boolean;
  pendingCalls: ('WAITER' | 'BILL')[];
  tab: { items: { name: string; quantity: number; totalCents: number }[]; subtotalCents: number; serviceFeeCents: number; totalCents: number; paidCents: number } | null;
}
export interface MesaCartItem {
  key: string;
  productId: string;
  name: string;
  quantity: number;
  unitPriceCents: number;
  optionIds: string[];
  optionNames: string[];
  notes: string;
}

/** Faixa da mesa: chamar o garçom, pedir a conta e ver o que já foi pedido. */
export function MesaBar({ token, info, onInfo }: { token: string; info: MesaInfo; onInfo: (i: MesaInfo) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function call(reason: 'WAITER' | 'BILL') {
    setBusy(reason);
    setMsg(null);
    try {
      onInfo(await api<MesaInfo>(`/public/mesa/${encodeURIComponent(token)}/call`, { method: 'POST', body: { reason } }));
      setMsg(reason === 'WAITER' ? 'Pronto! O garçom já foi avisado.' : 'Pronto! O garçom vai trazer a conta.');
    } catch (e) {
      setMsg((e as ApiError).message);
    } finally {
      setBusy(null);
    }
  }
  const waiting = (r: 'WAITER' | 'BILL') => info.pendingCalls.includes(r);

  return (
    <section className="sticky top-0 z-30 border-b border-amber-200 bg-amber-50 px-4 py-3" aria-label="Sua mesa">
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-sm">
          <b>🍽️ {info.tableName}</b>
          <span className="block text-xs text-zinc-600">Peça aqui: vai direto para a cozinha e entra na conta da mesa.</span>
        </p>
        <button className="btn-ghost bg-white px-3 py-1.5 text-sm" disabled={!!busy || waiting('WAITER')} onClick={() => void call('WAITER')}>
          {waiting('WAITER') ? '🙋 Garçom a caminho' : '🙋 Chamar garçom'}
        </button>
        <button className="btn-ghost bg-white px-3 py-1.5 text-sm" disabled={!!busy || waiting('BILL') || !info.tab} onClick={() => void call('BILL')}>
          {waiting('BILL') ? '🧾 Conta pedida' : '🧾 Pedir a conta'}
        </button>
        {info.tab && (
          <button className="text-sm font-medium text-[var(--brand)] underline" onClick={() => setOpen(!open)}>
            Minha conta: {formatBRL(info.tab.totalCents)}
          </button>
        )}
      </div>
      {msg && <p className="mt-2 text-sm text-emerald-800">{msg}</p>}
      {open && info.tab && (
        <div className="mt-3 rounded-xl bg-white p-3 text-sm shadow-sm">
          <ul className="space-y-1">
            {info.tab.items.map((i, n) => (
              <li key={n} className="flex justify-between gap-2">
                <span>{i.quantity}× {i.name}</span>
                <span>{formatBRL(i.totalCents)}</span>
              </li>
            ))}
          </ul>
          <dl className="mt-2 space-y-0.5 border-t border-zinc-100 pt-2">
            {info.tab.serviceFeeCents > 0 && (
              <div className="flex justify-between text-zinc-600"><dt>Taxa de serviço</dt><dd>{formatBRL(info.tab.serviceFeeCents)}</dd></div>
            )}
            <div className="flex justify-between font-semibold"><dt>Total</dt><dd>{formatBRL(info.tab.totalCents)}</dd></div>
            {info.tab.paidCents > 0 && <div className="flex justify-between text-emerald-700"><dt>Já pago</dt><dd>{formatBRL(info.tab.paidCents)}</dd></div>}
          </dl>
          <p className="mt-2 text-xs text-zinc-500">O pagamento é com o garçom, na mesa ou no caixa.</p>
        </div>
      )}
    </section>
  );
}

/** Carrinho da mesa: sem entrega nem pagamento; manda a rodada para a cozinha. */
export function MesaCheckout({ token, info, cart, onCart, onSent, onClose }: {
  token: string;
  info: MesaInfo;
  cart: MesaCartItem[];
  onCart: (c: MesaCartItem[]) => void;
  onSent: (info: MesaInfo, number: number) => void;
  onClose: () => void;
}) {
  const [notes, setNotes] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const subtotal = cart.reduce((s, i) => s + i.unitPriceCents * i.quantity, 0);
  const requestKey = useRequestKey(JSON.stringify(cart.map((i) => [i.productId, i.quantity, i.optionIds, i.notes])));
  const setQty = (key: string, q: number) => {
    const next = q <= 0 ? cart.filter((i) => i.key !== key) : cart.map((i) => (i.key === key ? { ...i, quantity: Math.min(50, q) } : i));
    onCart(next);
    if (!next.length) onClose();
  };

  async function send() {
    if (sending || !cart.length) return;
    setSending(true);
    setError(null);
    try {
      const r = await api<{ number: number; table: MesaInfo }>(`/public/mesa/${encodeURIComponent(token)}/orders`, {
        method: 'POST',
        body: {
          items: cart.map((i) => ({ productId: i.productId, quantity: i.quantity, optionIds: i.optionIds, notes: i.notes || undefined })),
          notes: notes.trim() || undefined,
          requestKey,
        },
      });
      onSent(r.table, r.number);
    } catch (e) {
      setError((e as ApiError).message);
      setSending(false);
    }
  }

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/40" role="dialog" aria-label="Pedido da mesa">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-t-3xl bg-white p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-bold">Pedido da {info.tableName}</h2>
          <button className="text-2xl text-zinc-400" aria-label="Fechar" onClick={onClose}>×</button>
        </div>
        <ul className="divide-y divide-zinc-100">
          {cart.map((i) => (
            <li key={i.key} className="flex items-start gap-3 py-3">
              <div className="flex-1">
                <p className="font-medium">{i.name}</p>
                {i.optionNames.length > 0 && <p className="text-xs text-zinc-500">{i.optionNames.join(', ')}</p>}
                {i.notes && <p className="text-xs text-zinc-500">Obs.: {i.notes}</p>}
                <div className="mt-2 flex items-center gap-2">
                  <button className="h-7 w-7 rounded-md border border-zinc-300" aria-label="Menos" onClick={() => setQty(i.key, i.quantity - 1)}>−</button>
                  <span className="w-5 text-center">{i.quantity}</span>
                  <button className="h-7 w-7 rounded-md border border-zinc-300" aria-label="Mais" onClick={() => setQty(i.key, i.quantity + 1)}>+</button>
                </div>
              </div>
              <span className="font-medium">{formatBRL(i.unitPriceCents * i.quantity)}</span>
            </li>
          ))}
        </ul>
        <label className="label mt-3" htmlFor="m-notes">Observação para a cozinha (opcional)</label>
        <input id="m-notes" className="input" placeholder="Ex.: sem cebola, bem passado" maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} />
        {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
        <button className="btn-primary mt-4 flex w-full items-center justify-between py-3.5 text-base" disabled={sending || !cart.length} onClick={() => void send()}>
          <span>{sending ? 'Enviando...' : 'Enviar para a cozinha'}</span>
          <span>{formatBRL(subtotal)}</span>
        </button>
        <p className="mt-2 text-center text-xs text-zinc-500">Entra na conta da mesa. Você paga no fim, com o garçom.</p>
      </div>
    </div>
  );
}
