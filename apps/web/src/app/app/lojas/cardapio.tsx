'use client';

import { useEffect, useState } from 'react';
import { formatBRL, type CatalogDiffRow } from '@delivery360/shared';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { api, session } from '@/lib/api';
import { useLoad, Without, type StoreRef } from './shared';

interface Diff {
  sourceId: string | null;
  without: string[];
  stores: StoreRef[];
  products: number;
  targets: { tenantId: string; name: string; rows: CatalogDiffRow[] }[];
}
const keyOf = (tenantId: string, r: CatalogDiffRow) => `${tenantId}|${r.productId}`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** Limite da API por envio. */
const MAX_ITEMS = 300;

/** Copiar cardápio: escolhe a loja modelo, confere o que falta nas outras e copia só o que marcar. */
export function Cardapio() {
  const [source, setSource] = useState(() => session.getTenantId() ?? '');
  return <Differences key={source} wanted={source} onSource={setSource} />;
}

function Differences({ wanted, onSource }: { wanted: string; onSource: (id: string) => void }) {
  const { data, error, reload } = useLoad<Diff>(`/minhas-lojas/cardapio${wanted ? `?origem=${wanted}` : ''}`);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // Lista nova (outra loja ou depois de copiar): começa sem nada marcado.
  useEffect(() => {
    setPicked(new Set());
    setConfirming(false);
  }, [data]);

  // A API escolhe outra loja quando a pedida não serve de modelo.
  const source = data?.sourceId ?? '';
  const stores = data?.stores ?? [];
  const change = (keys: string[], on: boolean) => {
    setConfirming(false);
    setPicked((old) => {
      const next = new Set(old);
      for (const k of keys) if (on) next.add(k); else next.delete(k);
      return next;
    });
  };
  const chosen = data?.targets.flatMap((t) => t.rows.filter((r) => picked.has(keyOf(t.tenantId, r))).map((r) => ({ store: t, row: r }))) ?? [];
  const news = chosen.filter((c) => c.row.kind === 'NEW').length;

  async function copy() {
    setSaving(true);
    setSaveError(null);
    setDone(null);
    try {
      const r = await api<{ created: number; updated: number; stores: number }>('/minhas-lojas/cardapio/copiar', {
        method: 'POST',
        body: { origem: source, itens: chosen.map((c) => ({ destino: c.store.tenantId, productId: c.row.productId, signature: c.row.signature })) },
      });
      setDone(`Pronto: ${plural(r.created, 'produto novo', 'produtos novos')} e ${plural(r.updated, 'produto com preço atualizado', 'produtos com preço atualizado')} em ${plural(r.stores, 'loja', 'lojas')}.`);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : 'Não foi possível copiar.');
    } finally {
      setSaving(false);
      reload();
    }
  }

  return (
    <div className="space-y-4">
      <div className="card space-y-3">
        <label className="block max-w-sm">
          <span className="label">Loja modelo</span>
          <select className="input" value={source} disabled={saving || !data} onChange={(e) => onSource(e.target.value)}>
            <option value="" disabled>Escolha a loja</option>
            {stores.map((s) => (
              <option key={s.tenantId} value={s.tenantId}>{s.name}</option>
            ))}
          </select>
        </label>
        <p className="text-sm text-zinc-600">
          Veja o que as outras lojas têm de diferente desta e marque o que quer copiar. Produto que só existe na outra loja fica como está. Promoções, preços do iFood e a ligação com o estoque não são copiados: o
          custo da ficha técnica vai como valor fixo.
        </p>
      </div>
      <ErrorBox message={saveError ?? error} />
      {done && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{done}</p>}
      {!data ? (
        !error && <Spinner label="Comparando os cardápios..." />
      ) : !data.targets.length ? (
        <p className="card text-sm text-zinc-600">Para copiar, você precisa de duas lojas com o módulo Cardápio.</p>
      ) : (
        data.targets.map((t) => {
          const free = t.rows.filter((r) => !r.blocked);
          const group = (kind: CatalogDiffRow['kind']) => free.filter((r) => r.kind === kind).map((r) => keyOf(t.tenantId, r));
          return (
            <section key={t.tenantId} className="card overflow-hidden p-0">
              <div className="flex flex-wrap items-center gap-3 p-4">
                <h2 className="font-semibold">{t.name}</h2>
                {t.rows.length === 0 && <Badge tone="green">Igual à loja modelo</Badge>}
                {([['PRICE', 'preço diferente', 'preços diferentes'], ['NEW', 'produto que falta', 'produtos que faltam']] as const).map(([kind, one, many]) => {
                  const keys = group(kind);
                  if (!keys.length) return null;
                  const all = keys.every((k) => picked.has(k));
                  return (
                    <label key={kind} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={all} disabled={saving} onChange={() => change(keys, !all)} />
                      {plural(keys.length, one, many)}
                    </label>
                  );
                })}
              </div>
              {t.rows.length > 0 && (
                <ul className="max-h-96 divide-y divide-zinc-100 overflow-y-auto border-t border-zinc-100 text-sm">
                  {t.rows.map((r) => {
                    const k = keyOf(t.tenantId, r);
                    return (
                      <li key={k}>
                        <label className={`flex items-start gap-3 px-4 py-2.5 ${r.blocked ? 'text-zinc-500' : 'cursor-pointer hover:bg-orange-50/40'}`}>
                          <input type="checkbox" className="mt-1" checked={picked.has(k)} disabled={!!r.blocked || saving} onChange={(e) => change([k], e.target.checked)} />
                          <span className="min-w-0 flex-1">
                            <span className="font-medium">{r.name}</span> <span className="text-xs text-zinc-500">{r.category}</span>
                            {r.changes.map((c) => (
                              <span key={c.targetId} className="block text-xs text-zinc-600">
                                {c.option ?? 'Preço'}: {formatBRL(c.fromCents)} → <strong>{formatBRL(c.toCents)}</strong>
                              </span>
                            ))}
                            {r.blocked && <span className="block text-xs text-amber-700">{r.blocked}</span>}
                          </span>
                          {r.kind === 'NEW' && <span className="whitespace-nowrap">{formatBRL(r.priceCents)} <Badge>Novo</Badge></span>}
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })
      )}
      {data && chosen.length > 0 && (
        <div className="card sticky bottom-[calc(5.5rem+env(safe-area-inset-bottom))] z-10 flex md:bottom-3 flex-wrap items-center gap-3 p-4" data-testid="copiar-barra">
          <p className="text-sm">
            <strong>{plural(news, 'produto novo', 'produtos novos')}</strong> e <strong>{plural(chosen.length - news, 'mudança de preço', 'mudanças de preço')}</strong> em{' '}
            {[...new Set(chosen.map((c) => c.store.name))].join(', ')}. Vale na hora para os clientes.
          </p>
          <div className="ml-auto flex gap-2">
            {chosen.length > MAX_ITEMS ? (
              <span className="text-sm text-amber-700">Marque até {MAX_ITEMS} de cada vez.</span>
            ) : confirming ? (
              <>
                <button type="button" className="btn-ghost" disabled={saving} onClick={() => setConfirming(false)}>Voltar</button>
                <button type="button" className="btn-primary" disabled={saving} onClick={() => void copy()}>{saving ? 'Copiando…' : 'Confirmar'}</button>
              </>
            ) : (
              <button type="button" className="btn-primary" onClick={() => setConfirming(true)}>Copiar para as lojas</button>
            )}
          </div>
        </div>
      )}
      {data && <Without names={data.without} module="Cardápio" />}
    </div>
  );
}
