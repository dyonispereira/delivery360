'use client';

import { useCallback, useEffect, useState } from 'react';
import { activePromoPrice, CHANNEL_LABELS, convertStockQty, costOfMilli, costSheet, prepItemCost, resultTone, STOCK_UNIT_SHORT, stockMeasureOptions, stockUnitCost, toMilli, type CostItem, type Prep, type StockItem, type StockUnit, DEFAULT_RATES, discountPct, formatBRL, parseBRL, type ChannelPrices, type FinanceRates } from '@delivery360/shared';
import { CostSheetEditor, type RatesInfo } from './cost-sheet';
import { ComboEditor } from './combo-editor';
import { Badge, ConfirmButton, ErrorBox, Spinner, Toggle } from '@/components/ui';
import { api } from '@/lib/api';
import type { Category, Group, Option, Product } from './types';
import { ImageField } from '@/components/image-field';
import { Popup } from '@/components/popup';

const toMoney = (cents: number) => (cents / 100).toFixed(2).replace('.', ',');
/** ISO → valor do campo datetime-local (hora local). */
const toLocalInput = (iso: string | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

export function MenuEditor({ canEdit }: { canEdit: boolean }) {
  const [menu, setMenu] = useState<Category[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Celular: mostra as setas de ordem no lugar do liga e desliga. */
  const [sorting, setSorting] = useState(false);
  const [newCategory, setNewCategory] = useState('');
  const [editing, setEditing] = useState<{ product: Partial<Product> & { categoryId: string } } | null>(null);
  const [rates, setRates] = useState<RatesInfo | null>(null);
  /** Combo aberto no editor de combos (null = criando um novo). */
  const [combo, setCombo] = useState<{ product: Product | null } | null>(null);
  /** Categoria sendo renomeada no próprio lugar. */
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [ordering, setOrdering] = useState(false);

  useEffect(() => {
    if (!canEdit) return;
    api<RatesInfo>('/cardapio/cost-rates', { tenant: true }).then(setRates).catch(() => undefined);
  }, [canEdit]);

  const load = useCallback(async () => {
    try {
      setMenu(await api<Category[]>('/cardapio/menu', { tenant: true }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao carregar.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // ?produto=<id> (vindo do CMV por prato): abre direto a edição daquele produto, uma vez só.
  useEffect(() => {
    const url = new URL(window.location.href);
    const id = url.searchParams.get('produto');
    if (!menu || !id) return;
    url.searchParams.delete('produto');
    window.history.replaceState(null, '', url);
    const product = menu.flatMap((c) => c.products).find((p) => p.id === id);
    if (!product || !canEdit) return;
    if (product.isCombo) setCombo({ product });
    else setEditing({ product });
  }, [menu, canEdit]);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro.');
    }
  }

  /** Setas ↑ ↓: troca com o vizinho e grava a lista inteira de uma vez (a loja online segue a mesma ordem). */
  async function move(url: string, ids: string[], index: number, dir: -1 | 1) {
    const to = index + dir;
    if (ordering || to < 0 || to >= ids.length) return;
    const next = [...ids];
    [next[index], next[to]] = [next[to], next[index]];
    setOrdering(true);
    setError(null);
    try {
      setMenu(await api<Category[]>(url, { method: 'PUT', body: { ids: next }, tenant: true }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao mudar a ordem.');
      await load();
    } finally {
      setOrdering(false);
    }
  }

  if (!menu) return error ? <ErrorBox message={error} /> : <Spinner />;

  // Mantém o editor aberto com os dados mais novos depois de cada alteração.
  const editingProduct = editing?.product.id
    ? menu.flatMap((c) => c.products).find((p) => p.id === editing.product.id) ?? editing.product
    : editing?.product;

  return (
    <div>
      <div className="space-y-4">
        <ErrorBox message={error} />
        {canEdit && (
          <form
            className="flex flex-wrap gap-2 md:flex-nowrap"
            onSubmit={(e) => {
              e.preventDefault();
              void run(() => api('/cardapio/categories', { method: 'POST', body: { name: newCategory }, tenant: true })).then(() => setNewCategory(''));
            }}
          >
            <input className="input" placeholder="Nova categoria (ex.: Pizzas, Bebidas)" required value={newCategory} onChange={(e) => setNewCategory(e.target.value)} />
            <button className="btn-ghost flex-1 whitespace-nowrap">Criar categoria</button>
            <button
              type="button"
              className="btn-primary flex-1 whitespace-nowrap"
              onClick={() => {
                setEditing(null);
                setCombo({ product: null });
              }}
            >
              Criar combo
            </button>
          </form>
        )}
        {canEdit && menu.length > 0 && (
          <button type="button" className={`${sorting ? 'btn-dark' : 'btn-ghost'} w-full md:hidden`} aria-pressed={sorting} onClick={() => setSorting(!sorting)}>
            {sorting ? 'Pronto, voltar ao cardápio' : 'Mudar a ordem dos itens'}
          </button>
        )}
        {menu.length === 0 && <div className="card text-sm text-zinc-500">Comece criando uma categoria e depois os produtos.</div>}
        {menu.map((c, ci) => (
          <section key={c.id} className="card space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              {canEdit && menu.length > 1 && (
                <OrderArrows
                  sorting={sorting}
                  label={`categoria ${c.name}`}
                  disabled={ordering}
                  first={ci === 0}
                  last={ci === menu.length - 1}
                  onMove={(dir) => move('/cardapio/categories/order', menu.map((x) => x.id), ci, dir)}
                />
              )}
              {renaming?.id === c.id ? (
                <form
                  className="flex items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const name = renaming.name.trim();
                    if (name) void run(() => api(`/cardapio/categories/${c.id}`, { method: 'PATCH', body: { name }, tenant: true })).then(() => setRenaming(null));
                  }}
                >
                  <input className="input h-8 py-1" autoFocus required value={renaming.name} onChange={(e) => setRenaming({ id: c.id, name: e.target.value })} />
                  <button className="text-xs font-semibold text-zinc-900 underline underline-offset-4">Salvar</button>
                  <button type="button" className="text-xs text-zinc-500 hover:underline" onClick={() => setRenaming(null)}>
                    Cancelar
                  </button>
                </form>
              ) : (
                <h2 className="font-semibold">{c.name}</h2>
              )}
              {!c.active && <Badge tone="amber">Oculta</Badge>}
              <div className="ml-auto flex items-center gap-3 text-xs max-md:ml-0 max-md:w-full max-md:gap-5 max-md:text-sm">
                {canEdit && (
                  <>
                    <label className="flex items-center gap-2 text-zinc-600">
                      Visível
                      <Toggle checked={c.active} onChange={(v) => run(() => api(`/cardapio/categories/${c.id}`, { method: 'PATCH', body: { active: v }, tenant: true }))} />
                    </label>
                    <button className="text-zinc-600 hover:underline" onClick={() => setRenaming({ id: c.id, name: c.name })}>
                      Renomear
                    </button>
                    <ConfirmButton
                      question={`Apagar a categoria ${c.name}?`}
                      className="text-red-600 hover:underline"
                      onConfirm={() => run(() => api(`/cardapio/categories/${c.id}`, { method: 'DELETE', tenant: true }))}
                    />
                  </>
                )}
              </div>
            </div>
            <ul className="divide-y divide-zinc-100">
              {c.products.map((p, pi) => (
                <li key={p.id} className="flex items-center gap-3 py-2">
                  {canEdit && c.products.length > 1 && (
                    <OrderArrows
                      sorting={sorting}
                      label={p.name}
                      disabled={ordering}
                      first={pi === 0}
                      last={pi === c.products.length - 1}
                      onMove={(dir) => move(`/cardapio/categories/${c.id}/products/order`, c.products.map((x) => x.id), pi, dir)}
                    />
                  )}
                  {p.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={p.imageUrl} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" />
                  ) : (
                    <div className="h-12 w-12 shrink-0 rounded-lg bg-zinc-100" />
                  )}
                  <button
                    className="min-w-0 flex-1 text-left"
                    onClick={() => {
                      if (p.isCombo && canEdit) {
                        setEditing(null);
                        setCombo({ product: p });
                      } else {
                        setCombo(null);
                        setEditing({ product: p });
                      }
                    }}
                  >
                    <div className="font-medium">
                      {p.name} {p.isCombo && <Badge tone="green">Combo</Badge>} {!p.active && <Badge tone="amber">Fora do cardápio</Badge>}
                    </div>
                    <div className="text-xs text-zinc-500">
                      {formatBRL(p.priceCents)}
                      {activePromoPrice(p) != null && (
                        <span className="ml-1 rounded bg-[var(--brand-solid)]/10 px-1.5 py-0.5 font-medium text-orange-700">
                          por {formatBRL(activePromoPrice(p)!)} (−{discountPct(p.priceCents, activePromoPrice(p)!)}%)
                        </span>
                      )}
                      {p.promoPriceCents != null && activePromoPrice(p) == null && <span className="ml-1 text-zinc-400">· promoção fora do período</span>}
                      {p.pdvCode && ` · PDV ${p.pdvCode}`}
                      {p.isCombo
                        ? ` · ${p.optionGroups.map((g) => g.name).join(' + ')}`
                        : p.optionGroups.length > 0 && ` · ${p.optionGroups.length} grupo(s) de adicionais`}
                      {canEdit && !p.isCombo && <MarginChip product={p} rates={rates ?? DEFAULT_RATES} />}
                    </div>
                  </button>
                  <label className={`flex items-center gap-2 text-xs text-zinc-600 max-md:flex-col max-md:gap-1 ${sorting ? 'max-md:hidden' : ''}`}>
                    {p.available ? 'Disponível' : 'Esgotado'}
                    <Toggle checked={p.available} onChange={(v) => run(() => api(`/cardapio/products/${p.id}/available`, { method: 'PATCH', body: { available: v }, tenant: true }))} />
                  </label>
                </li>
              ))}
            </ul>
            {canEdit && (
              <button className="text-sm text-zinc-900 underline underline-offset-4" onClick={() => {
                  setCombo(null);
                  setEditing({ product: { categoryId: c.id } });
                }}>
                + Adicionar produto
              </button>
            )}
          </section>
        ))}
      </div>

      {combo && (
        <ComboEditor
          key={combo.product?.id ?? 'novo-combo'}
          combo={combo.product}
          categories={menu}
          rates={rates}
          onClose={() => setCombo(null)}
          onSaved={async () => {
            await load();
            setCombo(null);
          }}
        />
      )}

      {editing && editingProduct && (
        <ProductEditor
          key={editingProduct.id ?? 'novo'}
          product={editingProduct as Partial<Product> & { categoryId: string }}
          categories={menu}
          canEdit={canEdit}
          rates={rates}
          onClose={() => setEditing(null)}
          onSaved={async (p) => {
            await load();
            // Produto novo continua aberto para cadastrar os adicionais; edição salva fecha a janela.
            setEditing(editingProduct.id ? null : { product: p });
          }}
          onChanged={load}
        />
      )}
    </div>
  );
}

/** Botões ↑ ↓ para mudar a ordem (categoria ou produto). No celular só aparecem, e maiores, com "Mudar a ordem" ligado. */
function OrderArrows({ sorting, label, first, last, disabled, onMove }: { sorting: boolean; label: string; first: boolean; last: boolean; disabled: boolean; onMove: (dir: -1 | 1) => void }) {
  const cls = 'flex h-10 w-10 items-center justify-center rounded bg-zinc-100 text-sm md:h-6 md:w-6 md:bg-transparent md:text-xs text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-30 disabled:hover:bg-transparent';
  return (
    <div className={`shrink-0 gap-1 md:flex md:flex-col md:gap-0 ${sorting ? 'flex' : 'hidden'}`}>
      <button type="button" className={cls} aria-label={`Subir ${label}`} title="Subir" disabled={disabled || first} onClick={() => onMove(-1)}>
        ▲
      </button>
      <button type="button" className={cls} aria-label={`Descer ${label}`} title="Descer" disabled={disabled || last} onClick={() => onMove(1)}>
        ▼
      </button>
    </div>
  );
}

function ProductEditor({
  product,
  categories,
  canEdit,
  rates,
  onClose,
  onSaved,
  onChanged,
}: {
  product: Partial<Product> & { categoryId: string };
  categories: Category[];
  canEdit: boolean;
  rates: RatesInfo | null;
  onClose: () => void;
  onSaved: (p: Product) => Promise<void>;
  onChanged: () => Promise<void>;
}) {
  const isNew = !product.id;
  const [form, setForm] = useState({
    name: product.name ?? '',
    description: product.description ?? '',
    price: product.priceCents != null ? toMoney(product.priceCents) : '',
    imageUrl: product.imageUrl ?? '',
    categoryId: product.categoryId,
    active: product.active ?? true,
    manageStock: product.manageStock ?? true,
  });
  const [promoOn, setPromoOn] = useState(product.promoPriceCents != null);
  const [promo, setPromo] = useState({
    price: product.promoPriceCents != null ? toMoney(product.promoPriceCents) : '',
    starts: toLocalInput(product.promoStartsAt),
    ends: toLocalInput(product.promoEndsAt),
  });
  const [costItems, setCostItems] = useState(product.costItems ?? []);
  const [extraCostBps, setExtraCostBps] = useState(product.extraCostBps ?? 0);
  const [pdvCode, setPdvCode] = useState(product.pdvCode ?? '');
  const [ncm, setNcm] = useState(product.ncm ?? '');
  const [cfop, setCfop] = useState(product.cfop ?? '');
  const [prices, setPrices] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(product.channelPrices ?? {}).map(([k, v]) => [k, toMoney(v as number)])),
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const activeChannels = (rates?.channels ?? []).filter((c) => c.active);
  const channelPrices: ChannelPrices = Object.fromEntries(
    Object.entries(prices)
      .map(([k, v]) => [k, v.trim() ? parseBRL(v) : null])
      .filter(([, v]) => v !== null),
  );

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const priceCents = parseBRL(form.price);
    if (priceCents === null) return setError('Preço inválido.');
    const promoPriceCents = promoOn ? parseBRL(promo.price) : null;
    if (promoOn && promoPriceCents === null) return setError('Preço promocional inválido.');
    setBusy(true);
    setError(null);
    const body = {
      name: form.name,
      description: form.description || undefined,
      priceCents,
      imageUrl: form.imageUrl || undefined,
      categoryId: form.categoryId,
      active: form.active,
      manageStock: form.manageStock,
      costItems: costItems.filter((i) => i.name.trim()),
      extraCostBps,
      pdvCode: pdvCode.trim(),
      ncm,
      cfop,
      promoPriceCents,
      promoStartsAt: promoOn ? fromLocalInput(promo.starts) : null,
      promoEndsAt: promoOn ? fromLocalInput(promo.ends) : null,
      // Só os apps ativos; vazio = mesmo preço da loja.
      ...(canEdit && rates ? { channelPrices } : {}),
    };
    try {
      const saved = isNew
        ? await api<Product>('/cardapio/products', { method: 'POST', body, tenant: true })
        : await api<Product>(`/cardapio/products/${product.id}`, { method: 'PATCH', body, tenant: true });
      await onSaved({ ...saved, optionGroups: product.optionGroups ?? [] });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!product.id) return;
    try {
      await api(`/cardapio/products/${product.id}`, { method: 'DELETE', tenant: true });
      await onChanged();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao apagar.');
    }
  }

  return (
    <Popup
      size="xl"
      title={isNew ? 'Novo produto' : 'Editar produto'}
      subtitle={form.name.trim() || product.name}
      onClose={onClose}
      footer={
        canEdit && (
          <div className="space-y-2">
            <ErrorBox message={error} />
            <div className="flex items-center gap-2">
              <button type="submit" form="product-form" className="btn-primary" disabled={busy}>{busy ? 'Salvando...' : 'Salvar'}</button>
              <button type="button" className="btn-ghost" onClick={onClose}>Cancelar</button>
              {!isNew && <ConfirmButton question="Apagar? Pedidos antigos continuam no histórico." className="btn-ghost ml-auto text-red-600" onConfirm={remove} />}
            </div>
          </div>
        )
      }
    >
      <form id="product-form" onSubmit={save} className="grid gap-x-8 gap-y-3 lg:grid-cols-2">
        <div className="min-w-0 space-y-3">
        <div>
          <label className="label" htmlFor="product-name">Nome</label>
          <input id="product-name" className="input" required autoFocus={isNew} disabled={!canEdit} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </div>
        <div>
          <label className="label">Descrição</label>
          <textarea className="input" rows={2} disabled={!canEdit} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="label">Preço (R$)</label>
            <input className="input" required inputMode="decimal" disabled={!canEdit} value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
          </div>
          <div>
            <label className="label">Categoria</label>
            <select className="input" disabled={!canEdit} value={form.categoryId} onChange={(e) => setForm({ ...form, categoryId: e.target.value })}>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
        </div>
        {(canEdit || promoOn) && (
          <PromoFields
            on={promoOn}
            onToggle={setPromoOn}
            value={promo}
            onChange={setPromo}
            canEdit={canEdit}
            priceCents={parseBRL(form.price) ?? 0}
            costItems={costItems}
            extraCostBps={extraCostBps}
            rates={rates}
          />
        )}
        <div>
          <label className="label">Foto do produto</label>
          <ImageField value={form.imageUrl} disabled={!canEdit} onChange={(imageUrl) => setForm({ ...form, imageUrl })} hint="Foto quadrada fica melhor. JPG, PNG ou WebP." />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" disabled={!canEdit} checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />
          Aparece no cardápio
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" disabled={!canEdit} checked={form.manageStock} onChange={(e) => setForm({ ...form, manageStock: e.target.checked })} />
          <span>Gerenciar estoque na venda<span className="block text-xs text-zinc-500">Usa os itens vinculados na ficha técnica. Se faltar saldo, a venda continua.</span></span>
        </label>
        </div>
        <div className="min-w-0 space-y-3">
        {canEdit && (
          <CostSheetEditor
            priceCents={parseBRL(form.price) ?? 0}
            items={costItems}
            extraCostBps={extraCostBps}
            rates={rates}
            channelPrices={channelPrices}
            onChange={(items, extra) => {
              setCostItems(items);
              setExtraCostBps(extra);
            }}
          />
        )}
        {canEdit && activeChannels.length > 0 && (
          <div>
            <span className="label">Preço nos apps (R$)</span>
            <div className="grid grid-cols-3 gap-2">
              {activeChannels.map((c) => (
                <div key={c.channel}>
                  <label className="text-xs text-zinc-500" htmlFor={`price-${c.channel}`}>{CHANNEL_LABELS[c.channel]}</label>
                  <input
                    id={`price-${c.channel}`}
                    className="input"
                    inputMode="decimal"
                    placeholder={form.price || '0,00'}
                    value={prices[c.channel] ?? ''}
                    onChange={(e) => setPrices({ ...prices, [c.channel]: e.target.value })}
                  />
                </div>
              ))}
            </div>
            <p className="mt-1 text-xs text-zinc-500">Vazio = mesmo preço da loja própria.</p>
          </div>
        )}
        <div>
          <label className="label" htmlFor="pdv-code">Código PDV</label>
          <input
            id="pdv-code"
            className="input"
            disabled={!canEdit}
            placeholder="Ex.: XB01"
            maxLength={40}
            value={pdvCode}
            onChange={(e) => setPdvCode(e.target.value.replace(/\s/g, ''))}
          />
          <p className="mt-1 text-xs text-zinc-500">Use o mesmo código no iFood, 99Food e Keeta: assim o pedido do app cai no produto certo, com a receita separada por canal.</p>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="label" htmlFor="prod-ncm">NCM (nota fiscal)</label>
            <input id="prod-ncm" className="input" disabled={!canEdit} inputMode="numeric" maxLength={8} placeholder="Padrão da loja" value={ncm} onChange={(e) => setNcm(e.target.value.replace(/\D/g, ''))} />
          </div>
          <div>
            <label className="label" htmlFor="prod-cfop">CFOP</label>
            <input id="prod-cfop" className="input" disabled={!canEdit} inputMode="numeric" maxLength={4} placeholder="Padrão da loja" value={cfop} onChange={(e) => setCfop(e.target.value.replace(/\D/g, ''))} />
          </div>
          <p className="col-span-2 text-xs text-zinc-500">Só para a NFC-e. Vazio usa o padrão de PDV &gt; Nota fiscal. Ex.: bebida em lata costuma ter NCM 22021000 e CFOP 5405; confirme com o contador.</p>
        </div>
        {!canEdit && <ErrorBox message={error} />}
        </div>
      </form>

      {!isNew && product.id && <GroupsEditor productId={product.id} groups={product.optionGroups ?? []} canEdit={canEdit} onChanged={onChanged} categories={categories} isCombo={!!product.isCombo} />}
      {isNew && <p className="text-xs text-zinc-500">Salve o produto para cadastrar os adicionais (bordas, tamanhos, extras).</p>}
    </Popup>
  );
}

