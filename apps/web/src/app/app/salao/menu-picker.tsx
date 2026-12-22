'use client';

import { CloseX } from '@/components/ui';
import { Icon } from '@/components/icons';
import { useMemo, useState } from 'react';
import { formatBRL, type PublicProduct } from '@delivery360/shared';

export interface CartLine {
  key: string;
  product: PublicProduct;
  quantity: number;
  optionIds: string[];
  notes: string;
}

export const lineUnit = (l: CartLine) =>
  l.product.priceCents +
  l.product.optionGroups.flatMap((g) => g.options).filter((o) => l.optionIds.includes(o.id)).reduce((s, o) => s + o.priceCents, 0);

export const lineOptions = (l: CartLine) =>
  l.product.optionGroups.flatMap((g) => g.options).filter((o) => l.optionIds.includes(o.id)).map((o) => o.name);

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Cardápio do garçom: busca, categorias e toque rápido; produto com escolhas abre a folha de opções. */
export function MenuPicker({
  categories,
  topIds,
  cart,
  onAdd,
}: {
  categories: { id: string; name: string; products: PublicProduct[] }[];
  topIds: string[];
  cart: CartLine[];
  onAdd: (line: Omit<CartLine, 'key'>) => void;
}) {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<string>('top');
  const [open, setOpen] = useState<PublicProduct | null>(null);

  const all = useMemo(() => categories.flatMap((c) => c.products), [categories]);
  const top = useMemo(() => topIds.map((id) => all.find((p) => p.id === id)).filter((p): p is PublicProduct => !!p).slice(0, 8), [topIds, all]);
  const list = q.trim()
    ? all.filter((p) => norm(p.name).includes(norm(q.trim())))
    : cat === 'top' && top.length
      ? // Os mais pedidos primeiro e o resto logo depois: dá para vender sem trocar de categoria.
        [...top, ...all.filter((p) => !top.includes(p))].slice(0, 40)
      : (categories.find((c) => c.id === cat)?.products ?? categories[0]?.products ?? []);
  const inCart = (id: string) => cart.filter((l) => l.product.id === id).reduce((s, l) => s + l.quantity, 0);

  function tap(p: PublicProduct) {
    if (!p.available) return;
    if (p.optionGroups.length === 0) onAdd({ product: p, quantity: 1, optionIds: [], notes: '' });
    else setOpen(p);
  }

  return (
    <div>
      <div className="relative mb-3">
        <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-zinc-500" />
        <input className="input min-h-11 pl-10 md:min-h-10" placeholder="Buscar no cardápio..." value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar no cardápio" />
      </div>
      {!q.trim() && (
        <div className="-mx-3 mb-3 flex gap-2 overflow-x-auto px-3 pb-1">
          {top.length > 0 && (
            <Chip active={cat === 'top'} onClick={() => setCat('top')}>
              Mais pedidos
            </Chip>
          )}
          {categories.map((c) => (
            <Chip key={c.id} active={cat === c.id || (cat === 'top' && !top.length && c.id === categories[0]?.id)} onClick={() => setCat(c.id)}>
              {c.name}
            </Chip>
          ))}
        </div>
      )}
      {list.length === 0 && <p className="py-8 text-center text-sm text-zinc-500">Nada encontrado.</p>}
      {/* No celular do garçom, lista; na tela do balcão, quadro de toque com a foto. */}
      <ul className="overflow-hidden rounded-2xl border border-zinc-200 bg-white max-md:divide-y max-md:divide-zinc-200 md:grid md:grid-cols-[repeat(auto-fill,minmax(8.75rem,1fr))] md:gap-2.5 md:overflow-visible md:rounded-none md:border-0 md:bg-transparent">
        {list.map((p) => {
          const n = inCart(p.id);
          return (
            <li key={p.id} className="md:flex">
              <button
                type="button"
                disabled={!p.available}
                onClick={() => tap(p)}
                className={`relative flex w-full items-center gap-3 bg-white px-3 py-3 text-left transition active:scale-[0.97] disabled:opacity-50 md:flex-col md:items-stretch md:gap-0 md:overflow-hidden md:rounded-2xl md:border md:p-0 md:shadow-soft md:hover:-translate-y-0.5 md:hover:shadow-lift ${
                  n > 0 ? 'md:border-orange-600 md:ring-1 md:ring-orange-600' : 'md:border-zinc-200/70 md:hover:border-orange-300'
                }`}
              >
                {p.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={p.imageUrl} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover md:h-[5.5rem] md:w-full md:rounded-none" />
                ) : (
                  <span aria-hidden className="num flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-xl text-zinc-500 md:h-[5.5rem] md:w-full md:rounded-none md:text-3xl">
                    {p.name.trim().slice(0, 1).toUpperCase()}
                  </span>
                )}
                <span className="min-w-0 flex-1 md:px-2.5 md:pb-2 md:pt-1.5">
                  <span className="block text-sm font-medium leading-snug max-md:truncate md:line-clamp-2">{p.name}</span>
                  <span className="block text-sm text-zinc-600">
                    {p.available ? formatBRL(p.priceCents) : 'Esgotado'}
                    {p.optionGroups.some((g) => g.minSelect > 0) && <span className="text-xs text-zinc-500"> +escolhas</span>}
                  </span>
                </span>
                {n > 0 ? (
                  <span key={n} className="num pulse-ok flex h-8 min-w-8 items-center justify-center rounded-full bg-[image:var(--grad-ember)] px-2 text-base text-white md:absolute md:right-1.5 md:top-1.5">{n}</span>
                ) : (
                  <span aria-hidden className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-300 text-zinc-700 md:hidden">
                    <Icon name="plus" className="h-4 w-4" />
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {open && (
        <OptionsSheet
          product={open}
          onClose={() => setOpen(null)}
          onAdd={(line) => {
            onAdd(line);
            setOpen(null);
          }}
        />
      )}
    </div>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`min-h-10 shrink-0 rounded-full border px-3.5 text-sm font-medium transition active:scale-95 md:min-h-8 ${active ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200 bg-white text-zinc-700 hover:border-orange-300'}`}
    >
      {children}
    </button>
  );
}

/** Folha de opções (sabores, ponto, adicionais) e observação do item, como na loja, mas direta. */
function OptionsSheet({ product: p, onClose, onAdd }: { product: PublicProduct; onClose: () => void; onAdd: (line: Omit<CartLine, 'key'>) => void }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [qty, setQty] = useState(1);
  const [notes, setNotes] = useState('');
  const missing = p.optionGroups.filter((g) => picked.filter((id) => g.options.some((o) => o.id === id)).length < g.minSelect);
  const unit = p.priceCents + p.optionGroups.flatMap((g) => g.options).filter((o) => picked.includes(o.id)).reduce((s, o) => s + o.priceCents, 0);

  function toggle(groupId: string, optionId: string) {
    const g = p.optionGroups.find((x) => x.id === groupId)!;
    const inGroup = picked.filter((id) => g.options.some((o) => o.id === id));
    if (picked.includes(optionId)) return setPicked(picked.filter((id) => id !== optionId));
    if (g.maxSelect === 1) return setPicked([...picked.filter((id) => !inGroup.includes(id)), optionId]);
    if (inGroup.length >= g.maxSelect) return;
    setPicked([...picked, optionId]);
  }

  return (
    <div className="veil fixed inset-0 z-40 flex items-end justify-center">
      <div className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5 pb-6" role="dialog" aria-label={p.name}>
        <div className="mb-3 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-bold">{p.name}</h3>
            <p className="text-sm text-zinc-500">{formatBRL(p.priceCents)}</p>
          </div>
          <CloseX onClick={onClose} />
        </div>
        {p.optionGroups.map((g) => {
          const count = picked.filter((id) => g.options.some((o) => o.id === id)).length;
          return (
            <section key={g.id} className="mb-4">
              <div className="mb-2 flex items-center justify-between">
                <h4 className="font-semibold">{g.name}</h4>
                <span className={`rounded-full px-2 py-0.5 text-xs ${g.minSelect > count ? 'bg-amber-100 text-amber-800' : 'bg-zinc-100 text-zinc-600'}`}>
                  {g.minSelect > 0 ? 'Obrigatório · ' : ''}
                  {g.maxSelect === 1 ? 'escolha 1' : `até ${g.maxSelect}`}
                </span>
              </div>
              <div className="grid gap-2">
                {g.options.map((o) => {
                  const on = picked.includes(o.id);
                  return (
                    <button
                      key={o.id}
                      type="button"
                      disabled={!o.available}
                      onClick={() => toggle(g.id, o.id)}
                      className={`flex items-center justify-between rounded-xl border px-3 py-3 text-left text-sm transition disabled:opacity-40 ${on ? 'border-zinc-900 bg-zinc-50 font-semibold' : 'border-zinc-200'}`}
                    >
                      <span>
                        {on ? '✓ ' : ''}
                        {o.name}
                        {!o.available && ' (esgotado)'}
                      </span>
                      {o.priceCents > 0 && <span className="text-zinc-500">+ {formatBRL(o.priceCents)}</span>}
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
        <label className="label" htmlFor="item-notes">Observação para a cozinha</label>
        <input id="item-notes" className="input mb-4" placeholder="Ex.: sem cebola, bem passado" value={notes} maxLength={300} onChange={(e) => setNotes(e.target.value)} />
        <div className="flex items-center gap-3">
          <div className="flex items-center rounded-xl border border-zinc-200">
            <button className="px-4 py-3 text-lg" onClick={() => setQty(Math.max(1, qty - 1))} aria-label="Menos">−</button>
            <span className="w-6 text-center font-bold">{qty}</span>
            <button className="px-4 py-3 text-lg" onClick={() => setQty(Math.min(50, qty + 1))} aria-label="Mais">+</button>
          </div>
          <button
            className="btn-primary flex-1 py-3 text-base"
            disabled={missing.length > 0}
            onClick={() => onAdd({ product: p, quantity: qty, optionIds: picked, notes: notes.trim() })}
          >
            {missing.length ? `Escolha: ${missing[0].name}` : `Adicionar · ${formatBRL(unit * qty)}`}
          </button>
        </div>
      </div>
    </div>
  );
}
