'use client';

import { useEffect, useState } from 'react';
import { TENANT_ROLE_LABELS, type TenantRole } from '@delivery360/shared';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';

interface StoreAccess {
  id: string;
  name: string;
  cnpj: string | null;
  slug: string | null;
  role: TenantRole | null;
}

const normalize = (value: string) =>
  value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

export function UserStoresEditor({ tenantId, userId }: { tenantId: string; userId: string }) {
  const endpoint = `/admin/tenants/${tenantId}/users/${userId}/stores`;
  const [stores, setStores] = useState<StoreAccess[] | null>(null);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [role, setRole] = useState<'MANAGER' | 'OWNER'>('MANAGER');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let current = true;
    api<StoreAccess[]>(endpoint)
      .then((data) => { if (current) setStores(data); })
      .catch((err: Error) => { if (current) setError(err.message); });
    return () => { current = false; };
  }, [endpoint]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !selected.length) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const { linked } = await api<{ linked: number }>(endpoint, {
        method: 'POST',
        body: { tenantIds: selected, role },
      });
      setSelected([]);
      setNotice(linked === 1 ? '1 loja vinculada.' : `${linked} lojas vinculadas.`);
      setStores(await api<StoreAccess[]>(endpoint));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível atualizar os vínculos.');
    } finally {
      setSaving(false);
    }
  }

  if (!stores) return error ? <ErrorBox message={error} /> : <Spinner />;

  const term = normalize(query);
  const digits = query.replace(/\D/g, '');
  const linkedStores = stores.filter((store) => store.role !== null);
  const available = stores.filter((store) => !store.role && (
    normalize(store.name).includes(term) ||
    normalize(store.slug ?? '').includes(term) ||
    (/^[\d.\/\s-]+$/.test(query) && digits && store.cnpj?.includes(digits))
  ));

  return (
    <form className="mt-3 space-y-3 rounded-xl border border-zinc-200 p-4" onSubmit={save}>
      <div>
        <h3 className="font-semibold">Acesso às lojas</h3>
        <p className="text-zinc-500">O usuário acessará as lojas selecionadas com o mesmo login.</p>
      </div>
      <ul aria-label="Lojas vinculadas" className="flex flex-wrap gap-2">
        {linkedStores.map((store) => (
          <li key={store.id} className="rounded-lg bg-zinc-100 px-2 py-1">
            {store.name} · {store.role && TENANT_ROLE_LABELS[store.role]}
          </li>
        ))}
      </ul>
      <fieldset disabled={saving} className="space-y-3">
        <label className="block">
          Buscar lojas disponíveis
          <input className="input mt-1 w-full" type="search" value={query}
            onChange={(event) => setQuery(event.target.value)} placeholder="Nome, CNPJ ou endereço do cardápio" />
        </label>
        <ul className="max-h-56 divide-y overflow-y-auto rounded-lg border border-zinc-200">
          {available.map((store) => (
            <li key={store.id}>
              <label className="flex cursor-pointer items-center gap-3 p-2">
                <input type="checkbox" checked={selected.includes(store.id)} onChange={(event) => {
                  const checked = event.target.checked;
                  setSelected((ids) => checked ? [...ids, store.id] : ids.filter((id) => id !== store.id));
                }} />
                <span>{store.name} <small className="text-zinc-500">{[store.slug, store.cnpj].filter(Boolean).join(' · ')}</small></span>
              </label>
            </li>
          ))}
          {!available.length && <li className="p-2 text-zinc-500">Nenhuma loja disponível para esta busca.</li>}
        </ul>
        <div className="flex flex-wrap items-end gap-3">
          <label>
            Permissão nas novas lojas
            <select className="input mt-1 block" value={role}
              onChange={(event) => setRole(event.target.value === 'OWNER' ? 'OWNER' : 'MANAGER')}>
              <option value="MANAGER">{TENANT_ROLE_LABELS.MANAGER}</option>
              <option value="OWNER">{TENANT_ROLE_LABELS.OWNER}</option>
            </select>
          </label>
          <button className="btn-primary" disabled={!selected.length} type="submit">
            {saving ? 'Vinculando…' : `Vincular lojas (${selected.length})`}
          </button>
        </div>
      </fieldset>
      {notice && <p role="status" className="text-emerald-700">{notice}</p>}
      {error && <ErrorBox message={error} />}
    </form>
  );
}