function GroupsEditor({
  productId,
  groups,
  canEdit,
  onChanged,
  categories,
  isCombo,
}: {
  productId: string;
  groups: Group[];
  canEdit: boolean;
  onChanged: () => Promise<void>;
  categories: Category[];
  isCombo: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [copyFrom, setCopyFrom] = useState('');
  const [copying, setCopying] = useState(false);
  // Grupos dos outros produtos (combo só copia de combo), para "Copiar grupo de outro produto".
  const sources = categories
    .flatMap((c) => c.products)
    .filter((p) => p.id !== productId && !!p.isCombo === isCombo && (p.optionGroups ?? []).length > 0);
  const [newGroup, setNewGroup] = useState({ name: '', minSelect: '0', maxSelect: '1' });

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await onChanged();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro.');
      return false;
    }
  }

  /** Grupo com o formulário de nova opção aberto, e opção sendo editada. */
  const [adding, setAdding] = useState<string | null>(null);
  const [editingOption, setEditingOption] = useState<string | null>(null);
  const [preps, setPreps] = useState<Prep[]>([]);
  const [stock, setStock] = useState<StockItem[]>([]);
  useEffect(() => {
    if (!canEdit) return;
    api<Prep[]>('/cardapio/preparos', { tenant: true }).then(setPreps).catch(() => undefined);
    api<StockItem[]>('/estoque/itens', { tenant: true }).then(setStock).catch(() => undefined);
  }, [canEdit]);

  const rule = (g: Group) =>
    g.minSelect === 0 ? `Opcional, até ${g.maxSelect}` : g.minSelect === g.maxSelect ? `Obrigatório, escolher ${g.minSelect}` : `Escolher de ${g.minSelect} a ${g.maxSelect}`;

  return (
    <div className="space-y-3 border-t border-zinc-100 pt-4">
      <h3 className="font-semibold">Adicionais</h3>
      {groups.length === 0 && <p className="text-sm text-zinc-500">Nenhum grupo. Ex.: &quot;Borda&quot; (obrigatório, 1) ou &quot;Extras&quot; (opcional, até 3).</p>}
      {groups.map((g) => (
        <div key={g.id} className="rounded-lg border border-zinc-200 p-3">
          <div className="flex items-center gap-2">
            <div className="flex-1">
              <div className="text-sm font-medium">{g.name}</div>
              <div className="text-xs text-zinc-500">{rule(g)}</div>
            </div>
            {canEdit && (
              <ConfirmButton question={`Apagar o grupo ${g.name}?`} onConfirm={() => run(() => api(`/cardapio/groups/${g.id}`, { method: 'DELETE', tenant: true }))} />
            )}
          </div>
          <ul className="mt-2 space-y-1">
            {g.options.map((o) =>
              editingOption === o.id ? (
                <li key={o.id}>
                  <OptionForm
                    initial={o}
                    preps={preps}
                    stock={stock}
                    submitLabel="Salvar"
                    onCancel={() => setEditingOption(null)}
                    onSubmit={(body) => run(() => api(`/cardapio/options/${o.id}`, { method: 'PATCH', body, tenant: true })).then((ok) => { if (ok) setEditingOption(null); return ok; })}
                  />
                </li>
              ) : (
                <li key={o.id} className="flex items-center gap-2 text-sm">
                  {o.imageUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={o.imageUrl} alt="" className="h-7 w-7 shrink-0 rounded object-cover" />
                  )}
                  <span className={`flex-1 ${o.available ? '' : 'text-zinc-400 line-through'}`}>{o.name}</span>
                  <span className="text-xs text-zinc-500">
                    {o.priceCents ? `+ ${formatBRL(o.priceCents)}` : 'grátis'}
                    {canEdit && <OptionCostLabel option={o} stock={stock} />}
                    {canEdit && (o.pdvCode ? ` · PDV ${o.pdvCode}` : '')}
                  </span>
                  {canEdit && (
                    <button type="button" className="text-xs text-zinc-500 underline hover:text-zinc-800" onClick={() => setEditingOption(o.id)}>
                      Editar
                    </button>
                  )}
                  <Toggle checked={o.available} disabled={!canEdit} onChange={(v) => run(() => api(`/cardapio/options/${o.id}`, { method: 'PATCH', body: { available: v }, tenant: true }))} />
                  {canEdit && (
                    <button className="text-xs text-zinc-400 hover:text-red-600" aria-label={`Apagar ${o.name}`} onClick={() => run(() => api(`/cardapio/options/${o.id}`, { method: 'DELETE', tenant: true }))}>
                      ✕
                    </button>
                  )}
                </li>
              ),
            )}
          </ul>
          {canEdit &&
            (adding === g.id ? (
              <div className="mt-2">
                <OptionForm
                  preps={preps}
                  stock={stock}
                  submitLabel="Adicionar"
                  onCancel={() => setAdding(null)}
                  onSubmit={(body) => run(() => api(`/cardapio/groups/${g.id}/options`, { method: 'POST', body, tenant: true }))}
                />
              </div>
            ) : (
              <button className="mt-2 text-xs text-zinc-900 underline underline-offset-4" onClick={() => setAdding(g.id)}>
                + Opção
              </button>
            ))}
        </div>
      ))}
      {canEdit && sources.length > 0 && (
        <div className="rounded-lg bg-zinc-50 p-3">
          <label className="text-xs text-zinc-500" htmlFor="copy-group">
            Copiar grupo de outro produto
          </label>
          <div className="mt-1 flex gap-2">
            <select id="copy-group" className="input flex-1" value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
              <option value="">Escolha o grupo...</option>
              {sources.map((p) => (
                <optgroup key={p.id} label={p.name}>
                  {(p.optionGroups ?? []).map((g) => (
                    <option key={g.id} value={g.id}>
                      {p.name}: {g.name} ({g.options.length} {g.options.length === 1 ? 'opção' : 'opções'})
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <button
              type="button"
              className="btn-ghost"
              disabled={!copyFrom || copying}
              onClick={() => {
                setCopying(true);
                void run(() => api(`/cardapio/products/${productId}/groups/copy`, { method: 'POST', body: { groupId: copyFrom }, tenant: true }))
                  .then((ok) => ok && setCopyFrom(''))
                  .finally(() => setCopying(false));
              }}
            >
              {copying ? 'Copiando...' : 'Copiar'}
            </button>
          </div>
          <p className="mt-1 text-xs text-zinc-500">Vem com todas as opções, preços e custos. É uma cópia: mudar aqui não muda no outro produto.</p>
        </div>
      )}
      {canEdit && (
        <form
          className="grid grid-cols-[1fr_1fr_auto] items-end gap-2 max-md:[&>:first-child]:col-span-full md:grid-cols-[1fr_64px_64px_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() =>
              api(`/cardapio/products/${productId}/groups`, {
                method: 'POST',
                body: { name: newGroup.name, minSelect: Number(newGroup.minSelect), maxSelect: Number(newGroup.maxSelect) },
                tenant: true,
              }),
            ).then(() => setNewGroup({ name: '', minSelect: '0', maxSelect: '1' }));
          }}
        >
          <div>
            <label className="text-xs text-zinc-500">Novo grupo</label>
            <input className="input" placeholder="Ex.: Borda" required value={newGroup.name} onChange={(e) => setNewGroup({ ...newGroup, name: e.target.value })} />
          </div>
          <div>
            <label className="text-xs text-zinc-500">Mín.</label>
            <input className="input" type="number" min={0} value={newGroup.minSelect} onChange={(e) => setNewGroup({ ...newGroup, minSelect: e.target.value })} />
          </div>
          <div>
            <label className="text-xs text-zinc-500">Máx.</label>
            <input className="input" type="number" min={1} value={newGroup.maxSelect} onChange={(e) => setNewGroup({ ...newGroup, maxSelect: e.target.value })} />
          </div>
          <button className="btn-ghost">Criar</button>
        </form>
      )}
      <ErrorBox message={error} />
    </div>
  );
}

/** Preço de/por: preço promocional, período e quanto a margem cai pela ficha técnica. */
function PromoFields({
  on,
  onToggle,
  value,
  onChange,
  canEdit,
  priceCents,
  costItems,
  extraCostBps,
  rates,
}: {
  on: boolean;
  onToggle: (v: boolean) => void;
  value: { price: string; starts: string; ends: string };
  onChange: (v: { price: string; starts: string; ends: string }) => void;
  canEdit: boolean;
  priceCents: number;
  costItems: Product['costItems'];
  extraCostBps: number;
  rates: RatesInfo | null;
}) {
  const promoCents = parseBRL(value.price);
  const valid = promoCents != null && promoCents > 0 && promoCents < priceCents;
  const items = (costItems ?? []).filter((i) => i.name.trim());
  const r = rates ?? DEFAULT_RATES;
  const before = items.length ? costSheet(priceCents, items, r, extraCostBps) : null;
  const after = items.length && valid ? costSheet(promoCents!, items, r, extraCostBps) : null;
  return (
    <fieldset className="rounded-lg border border-zinc-200 p-3">
      <label className="flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" disabled={!canEdit} checked={on} onChange={(e) => onToggle(e.target.checked)} />
        Preço promocional (de/por)
      </label>
      {on && (
        <div className="mt-3 space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="promo-price">Por (R$)</label>
              <input id="promo-price" className="input" inputMode="decimal" disabled={!canEdit} value={value.price} onChange={(e) => onChange({ ...value, price: e.target.value })} />
            </div>
            <div className="flex items-end pb-2 text-sm">
              {valid ? (
                <span>
                  De <s>{formatBRL(priceCents)}</s> · selo <b>−{discountPct(priceCents, promoCents!)}%</b>
                </span>
              ) : (
                value.price && <span className="text-red-600">Precisa ser menor que {formatBRL(priceCents)}.</span>
              )}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="label" htmlFor="promo-start">Começa (opcional)</label>
              <input id="promo-start" type="datetime-local" className="input" disabled={!canEdit} value={value.starts} onChange={(e) => onChange({ ...value, starts: e.target.value })} />
            </div>
            <div>
              <label className="label" htmlFor="promo-end">Termina (opcional)</label>
              <input id="promo-end" type="datetime-local" className="input" disabled={!canEdit} value={value.ends} onChange={(e) => onChange({ ...value, ends: e.target.value })} />
            </div>
          </div>
          <p className="text-xs text-zinc-500">Sem datas, vale até você desmarcar. Na loja aparece o preço riscado e o selo de desconto.</p>
          {before && after && (
            <p className={`rounded-lg p-2 text-sm ${after.profitCents < 0 ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900'}`} role="status">
              {after.profitCents < 0 ? (
                <>
                  <b>Abaixo do custo:</b> cada unidade dá prejuízo de {formatBRL(-after.profitCents)} pela ficha técnica.
                </>
              ) : (
                <>
                  Com {formatBRL(promoCents!)} a margem cai de <b>{before.resultPct?.toLocaleString('pt-BR')}%</b> para{' '}
                  <b>{after.resultPct?.toLocaleString('pt-BR')}%</b>: lucro de {formatBRL(after.profitCents)} por unidade (era {formatBRL(before.profitCents)}).
                </>
              )}
            </p>
          )}
          {!before && valid && <p className="text-xs text-zinc-500">Preencha a ficha técnica para ver quanto a margem cai com a promoção.</p>}
        </div>
      )}
    </fieldset>
  );
}

/** Na lista de produtos: CMV % e lucro por unidade, para bater o olho. */
function MarginChip({ product, rates }: { product: Product; rates: FinanceRates }) {
  const items = product.costItems ?? [];
  if (items.length === 0) return <span className="ml-2 rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-500">sem ficha técnica</span>;
  // Na promoção, a margem do preço que está valendo.
  const s = costSheet(activePromoPrice(product) ?? product.priceCents, items, rates, product.extraCostBps ?? 0);
  // CMV pela faixa do CMV; lucro pelo sinal (positivo verde, negativo vermelho). Texto junto: não depende só da cor.
  const cmvTone = s.cmvHealth === 'good' ? 'bg-emerald-50 text-emerald-700' : s.cmvHealth === 'attention' ? 'bg-amber-50 text-amber-800' : 'bg-red-50 text-red-700';
  const profitTone = { positive: 'bg-emerald-50 text-emerald-700', negative: 'bg-red-50 text-red-700', neutral: 'bg-zinc-100 text-zinc-600' }[resultTone(s.profitCents)];
  const cmvLabel = { good: 'saudável', attention: 'no limite', high: 'alto', none: '' }[s.cmvHealth];
  return (
    <>
      <span className={`ml-2 inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium ${cmvTone}`} title="CMV: custo da ficha técnica sobre o preço">
        CMV {s.cmvPct?.toLocaleString('pt-BR')}%{cmvLabel && ` (${cmvLabel})`}
      </span>
      <span className={`ml-1 inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium ${profitTone}`} title="Lucro estimado por unidade: preço menos ficha, impostos, taxas e outras despesas do produto">
        {s.profitCents < 0 ? 'prejuízo' : 'lucro'} {formatBRL(s.profitCents)} ({s.resultPct?.toLocaleString('pt-BR')}%)
      </span>
    </>
  );
}

interface OptionBody {
  name: string;
  priceCents: number;
  costCents: number;
  /** Porção ligada ao estoque ou a um preparo; vazio = custo digitado. */
  costItems: CostItem[];
  pdvCode: string;
  /** null apaga a foto. */
  imageUrl: string | null;
}

/** Na lista do grupo: o custo e de onde vem. Porção ligada sem custo aparece como pendente (não conta como zero). */
function OptionCostLabel({ option, stock }: { option: Option; stock: StockItem[] }) {
  const link = option.costItems?.find((i) => i.stockItemId || i.prepId);
  if (!link) return <> · custo {formatBRL(option.costCents ?? 0)}</>;
  const unit = stock.find((x) => x.id === link.stockItemId)?.unit;
  const portion = link.stockItemId ? `${portionText(link.stockQty ?? 1, unit)} de ${link.name}` : `${(link.prepQty ?? 1).toLocaleString('pt-BR')} ${link.name}`;
  if (!option.costCents) return <span className="text-amber-800"> · custo pendente ({portion} sem custo)</span>;
  return <> · custo {formatBRL(option.costCents)} ({portion})</>;
}

type CostSource = 'MANUAL' | 'STOCK' | 'PREP';

/** Porção para editar: 0,05 kg abre como 50 g. */
function initialPortion(qty: number, unit: StockUnit): { stockQty: string; stockUnit: StockUnit } {
  const small = (unit === 'KG' || unit === 'L') && qty < 1;
  const value = small ? qty * 1000 : qty;
  return { stockQty: value.toLocaleString('pt-BR', { maximumFractionDigits: 3 }), stockUnit: small ? (unit === 'KG' ? 'G' : 'ML') : unit };
}

/** Porção na medida mais natural: 0,05 kg vira "50 g", 0,2 L vira "200 ml". */
function portionText(qty: number, unit?: StockUnit) {
  const n = (v: number) => v.toLocaleString('pt-BR', { maximumFractionDigits: 3 });
  if ((unit === 'KG' || unit === 'L') && qty < 1) return `${n(qty * 1000)} ${unit === 'KG' ? 'g' : 'ml'}`;
  return unit ? `${n(qty)} ${STOCK_UNIT_SHORT[unit]}` : n(qty);
}

/**
 * Formulário de uma opção de adicional, no próprio grupo (sem janelas do navegador).
 * O custo pode ser digitado ou vir de uma porção do estoque (ex.: 50 g de bacon) ou de um preparo:
 * aí ele acompanha o preço de compra e a venda baixa a porção do estoque.
 */
function OptionForm({
  initial,
  preps,
  stock,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial?: { name: string; priceCents: number; costCents?: number; costItems?: CostItem[]; pdvCode?: string | null; imageUrl?: string | null };
  preps: Prep[];
  stock: StockItem[];
  submitLabel: string;
  /** Devolve true quando gravou: aí o formulário limpa para a próxima opção. */
  onSubmit: (body: OptionBody) => Promise<boolean>;
  onCancel: () => void;
}) {
  const link = initial?.costItems?.find((i) => i.stockItemId || i.prepId);
  const qtyText = (n?: number) => (n ?? 1).toLocaleString('pt-BR', { maximumFractionDigits: 3 });
  const blank = { name: '', price: '', cost: '', pdvCode: '', imageUrl: '', source: 'MANUAL' as CostSource, stockItemId: '', stockQty: '', stockUnit: 'UN' as StockUnit, prepId: '', prepQty: '1' };
  const [f, setF] = useState(() =>
    initial
      ? {
          ...blank,
          name: initial.name,
          price: toMoney(initial.priceCents),
          cost: toMoney(initial.costCents ?? 0),
          pdvCode: initial.pdvCode ?? '',
          imageUrl: initial.imageUrl ?? '',
          ...(link?.stockItemId
            ? { source: 'STOCK' as CostSource, stockItemId: link.stockItemId, ...initialPortion(link.stockQty ?? 1, stock.find((x) => x.id === link.stockItemId)?.unit ?? 'UN') }
            : link?.prepId
              ? { source: 'PREP' as CostSource, prepId: link.prepId, prepQty: qtyText(link.prepQty) }
              : {}),
        }
      : blank,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Aceita 1,5 ou 1.5 (e 1.000,5). */
  const num = (t: string) => {
    const v = t.trim();
    return Number(v.includes(',') ? v.replace(/\./g, '').replace(',', '.') : v);
  };

  const item = stock.find((x) => x.id === f.stockItemId);
  const prep = preps.find((p) => p.id === f.prepId);
  /** Quantidade da porção na medida do item do estoque (ex.: 50 g num item em kg = 0,05). */
  const stockQty = item ? convertStockQty(num(f.stockQty), f.stockUnit, item.unit) : NaN;
  const linkedCost: number | null =
    f.source === 'STOCK' ? (item && stockQty > 0 && stockUnitCost(item) ? costOfMilli(toMilli(stockQty), stockUnitCost(item)) : null)
      : f.source === 'PREP' ? (prep && num(f.prepQty) > 0 && prep.unitCostCents ? prepItemCost(prep.unitCostCents, num(f.prepQty)) : null)
        : null;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const name = f.name.trim();
    const priceCents = parseBRL(f.price || '0');
    if (!name) return setError('Informe o nome da opção.');
    if (priceCents === null) return setError('Preço inválido. Ex.: 4,50');
    let costCents = 0;
    let costItems: CostItem[] = [];
    if (f.source === 'STOCK') {
      if (!item) return setError('Escolha o item do estoque.');
      if (!(stockQty > 0)) return setError('Informe a porção do adicional (ex.: 50 g).');
      costItems = [{ name: item.name, kind: 'INGREDIENT', costCents: 0, stockItemId: item.id, stockQty: Math.round(stockQty * 1000) / 1000 }];
    } else if (f.source === 'PREP') {
      if (!prep) return setError('Escolha o preparo.');
      if (!(num(f.prepQty) > 0)) return setError('Informe quantas unidades do preparo vão no adicional.');
      costItems = [{ name: prep.name, kind: 'INGREDIENT', costCents: 0, prepId: prep.id, prepQty: num(f.prepQty) }];
    } else {
      const typed = parseBRL(f.cost || '0');
      if (typed === null) return setError('Custo inválido. Ex.: 1,50');
      costCents = typed;
    }
    setError(null);
    setSaving(true);
    const ok = await onSubmit({ name, priceCents, costCents, costItems, pdvCode: f.pdvCode.trim(), imageUrl: f.imageUrl || null });
    setSaving(false);
    if (ok && !initial) setF(blank);
  }

  return (
    <form onSubmit={submit} className="space-y-2 rounded-lg bg-zinc-50 p-3">
      <div>
        <label className="text-xs text-zinc-500">Nome da opção</label>
        <input className="input" autoFocus placeholder="Ex.: Catupiry, Bacon extra" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="text-xs text-zinc-500">Preço (R$)</label>
          <input className="input" inputMode="decimal" placeholder="0 = grátis" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value })} />
        </div>
        <div>
          <label className="text-xs text-zinc-500" title="O mesmo código usado nos apps (iFood, 99, Keeta)">Código PDV</label>
          <input className="input" placeholder="opcional" value={f.pdvCode} onChange={(e) => setF({ ...f, pdvCode: e.target.value })} />
        </div>
      </div>
      <div className="space-y-1.5">
        <label className="text-xs text-zinc-500" htmlFor="opt-cost-source">Custo (entra no CMV da venda)</label>
        <select id="opt-cost-source" className="input" value={f.source} onChange={(e) => setF({ ...f, source: e.target.value as CostSource })}>
          <option value="MANUAL">Digitar o custo</option>
          {stock.length > 0 && <option value="STOCK">Porção do estoque (baixa na venda)</option>}
          {preps.length > 0 && <option value="PREP">Preparo</option>}
        </select>
        {f.source === 'MANUAL' && (
          <input className="input" aria-label="Custo (R$)" inputMode="decimal" placeholder="0,00" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value })} />
        )}
        {f.source === 'STOCK' && (
          <div className="grid grid-cols-2 gap-1.5 max-md:[&>:first-child]:col-span-full md:grid-cols-[1fr_4.5rem_4rem]">
            <select className="input" aria-label="Item do estoque" value={f.stockItemId} onChange={(e) => setF({ ...f, stockItemId: e.target.value, stockUnit: (stock.find((x) => x.id === e.target.value)?.unit ?? 'UN') as StockUnit })}>
              <option value="">Escolha o item</option>
              {stock.map((x) => (
                <option key={x.id} value={x.id}>{x.name}</option>
              ))}
            </select>
            <input className="input text-right" aria-label="Porção" inputMode="decimal" placeholder="50" value={f.stockQty} onChange={(e) => setF({ ...f, stockQty: e.target.value })} />
            <select className="input px-1" aria-label="Medida da porção" value={f.stockUnit} onChange={(e) => setF({ ...f, stockUnit: e.target.value as StockUnit })} disabled={!item}>
              {stockMeasureOptions(item?.unit ?? 'UN').map((u) => (
                <option key={u} value={u}>{STOCK_UNIT_SHORT[u]}</option>
              ))}
            </select>
          </div>
        )}
        {f.source === 'PREP' && (
          <div className="grid grid-cols-[1fr_4.5rem] gap-1.5">
            <select className="input" aria-label="Preparo" value={f.prepId} onChange={(e) => setF({ ...f, prepId: e.target.value })}>
              <option value="">Escolha o preparo</option>
              {preps.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({formatBRL(p.unitCostCents)} / {p.yieldLabel || 'unidade'})
                </option>
              ))}
            </select>
            <input className="input text-right" aria-label="Quantidade do preparo" inputMode="decimal" value={f.prepQty} onChange={(e) => setF({ ...f, prepQty: e.target.value })} />
          </div>
        )}
        {f.source !== 'MANUAL' && (
          <p className={`text-xs ${linkedCost === null ? 'text-amber-800' : 'text-zinc-600'}`} role="status">
            {linkedCost !== null
              ? `Custo do adicional: ${formatBRL(linkedCost)}. Acompanha o preço de compra${f.source === 'STOCK' ? ' e a venda baixa a porção do estoque' : ''}.`
              : (f.source === 'STOCK' && item && !stockUnitCost(item)) || (f.source === 'PREP' && prep && !prep.unitCostCents)
                ? 'Custo pendente: este item ainda não tem custo. Lance uma compra ou o custo de referência no estoque.'
                : 'Escolha o item e a porção para calcular o custo.'}
          </p>
        )}
      </div>
      <details className="text-xs text-zinc-500" open={!!f.imageUrl}>
        <summary className="cursor-pointer select-none">Foto do adicional (opcional)</summary>
        <div className="mt-2 space-y-1">
          <ImageField value={f.imageUrl} max={600} onChange={(imageUrl) => setF({ ...f, imageUrl })} hint="Aparece pequena na escolha dos adicionais da loja online." />
        </div>
      </details>
      <ErrorBox message={error} />
      <div className="flex gap-2">
        <button className="btn-primary px-3 py-1.5 text-sm" disabled={saving}>
          {saving ? 'Salvando...' : submitLabel}
        </button>
        <button type="button" className="btn-ghost px-3 py-1.5 text-sm" onClick={onCancel}>
          {initial ? 'Cancelar' : 'Fechar'}
        </button>
      </div>
    </form>
  );
}
