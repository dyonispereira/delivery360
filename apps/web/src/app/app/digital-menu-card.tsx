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
    return loadError ? (
      <div className="flex items-center gap-3 text-sm">
        <span className="text-red-700">Não foi possível ver se o cardápio digital está aberto. {loadError}</span>
        <button className="btn-ghost shrink-0" onClick={load}>Tentar de novo</button>
      </div>
    ) : (
      <div className="h-12 w-72 rounded-xl bg-zinc-200/70" aria-busy="true" />
    );
  }

  const open = data.open;
  return (
    <div className="flex w-full flex-wrap items-center gap-x-5 gap-y-2 rounded-2xl border border-zinc-200/70 bg-white py-1.5 pl-3.5 pr-1.5 shadow-soft sm:w-auto" data-testid="digital-menu-card">
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-2 text-sm font-semibold" role="status">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${open ? 'bg-emerald-500' : 'bg-red-500'}`} aria-hidden="true" />
          {open ? 'Cardápio digital aberto' : 'Cardápio digital fechado'}
        </p>
        <p className="text-xs text-zinc-500">{data.reason}</p>
        {error && <p className="mt-1 max-w-xs text-xs font-semibold text-red-700" role="alert">{error}</p>}
      </div>
      {canChange && (
        <button className={data.paused ? 'btn-primary' : 'btn-ghost'} onClick={toggle} disabled={saving}>
          {saving ? 'Salvando…' : data.paused ? 'Abrir' : 'Fechar'}
        </button>
      )}
    </div>
  );
}
