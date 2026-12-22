'use client';

import { useEffect, useRef, useState } from 'react';
import { formatBRL } from '@delivery360/shared';
import { ApiError } from '@/lib/api';
import { ErrorBox } from '@/components/ui';
import type { CourierClient } from './courier-screen';

export interface CallOffer {
  offerId: string;
  callId: string;
  expiresAt: string;
  distanceM: number | null;
  orders: { number: number; neighborhood: string | null; city: string | null }[];
  feeCents: number;
  bonusCents: number;
}

/** Toque forte e repetido para a chamada (o navegador só toca som depois do primeiro toque na tela). */
function ring() {
  try {
    navigator.vibrate?.([500, 200, 500, 200, 500]);
  } catch {
    /* sem vibração */
  }
  try {
    const ctx = new AudioContext();
    [0, 0.25, 0.5, 1, 1.25, 1.5].forEach((t, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = i % 2 ? 1320 : 990;
      gain.gain.setValueAtTime(0.35, ctx.currentTime + t);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.22);
      osc.connect(gain).connect(ctx.destination);
      osc.start(ctx.currentTime + t);
      osc.stop(ctx.currentTime + t + 0.22);
    });
  } catch {
    /* sem som */
  }
}

/** Chave "Disponível para chamadas" (item 05): ligada, a loja pode oferecer corridas e a posição é enviada. */
export function AvailableCard({ client, available, gpsOk, pushOn, onChange }: { client: CourierClient; available: boolean; gpsOk: boolean; pushOn: boolean; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function toggle() {
    setBusy(true);
    setError(null);
    try {
      await client.call('/disponivel', { method: 'POST', body: { available: !available } });
      onChange();
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className={`rounded-2xl px-4 py-3 ring-1 ${available ? 'bg-emerald-50 ring-emerald-200' : 'bg-white ring-zinc-200'}`}>
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-bold">{available ? '🟢 Disponível para chamadas' : '⚪ Fora das chamadas'}</p>
          <p className="text-xs text-zinc-600">
            {available
              ? gpsOk
                ? pushOn
                  ? 'Com o app aberto, você é chamado primeiro. Fechado, o aviso chega no celular.'
                  : 'A loja pode te chamar. Deixe esta tela aberta para ouvir o alerta.'
                : 'Ligue a localização: sem ela você não recebe chamadas.'
              : 'Ligue para receber corridas pelo app, por ordem de quem está mais perto.'}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={available}
          aria-label="Disponível para chamadas"
          disabled={busy}
          onClick={toggle}
          className={`relative h-8 w-14 shrink-0 rounded-full transition-colors ${available ? 'bg-emerald-500' : 'bg-zinc-300'}`}
        >
          <span className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all ${available ? 'left-7' : 'left-1'}`} />
        </button>
      </div>
      <ErrorBox message={error} />
    </div>
  );
}

/** Alerta da corrida oferecida: som, vibração, contagem e Aceitar / Recusar. */
export function CallOfferModal({ client, offer, offset, onDone }: { client: CourierClient; offer: CallOffer; offset: number; onDone: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rang = useRef<string | null>(null);

  useEffect(() => {
    if (rang.current !== offer.offerId) {
      rang.current = offer.offerId;
      ring();
    }
    const t = setInterval(() => setNow(Date.now()), 500);
    const again = setInterval(ring, 8_000);
    return () => {
      clearInterval(t);
      clearInterval(again);
    };
  }, [offer.offerId]);

  const secs = Math.max(0, Math.ceil((new Date(offer.expiresAt).getTime() - (now + offset)) / 1000));
  async function answer(kind: 'aceitar' | 'recusar') {
    setBusy(true);
    setError(null);
    try {
      await client.call(`/chamadas/${offer.offerId}/${kind}`, { method: 'POST' });
      onDone();
    } catch (e) {
      setError((e as ApiError).message);
      setTimeout(onDone, 2500);
    } finally {
      setBusy(false);
    }
  }
  const km = offer.distanceM == null ? null : offer.distanceM < 1000 ? `${offer.distanceM} m` : `${(offer.distanceM / 1000).toFixed(1).replace('.', ',')} km`;

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/70 backdrop-blur-sm sm:items-center">
      <div role="alertdialog" aria-label="Nova corrida" className="w-full max-w-md space-y-4 rounded-t-[28px] bg-white p-5 sm:rounded-[28px]">
        <div className="flex items-center justify-between">
          <p className="animate-pulse text-lg font-black text-orange-600">🔔 Nova corrida!</p>
          <span className={`rounded-full px-3 py-1 text-sm font-black ${secs <= 10 ? 'bg-red-100 text-red-700' : 'bg-zinc-100 text-zinc-700'}`}>{secs}s</span>
        </div>
        <div className="space-y-1 text-sm">
          {offer.orders.map((o) => (
            <p key={o.number}>
              <b>#{o.number}</b> · {[o.neighborhood, o.city].filter(Boolean).join(', ') || 'Bairro não informado'}
            </p>
          ))}
          {km && <p className="text-zinc-600">Você está a {km} da loja.</p>}
          <p className="text-2xl font-black text-emerald-700">{formatBRL(offer.feeCents)}</p>
          {offer.bonusCents > 0 && <p className="text-xs font-semibold text-emerald-700">Inclui acréscimo de {formatBRL(offer.bonusCents)}</p>}
        </div>
        <ErrorBox message={error} />
        <div className="grid grid-cols-2 gap-2">
          <button className="btn-ghost rounded-2xl py-4 text-base font-bold" disabled={busy} onClick={() => answer('recusar')}>
            Recusar
          </button>
          <button className="btn-primary rounded-2xl py-4 text-base" disabled={busy || secs === 0} onClick={() => answer('aceitar')}>
            {busy ? 'Enviando...' : 'Aceitar'}
          </button>
        </div>
        <p className="text-center text-xs text-zinc-500">Quem aceitar primeiro fica com a corrida. Sem resposta, ela passa para o próximo.</p>
      </div>
    </div>
  );
}
