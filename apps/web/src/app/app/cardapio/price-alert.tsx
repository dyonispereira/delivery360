'use client';

import { useState } from 'react';
import { formatBRL, type ItemIncrease, type ProductImpact } from '@delivery360/shared';
import { api } from '@/lib/api';

export interface PriceAlert {
  items: ItemIncrease[];
  products: ProductImpact[];
}

const pct = (bps: number | null) => (bps == null ? '—' : `${(bps / 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`);

/**
 * Depois de lançar uma compra mais cara: quais insumos subiram, quais pratos perderam margem
 * e o preço que devolve a margem de antes (o dono decide se usa).
 */
export function PriceAlertCard({ alert, onClose }: { alert: PriceAlert; onClose: () => void }) {
  const [saving, setSaving] = useState<string | null>(null);
  const [applied, setApplied] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);

  async function usePrice(p: ProductImpact) {
    if (!p.suggestedPriceCents || saving) return;
    setSaving(p.id);
    setError(null);
    try {
      await api(`/cardapio/products/${p.id}`, { method: 'PATCH', tenant: true, body: { priceCents: p.suggestedPriceCents } });
      setApplied((a) => ({ ...a, [p.id]: p.suggestedPriceCents! }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível mudar o preço.');
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="card space-y-3 border-l-4 border-l-amber-500" data-testid="price-alert" role="status">
      <div className="flex items-start gap-2">
        <div className="mr-auto">
          <h3 className="font-semibold text-amber-800">Insumo mais caro nesta compra</h3>
          <p className="text-sm text-zinc-600">
            {alert.items.map((i) => `${i.name} subiu ${pct(i.upBps)} (${formatBRL(i.beforeCents)} → ${formatBRL(i.paidCents)})`).join(' · ')}
          </p>
        </div>
        <button className="btn-ghost shrink-0" onClick={onClose}>Fechar</button>
      </div>
      {alert.products.length === 0 ? (
        <p className="text-sm text-zinc-500">Nenhum prato do cardápio usa esses itens na ficha técnica.</p>
      ) : (
        <>
          <p className="text-sm text-zinc-700">
            {alert.products.length === 1 ? 'Este prato perdeu margem' : `Estes ${alert.products.length} pratos perderam margem`} (margem = preço menos o custo da ficha):
          </p>
          <ul className="divide-y divide-zinc-100 text-sm">
            {alert.products.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                <span className="mr-auto font-medium">{p.name}</span>
                <span className="text-zinc-600">
                  custo {formatBRL(p.costBeforeCents)} → <strong>{formatBRL(p.costAfterCents)}</strong>
                </span>
                <span className="text-zinc-600">
                  margem {pct(p.marginBeforeBps)} → <strong className="text-red-700">{pct(p.marginAfterBps)}</strong>
                </span>
                {applied[p.id] ? (
                  <span className="font-semibold text-emerald-700">Preço novo: {formatBRL(applied[p.id])}</span>
                ) : p.suggestedPriceCents ? (
                  <button className="btn-primary px-3 py-1 text-xs" disabled={saving === p.id} onClick={() => usePrice(p)}>
                    {saving === p.id ? 'Salvando…' : `Vender a ${formatBRL(p.suggestedPriceCents)} (hoje ${formatBRL(p.priceCents)})`}
                  </button>
                ) : (
                  <span className="text-xs text-zinc-500">Confira o preço no cardápio</span>
                )}
              </li>
            ))}
          </ul>
          <p className="text-xs text-zinc-500">O preço sugerido devolve a margem de antes da compra. Só muda se você clicar.</p>
        </>
      )}
      {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
    </div>
  );
}
