'use client';

import { useState } from 'react';
import { formatDistance } from '@delivery360/shared';
import { api } from '@/lib/api';

export interface SharedPoint {
  lat: number;
  lng: number;
  straightMeters: number | null;
  roadMeters: number | null;
}

/** Distância da loja: pela rota quando o servidor de rotas responde, senão em linha reta. */
export function sharedPointLabel(p: SharedPoint) {
  if (p.roadMeters != null) return `${formatDistance(p.roadMeters)} pela rota${p.straightMeters != null ? ` (${formatDistance(p.straightMeters)} em linha reta)` : ''}`;
  return p.straightMeters != null ? `${formatDistance(p.straightMeters)} da loja em linha reta` : 'ponto marcado';
}

/**
 * Cola a localização que o cliente mandou no WhatsApp (link do Google Maps ou coordenadas).
 * O servidor acha o ponto e mede a distância até a loja.
 */
export function WhatsappLocationInput({ onResolved, disabled, tenant = true }: { onResolved: (p: SharedPoint) => void; disabled?: boolean; tenant?: boolean | string }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function resolve() {
    if (busy || !text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const p = await api<SharedPoint>('/cardapio/location', { method: 'POST', body: { text: text.trim() }, tenant });
      onResolved(p);
      setText('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-1">
      <div className="flex gap-2">
        <input
          className="input"
          aria-label="Localização do WhatsApp"
          placeholder="Cole aqui a localização que o cliente mandou no WhatsApp"
          value={text}
          disabled={disabled || busy}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void resolve(); } }}
        />
        <button type="button" className="btn-ghost shrink-0" disabled={disabled || busy || !text.trim()} onClick={resolve}>
          {busy ? 'Buscando...' : 'Usar'}
        </button>
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}
