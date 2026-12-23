'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';

export interface StoreRef {
  tenantId: string;
  name: string;
}

export const pct = (bps: number) => `${(bps / 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

/** Busca de uma aba: dados, erro e recarregar. Troca de endereço descarta a resposta antiga. */
export function useLoad<T>(path: string) {
  const [state, setState] = useState<{ path: string; data: T | null; error: string | null }>({ path, data: null, error: null });
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let alive = true;
    api<T>(path)
      .then((data) => alive && setState({ path, data, error: null }))
      .catch((e) => alive && setState({ path, data: null, error: e instanceof Error ? e.message : 'Erro ao carregar.' }));
    return () => {
      alive = false;
    };
  }, [path, turn]);
  const reload = useCallback(() => setTurn((t) => t + 1), []);
  const current = state.path === path;
  return { data: current ? state.data : null, error: current ? state.error : null, reload };
}

/** Avisa quais lojas ficaram de fora por não ter o módulo. */
export function Without({ names, module }: { names: string[]; module: string }) {
  if (!names.length) return null;
  return <p className="text-xs text-zinc-500">Fora desta lista, sem o módulo {module}: {names.join(', ')}.</p>;
}

/** Relatórios seguem o dia de Brasília, como o resto do financeiro. */
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const shiftDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export interface Period {
  from: string;
  to: string;
}

function presets(): { label: string; period: Period }[] {
  const t = today();
  const monthStart = `${t.slice(0, 8)}01`;
  const lastEnd = shiftDays(monthStart, -1);
  return [
    { label: 'Hoje', period: { from: t, to: t } },
    { label: '7 dias', period: { from: shiftDays(t, -6), to: t } },
    { label: 'Este mês', period: { from: monthStart, to: t } },
    { label: 'Mês passado', period: { from: `${lastEnd.slice(0, 8)}01`, to: lastEnd } },
  ];
}
export const thisMonth = (): Period => presets()[2].period;

export function PeriodPicker({ value, onChange }: { value: Period; onChange: (p: Period) => void }) {
  return (
    <div className="flex flex-wrap items-end gap-2">
      {presets().map((p) => {
        const on = p.period.from === value.from && p.period.to === value.to;
        return (
          <button key={p.label} type="button" aria-pressed={on} onClick={() => onChange(p.period)} className={`btn-ghost py-1.5 ${on ? 'border-[var(--brand)] text-[var(--brand)]' : ''}`}>
            {p.label}
          </button>
        );
      })}
      <div className="dates">
        <label className="text-xs text-zinc-600">
          De
          <input type="date" className="input w-auto py-1.5" value={value.from} max={value.to} onChange={(e) => e.target.value && onChange({ from: e.target.value, to: e.target.value > value.to ? e.target.value : value.to })} />
        </label>
        <label className="text-xs text-zinc-600">
          Até
          <input type="date" className="input w-auto py-1.5" value={value.to} min={value.from} onChange={(e) => e.target.value && onChange({ from: e.target.value < value.from ? e.target.value : value.from, to: e.target.value })} />
        </label>
      </div>
    </div>
  );
}

export const TH = 'whitespace-nowrap px-4 py-3';
export const THEAD = 'bg-zinc-50 text-left text-xs text-zinc-500';
