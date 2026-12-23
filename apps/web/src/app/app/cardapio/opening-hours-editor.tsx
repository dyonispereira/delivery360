'use client';

import { useState } from 'react';
import { ErrorBox } from '@/components/ui';
import { api } from '@/lib/api';
import type { HoursException, OpeningInterval, Store } from './types';
import { storeTz } from '@/lib/timezone';
import { tzOffsetMinutes } from '@delivery360/shared';

/** Hora "HH:MM" digitada (24 h, sem depender do idioma do navegador): "1830" vira "18:30". */
function TimeInput({ value, onChange, disabled, ...rest }: { value: string; onChange: (v: string) => void; disabled?: boolean; 'aria-label': string }) {
  return (
    <input
      {...rest}
      className="input h-8 w-[4.5rem] px-2 py-1 text-center tabular-nums"
      inputMode="numeric"
      placeholder="18:00"
      maxLength={5}
      disabled={disabled}
      value={value}
      onChange={(e) => {
        const digits = e.target.value.replace(/\D/g, '').slice(0, 4);
        onChange(digits.length > 2 ? `${digits.slice(0, 2)}:${digits.slice(2)}` : digits);
      }}
    />
  );
}

const DAYS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** "18:00" a partir de um instante, no fuso da loja; "hoje", "amanhã" ou o dia da semana. */
export function whenLabel(iso: string) {
  const d = new Date(iso);
  const day = (x: Date) => new Date(x.getTime() + tzOffsetMinutes(storeTz()) * 60_000).toISOString().slice(0, 10);
  const today = day(new Date());
  const tomorrow = day(new Date(Date.now() + 86_400_000));
  const hour = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: storeTz() });
  const which = day(d) === today ? 'hoje' : day(d) === tomorrow ? 'amanhã' : d.toLocaleDateString('pt-BR', { weekday: 'long', timeZone: storeTz() });
  return `${which} às ${hour}`;
}

/**
 * Horário de funcionamento: turnos por dia da semana (mais de um por dia; fechar antes de abrir = passa da
 * meia-noite), datas especiais (feriado fechado ou horário diferente) e o modo automático.
 */
