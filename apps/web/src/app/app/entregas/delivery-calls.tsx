'use client';

import { useCallback, useEffect, useState } from 'react';
import { CALL_STATUS_LABELS, formatBRL, type CallStatus } from '@delivery360/shared';
import { Badge } from '@/components/ui';
import { api } from '@/lib/api';

export interface CallView {
  id: string;
  status: CallStatus;
  phase: 'NEAR' | 'WIDE' | 'PENDING' | null;
  orders: { id: string; number: number; customerName: string; neighborhood: string | null }[];
  bonusCents: number;
  round: number;
  createdAt: string;
  pendingAtMs: number;
  courierName: string | null;
  acceptedAt: string | null;
  ringing: { courierName: string; expiresAt: string; distanceM: number | null } | null;
  tries: { courierName: string; response: 'ACCEPTED' | 'REFUSED' | 'EXPIRED' | 'CLOSED' | null; distanceM: number | null; round: number }[];
  userName: string | null;
}

const km = (m: number | null) => (m == null ? '' : m < 1000 ? ` · ${m} m` : ` · ${(m / 1000).toFixed(1).replace('.', ',')} km`);
const RESP: Record<string, string> = { REFUSED: 'recusou', EXPIRED: 'não respondeu', CLOSED: 'encerrada', ACCEPTED: 'aceitou' };

/**
 * Chamadas pelo app (itens 05/06): quem está tocando agora, quem já recusou, e a pendência
 * (10 min sem aceite), onde a loja muda o acréscimo e chama de novo.
 */
export function DeliveryCalls({ refreshKey, onChange }: { refreshKey: number; onChange: () => void }) {
  const [calls, setCalls] = useState<CallView[]>([]);
  const [bonus, setBonus] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(() => {
    api<CallView[]>('/entregas/chamadas', { tenant: true }).then(setCalls).catch(() => undefined);
  }, []);

  useEffect(() => {
    load();
    const poll = setInterval(() => {
      if (!document.hidden) load();
    }, 5_000);
    const tick = setInterval(() => setNow(Date.now()), 1_000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [load, refreshKey]);

  async function act(id: string, fn: () => Promise<unknown>) {
    setBusy(id);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
      load();
      onChange();
    }
  }

  const visible = calls.filter((c) => c.status !== 'CANCELLED');
  if (!visible.length) return null;
  return (
    <section className="card space-y-2" aria-label="Chamadas pelo app">
      <h2 className="text-sm font-semibold">📣 Chamadas pelo app do motoboy</h2>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <ul className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
        {visible.map((c) => {
          const nums = c.orders.map((o) => `#${o.number}`).join(', ');
          const left = Math.max(0, Math.round((c.pendingAtMs - now) / 60_000));
          const secs = c.ringing ? Math.max(0, Math.round((new Date(c.ringing.expiresAt).getTime() - now) / 1000)) : 0;
          const tone = c.status === 'ACCEPTED' ? 'green' : c.status === 'PENDING' ? 'red' : 'amber';
          return (
            <li key={c.id} className={`space-y-1 rounded-xl border p-3 text-sm ${c.status === 'PENDING' ? 'border-red-300 bg-red-50' : 'border-zinc-200'}`}>
              <div className="flex items-center justify-between gap-2">
                <b>Pedido {nums}</b>
                <Badge tone={tone}>{c.status === 'OPEN' ? (c.phase === 'WIDE' ? 'Chamando (todos)' : 'Chamando (perto)') : CALL_STATUS_LABELS[c.status]}</Badge>
              </div>
              {c.bonusCents > 0 && <p className="text-xs text-emerald-700">Acréscimo: {formatBRL(c.bonusCents)}</p>}
              {c.status === 'OPEN' && (
                <p className="text-xs text-zinc-600">
                  {c.ringing ? (
                    <>
                      🔔 Tocando para <b>{c.ringing.courierName}</b>
                      {km(c.ringing.distanceM)} · {secs}s
                    </>
                  ) : (
                    'Nenhum motoboy disponível agora. Continuamos tentando.'
                  )}
                  {' · '}pendência em {left} min
                </p>
              )}
              {c.status === 'ACCEPTED' && (
                <p className="text-xs text-emerald-700">
                  ✅ {c.courierName} aceitou. Só o suporte da Restora360 troca o motoboy desta corrida.
                </p>
              )}
              {c.tries.filter((t) => t.response && t.response !== 'ACCEPTED' && t.round === c.round).length > 0 && (
                <p className="text-xs text-zinc-500">
                  {c.tries
                    .filter((t) => t.response && t.response !== 'ACCEPTED' && t.round === c.round)
                    .map((t) => `${t.courierName} ${RESP[t.response!]}`)
                    .join(' · ')}
                </p>
              )}
              {c.status === 'PENDING' && (
                <div className="space-y-1">
                  <p className="text-xs text-red-800">10 minutos sem aceite. Aumente o valor da corrida e chame de novo.</p>
                  <div className="flex items-center gap-2">
                    <label className="text-xs text-zinc-600" htmlFor={`bonus-${c.id}`}>
                      Acréscimo R$
                    </label>
                    <input
                      id={`bonus-${c.id}`}
                      className="input w-24 py-1"
                      inputMode="decimal"
                      placeholder="0,00"
                      value={bonus[c.id] ?? (c.bonusCents ? (c.bonusCents / 100).toFixed(2).replace('.', ',') : '')}
                      onChange={(e) => setBonus({ ...bonus, [c.id]: e.target.value })}
                    />
                    <button
                      className="btn-primary px-3 py-1 text-xs"
                      disabled={busy === c.id}
                      onClick={() => {
                        const v = Math.round(Number((bonus[c.id] ?? String(c.bonusCents / 100)).replace(/\./g, '').replace(',', '.') || 0) * 100);
                        void act(c.id, () => api(`/entregas/chamadas/${c.id}/reenviar`, { method: 'POST', tenant: true, body: { bonusCents: Number.isFinite(v) ? v : 0 } }));
                      }}
                    >
                      {busy === c.id ? 'Chamando...' : 'Chamar de novo'}
                    </button>
                  </div>
                </div>
              )}
              {(c.status === 'OPEN' || c.status === 'PENDING') && (
                <button className="text-xs text-red-600 underline" disabled={busy === c.id} onClick={() => act(c.id, () => api(`/entregas/chamadas/${c.id}/cancelar`, { method: 'POST', tenant: true }))}>
                  Cancelar chamada
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
