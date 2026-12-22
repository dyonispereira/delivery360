'use client';

import { useEffect, useState } from 'react';
import { formatBRL, parseBRL, sameCity, zoneCities, zoneCity } from '@delivery360/shared';
import { CityField } from '@/components/city-field';
import { ErrorBox, Spinner, Toggle } from '@/components/ui';
import { api } from '@/lib/api';
import type { Zone } from './types';

interface Draft {
  name: string;
  city: string;
  fee: string;
}
const feeText = (cents: number) => formatBRL(cents).replace('R$', '').trim();

/** Bairros com taxa, separados por cidade. Bairro sem cidade é da cidade da loja. */
export function ZonesEditor({ canEdit }: { canEdit: boolean }) {
  const [zones, setZones] = useState<Zone[] | null>(null);
  const [storeCity, setStoreCity] = useState<string | null>(null);
  const [mode, setMode] = useState<string>('ZONE');
  const [draft, setDraft] = useState<Draft>({ name: '', city: '', fee: '' });
  const [editing, setEditing] = useState<{ id: string } & Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = () => api<Zone[]>('/cardapio/zones', { tenant: true }).then(setZones).catch((e) => setError(e.message));
  useEffect(() => {
    void load();
    api<{ city: string | null; deliveryFeeMode: string }>('/cardapio/store', { tenant: true })
      .then((s) => {
        setStoreCity(s.city);
        setMode(s.deliveryFeeMode);
      })
      .catch(() => undefined);
  }, []);

  async function run(fn: () => Promise<unknown>) {
    if (saving) return false;
    setSaving(true);
    setError(null);
    try {
      await fn();
      await load();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro.');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const feeCents = parseBRL(draft.fee || '0');
    if (feeCents === null) return setError('Taxa inválida.');
    const ok = await run(() => api('/cardapio/zones', { method: 'POST', body: { name: draft.name, city: draft.city.trim(), feeCents }, tenant: true }));
    // Mantém a cidade: o dono costuma cadastrar vários bairros da mesma cidade seguidos.
    if (ok) setDraft({ ...draft, name: '', fee: '' });
  }

  async function saveEdit() {
    if (!editing) return;
    const feeCents = parseBRL(editing.fee || '0');
    if (feeCents === null) return setError('Taxa inválida.');
    const ok = await run(() => api(`/cardapio/zones/${editing.id}`, { method: 'PATCH', body: { name: editing.name, city: editing.city.trim(), feeCents }, tenant: true }));
    if (ok) setEditing(null);
  }

  if (!zones) return error ? <ErrorBox message={error} /> : <Spinner />;

  const cities = zoneCities(zones, storeCity);
  const noCity = zones.filter((z) => !zoneCity(z, storeCity));
  // Cada bairro entra no primeiro grupo da cidade dele.
  const groupOf = (z: Zone) => cities.find((c) => sameCity(zoneCity(z, storeCity), c));
  const groups = [
    ...cities.map((c) => ({ city: c, list: zones.filter((z) => groupOf(z) === c) })),
    ...(noCity.length ? [{ city: '', list: noCity }] : []),
  ];

  return (
    <div className="card max-w-5xl space-y-3">
      <div>
        <h2 className="font-semibold">Bairros e taxas</h2>
        <p className="text-sm text-zinc-500">
          Cada bairro é de uma cidade. O cliente e o atendente só veem os bairros da cidade do endereço. Deixe a cidade em branco para usar a da loja
          {storeCity ? ` (${storeCity})` : ''}. Bairro desligado não aparece.
        </p>
        {mode === 'DISTANCE' && (
          <p className="mt-2 rounded-lg bg-amber-50 p-2 text-sm text-amber-800">
            A loja está cobrando só por distância: esta lista não está sendo usada. Escolha &quot;Por bairro&quot; ou &quot;Bairro e distância&quot; acima para usar.
          </p>
        )}
      </div>
      {canEdit && (
        <form onSubmit={add} className="grid gap-2 sm:grid-cols-[1fr_1fr_7rem_auto]">
          <input className="input" placeholder="Bairro" aria-label="Bairro" required value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          <CityField label="Cidade/UF" placeholder={storeCity ? `Cidade/UF (${storeCity})` : 'Cidade/UF (ex.: Sinop - MT)'} near={storeCity} value={draft.city} onChange={(city) => setDraft((d) => ({ ...d, city }))} />
          <input className="input" placeholder="Taxa (R$)" aria-label="Taxa (R$)" inputMode="decimal" value={draft.fee} onChange={(e) => setDraft({ ...draft, fee: e.target.value })} />
          <button className="btn-primary" disabled={saving}>{saving ? 'Salvando...' : 'Adicionar'}</button>
        </form>
      )}
      <ErrorBox message={error} />
      {zones.length === 0 ? (
        <p className="text-sm text-zinc-500">Nenhum bairro cadastrado. Sem bairro e sem taxa por distância, a loja só aceita retirada.</p>
      ) : (
        groups.map((g) => (
          <div key={g.city || '-'}>
            <h3 className="text-sm font-semibold text-zinc-700">
              {g.city || 'Sem cidade (cadastre a cidade da loja em Loja)'} <span className="font-normal text-zinc-500">· {g.list.length} {g.list.length === 1 ? 'bairro' : 'bairros'}</span>
            </h3>
            <ul className="divide-y divide-zinc-100">
              {g.list.map((z) =>
                editing?.id === z.id ? (
                  <li key={z.id} className="grid gap-2 py-2 text-sm sm:grid-cols-[1fr_1fr_6rem_auto]">
                    <input className="input" aria-label="Bairro" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
                    <CityField label="Cidade/UF" placeholder={storeCity ?? 'Cidade/UF'} near={storeCity} value={editing.city} onChange={(city) => setEditing((z) => z && { ...z, city })} />
                    <input className="input" aria-label="Taxa (R$)" inputMode="decimal" value={editing.fee} onChange={(e) => setEditing({ ...editing, fee: e.target.value })} />
                    <div className="flex items-center gap-2">
                      <button type="button" className="btn-primary" disabled={saving} onClick={() => void saveEdit()}>{saving ? 'Salvando...' : 'Salvar'}</button>
                      <button type="button" className="text-xs text-zinc-500 hover:underline" onClick={() => setEditing(null)}>Cancelar</button>
                    </div>
                  </li>
                ) : (
                  <li key={z.id} className="flex items-center gap-3 py-2 text-sm">
                    <span className="flex-1 font-medium">{z.name}</span>
                    <span className="text-zinc-600">{formatBRL(z.feeCents)}</span>
                    <Toggle checked={z.active} disabled={!canEdit} onChange={(v) => run(() => api(`/cardapio/zones/${z.id}`, { method: 'PATCH', body: { active: v }, tenant: true }))} />
                    {canEdit && (
                      <>
                        <button className="text-xs text-zinc-900 underline underline-offset-4" onClick={() => setEditing({ id: z.id, name: z.name, city: z.city, fee: feeText(z.feeCents) })}>
                          Editar
                        </button>
                        <button className="text-xs text-red-600 hover:underline" onClick={() => window.confirm(`Apagar ${z.name}?`) && run(() => api(`/cardapio/zones/${z.id}`, { method: 'DELETE', tenant: true }))}>
                          Apagar
                        </button>
                      </>
                    )}
                  </li>
                ),
              )}
            </ul>
          </div>
        ))
      )}
    </div>
  );
}
