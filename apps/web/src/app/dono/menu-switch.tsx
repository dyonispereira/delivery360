'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';

interface DigitalMenu {
  paused: boolean;
  open: boolean;
  reason: string;
}

/** Abrir / fechar o cardápio digital pelo celular. Fechar pede confirmação: um toque sem querer pararia as vendas do site. */
export function MenuSwitch({ tenantId }: { tenantId: string }) {
  const [data, setData] = useState<DigitalMenu | null>(null);
  const [asking, setAsking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api<DigitalMenu>('/cardapio/store/digital-menu', { tenant: tenantId }).then(setData).catch(() => undefined);
  }, [tenantId]);
  useEffect(() => {
    load();
    const visible = () => { if (document.visibilityState === 'visible') load(); };
    const timer = setInterval(visible, 60_000);
    document.addEventListener('visibilitychange', visible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [load]);

  async function save(paused: boolean) {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      setData(await api<DigitalMenu>('/cardapio/store/digital-menu', { method: 'PUT', tenant: tenantId, body: { paused } }));
      setAsking(false);
    } catch (e) {
      setError(`Nada mudou. ${e instanceof Error ? e.message : 'Tente de novo.'}`);
    } finally {
      setSaving(false);
    }
  }

  if (!data) return null;
  return (
    <section className={`card space-y-3 border-l-4 p-4 ${data.open ? 'border-l-emerald-500' : 'border-l-red-500'}`}>
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-bold">Cardápio digital {data.open ? 'aberto' : 'fechado'}</h2>
          <p className="text-sm text-zinc-600">{data.reason}</p>
        </div>
        {!asking && (
          <button
            className={data.paused ? 'btn-primary shrink-0' : 'btn-ghost shrink-0'}
            disabled={saving}
            onClick={() => (data.paused ? void save(false) : setAsking(true))}
          >
            {saving ? 'Salvando…' : data.paused ? 'Abrir' : 'Fechar'}
          </button>
        )}
      </div>
      {asking && (
        <div className="space-y-2 rounded-xl bg-red-50 p-3">
          <p className="text-sm text-red-900">Fechar agora? Ninguém faz pedido pelo site até você abrir de novo. Balcão, mesas e apps seguem normais.</p>
          <div className="flex gap-2">
            <button className="btn flex-1 bg-red-600 py-2.5 text-white" disabled={saving} onClick={() => void save(true)}>{saving ? 'Salvando…' : 'Fechar cardápio'}</button>
            <button className="btn-ghost flex-1 py-2.5" disabled={saving} onClick={() => setAsking(false)}>Voltar</button>
          </div>
        </div>
      )}
      {error && <p className="text-sm font-semibold text-red-700" role="alert">{error}</p>}
    </section>
  );
}
