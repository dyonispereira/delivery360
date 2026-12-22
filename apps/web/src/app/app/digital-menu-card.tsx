'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useCurrentTenant } from './tenant-context';

/** Resposta de GET/PUT /cardapio/store/digital-menu. */
interface DigitalMenu {
  slug: string;
  paused: boolean;
  state: 'OPEN' | 'SCHEDULE_ONLY' | 'CLOSED_BY_HOURS' | 'PAUSED' | 'FREE_LIMIT' | 'OVERDUE';
  open: boolean;
  reason: string;
}

/**
 * Home: "Loja aberta / Loja fechada · Cardápio digital" e o botão que fecha ou abre só o site.
 * Mostra sempre o que o servidor confirmou; se gravar falhar, mantém o último estado e deixa tentar de novo.
 */
export function DigitalMenuCard() {
  const tenant = useCurrentTenant();
  // Dono, gerente e a nossa equipe (sem papel na loja) mudam; o resto só vê.
  const canChange = tenant.role === null || tenant.role === 'OWNER' || tenant.role === 'MANAGER';
  const [data, setData] = useState<DigitalMenu | null>(null);
  const [loadError, setLoadError] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const current = useRef(tenant.id);

  const load = useCallback(() => {
    const id = tenant.id;
    setLoadError('');
    api<DigitalMenu>('/cardapio/store/digital-menu', { tenant: id })
      .then((d) => current.current === id && setData(d))
      .catch((e) => current.current === id && setLoadError(e instanceof Error ? e.message : 'Não foi possível carregar.'));
  }, [tenant.id]);

  useEffect(() => {
    // Trocou de loja: limpa o que era da outra e busca o estado salvo desta.
    current.current = tenant.id;
    setData(null);
    setError('');
    load();
    // Horário muda sozinho (abre/fecha): atualiza de tempos em tempos e ao voltar para a aba.
    const t = setInterval(load, 60_000);
    const onFocus = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [tenant.id, load]);

  async function toggle() {
    if (!data || saving) return;
    const id = tenant.id;
    setSaving(true);
    setError('');
    try {
      const next = await api<DigitalMenu>('/cardapio/store/digital-menu', { method: 'PUT', tenant: id, body: { paused: !data.paused } });
      if (current.current === id) setData(next);
    } catch (e) {
      if (current.current !== id) return;
      setError(
        e instanceof ApiError && e.status === 403
          ? 'Só o dono ou o gerente podem abrir e fechar o cardápio digital.'
          : `Não foi possível salvar (${e instanceof Error ? e.message : 'erro'}). Nada mudou: tente de novo.`,
      );
    } finally {
      if (current.current === id) setSaving(false);
    }
  }

  if (!data) {
    return (
      <div className="card flex items-center justify-between gap-3 p-4" aria-busy={!loadError}>
        {loadError ? (
          <>
            <span className="text-sm text-red-700">Não foi possível ver se o cardápio digital está aberto. {loadError}</span>
            <button className="btn-ghost shrink-0" onClick={load}>
              Tentar de novo
            </button>
          </>
        ) : (
          <div className="h-10 w-full animate-pulse rounded-xl bg-zinc-100" />
        )}
      </div>
    );
  }

  const open = data.open;
  return (
    <div className={`card flex flex-wrap items-center justify-between gap-3 border-l-4 p-4 ${open ? 'border-l-emerald-500' : 'border-l-red-500'}`} data-testid="digital-menu-card">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-bold ${open ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}
            role="status"
          >
            <span className={`h-2.5 w-2.5 rounded-full ${open ? 'bg-emerald-500' : 'bg-red-500'}`} aria-hidden="true" />
            {open ? 'Loja aberta' : 'Loja fechada'}
          </span>
          <span className="text-sm font-semibold text-zinc-700">Cardápio digital</span>
        </div>
        <p className="mt-1.5 text-xs text-zinc-500">{data.reason}</p>
        {error && (
          <p className="mt-1.5 text-xs font-semibold text-red-700" role="alert">
            {error}
          </p>
        )}
      </div>
      {canChange && (
        <button
          className={`shrink-0 rounded-full px-5 py-2.5 text-sm font-bold text-white shadow-sm transition disabled:opacity-60 ${data.paused ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-red-600 hover:bg-red-700'}`}
          onClick={toggle}
          disabled={saving}
        >
          {saving ? 'Salvando…' : data.paused ? 'Abrir cardápio digital' : 'Fechar cardápio digital'}
        </button>
      )}
    </div>
  );
}