export function OpeningHoursEditor({ store, canEdit, onSaved }: { store: Store; canEdit: boolean; onSaved: (s: Store) => void }) {
  const [enabled, setEnabled] = useState(!!store.hoursEnabled);
  const [hours, setHours] = useState<OpeningInterval[]>(store.openingHours ?? []);
  const [exceptions, setExceptions] = useState<HoursException[]>(store.hoursExceptions ?? []);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);

  const change = () => {
    setSaved(false);
    setError(null);
  };
  const setRow = (i: number, patch: Partial<OpeningInterval>) => {
    change();
    setHours(hours.map((h, j) => (j === i ? { ...h, ...patch } : h)));
  };
  const setException = (i: number, patch: Partial<HoursException>) => {
    change();
    setExceptions(exceptions.map((e, j) => (j === i ? { ...e, ...patch } : e)));
  };

  async function save() {
    if (saving) return;
    if (hours.some((h) => !HHMM.test(h.opens) || !HHMM.test(h.closes))) return setError('Use horários no formato 18:00.');
    if (exceptions.some((e) => !e.date || (!e.closed && (!HHMM.test(e.opens ?? '') || !HHMM.test(e.closes ?? ''))))) {
      return setError('Em cada data especial, escolha a data e marque "fechado" ou informe os horários.');
    }
    if (enabled && hours.length === 0) return setError('Para abrir e fechar sozinha, cadastre pelo menos um horário.');
    setSaving(true);
    setError(null);
    try {
      const s = await api<Store>('/cardapio/store', {
        method: 'PUT',
        tenant: true,
        body: {
          hoursEnabled: enabled,
          openingHours: hours,
          hoursExceptions: exceptions.map((e) => (e.closed ? { date: e.date, closed: true } : { date: e.date, opens: e.opens, closes: e.closes })),
        },
      });
      onSaved(s);
      setHours(s.openingHours ?? []);
      setExceptions(s.hoursExceptions ?? []);
      setSaved(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const today = new Date(Date.now() + tzOffsetMinutes(storeTz()) * 60_000).toISOString().slice(0, 10);

  return (
    <div className="space-y-3 border-t border-zinc-100 pt-4">
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" disabled={!canEdit || saving} checked={enabled} onChange={(e) => { change(); setEnabled(e.target.checked); }} />
        <span>
          <span className="font-semibold">Abrir e fechar sozinha pelo horário</span>
          <span className="block text-xs text-zinc-500">No fuso da loja (Cidade e UF, ao lado). Fora do horário, nenhum pedido novo entra: site, totem, telefone, balcão e mesa nova. iFood e outros apps seguem o horário de lá.</span>
        </span>
      </label>

      <div className="space-y-2">
        {DAYS.map((name, weekday) => {
          const list = hours.map((h, i) => ({ h, i })).filter(({ h }) => h.weekday === weekday);
          return (
            <div key={weekday} className="grid grid-cols-[4.5rem_1fr] items-start gap-2 text-sm">
              <span className="pt-1.5 text-zinc-600">{name}</span>
              <div className="space-y-1">
                {list.length === 0 && <span className="block pt-1.5 text-xs text-zinc-400">Fechado</span>}
                {list.map(({ h, i }) => (
                  <div key={i} className="flex items-center gap-1">
                    <TimeInput aria-label={`${name}: abre`} disabled={!canEdit} value={h.opens} onChange={(v) => setRow(i, { opens: v })} />
                    <span className="text-xs text-zinc-500">às</span>
                    <TimeInput aria-label={`${name}: fecha`} disabled={!canEdit} value={h.closes} onChange={(v) => setRow(i, { closes: v })} />
                    {h.closes && h.opens && h.closes <= h.opens && <span className="text-xs text-zinc-500">+1 dia</span>}
                    {canEdit && (
                      <button type="button" aria-label="Tirar horário" className="px-1 text-zinc-400 hover:text-red-600" onClick={() => { change(); setHours(hours.filter((_, j) => j !== i)); }}>
                        ×
                      </button>
                    )}
                  </div>
                ))}
                {canEdit && (
                  <button
                    type="button"
                    className="text-xs text-zinc-900 underline underline-offset-4"
                    onClick={() => {
                      change();
                      const last = list[list.length - 1]?.h;
                      setHours([...hours, last ? { weekday, opens: '18:00', closes: '23:00' } : { weekday, opens: '11:00', closes: '23:00' }]);
                    }}
                  >
                    + horário
                  </button>
                )}
              </div>
            </div>
          );
        })}
        {canEdit && hours.length > 0 && (
          <button
            type="button"
            className="text-xs text-zinc-600 hover:underline"
            onClick={() => {
              const first = hours.filter((h) => h.weekday === hours[0].weekday);
              change();
              setHours([0, 1, 2, 3, 4, 5, 6].flatMap((weekday) => first.map((h) => ({ ...h, weekday }))));
            }}
          >
            Copiar os horários de {DAYS[hours[0].weekday].toLowerCase()} para todos os dias
          </button>
        )}
      </div>

      <div className="space-y-2">
        <div className="text-sm font-medium">Datas especiais (feriados)</div>
        {exceptions.length === 0 && <p className="text-xs text-zinc-500">Nenhuma. Ex.: fechado no Natal, horário reduzido no dia 31.</p>}
        {exceptions.map((e, i) => (
          <div key={i} className="flex flex-wrap items-center gap-1 text-sm">
            <input type="date" aria-label="Data especial" className="input h-8 w-[9.5rem] py-1" min={today} disabled={!canEdit} value={e.date} onChange={(ev) => setException(i, { date: ev.target.value })} />
            <label className="flex items-center gap-1 text-xs">
              <input type="checkbox" disabled={!canEdit} checked={!!e.closed} onChange={(ev) => setException(i, ev.target.checked ? { closed: true } : { closed: false, opens: e.opens ?? '11:00', closes: e.closes ?? '15:00' })} />
              fechado
            </label>
            {!e.closed && (
              <>
                <TimeInput aria-label="Data especial: abre" disabled={!canEdit} value={e.opens ?? ''} onChange={(v) => setException(i, { opens: v })} />
                <span className="text-xs text-zinc-500">às</span>
                <TimeInput aria-label="Data especial: fecha" disabled={!canEdit} value={e.closes ?? ''} onChange={(v) => setException(i, { closes: v })} />
              </>
            )}
            {canEdit && (
              <button type="button" aria-label="Tirar data" className="px-1 text-zinc-400 hover:text-red-600" onClick={() => { change(); setExceptions(exceptions.filter((_, j) => j !== i)); }}>
                ×
              </button>
            )}
          </div>
        ))}
        {canEdit && (
          <button type="button" className="text-xs text-zinc-900 underline underline-offset-4" onClick={() => { change(); setExceptions([...exceptions, { date: today, closed: true }]); }}>
            + data especial
          </button>
        )}
      </div>

      <ErrorBox message={error} />
      {canEdit && (
        <div className="flex items-center gap-3">
          <button type="button" className="btn-ghost" disabled={saving} onClick={() => void save()}>{saving ? 'Salvando...' : 'Salvar horário'}</button>
          {saved && <span className="text-sm text-emerald-700">Salvo.</span>}
        </div>
      )}
    </div>
  );
}
