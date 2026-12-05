'use client';

import { useEffect, useState } from 'react';
import {
  formatBRL,
  fromMilli,
  parseBRL,
  PREP_UNIT_LABELS,
  STOCK_MOVE_LABELS,
  STOCK_PURCHASE_ACCOUNTS,
  STOCK_UNIT_SHORT,
  type Prep,
  type StockItem,
  type StockMoveKind,
  type StockUnit,
} from '@delivery360/shared';
import { ErrorBox, Spinner } from '@/components/ui';
import { Combobox } from '@/components/combobox';
import { api } from '@/lib/api';

const plain = (v: string) => v.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
/** Aceita 1,5 ou 1.5. */
export const parseQty = (t: string) => {
  const v = t.trim();
  const n = Number(v.includes(',') ? v.replace(/\./g, '').replace(',', '.') : v);
  return Number.isFinite(n) ? n : NaN;
};
export const fmtQty = (milli: number, unit: string) =>
  `${fromMilli(milli).toLocaleString('pt-BR', { maximumFractionDigits: 3 })} ${STOCK_UNIT_SHORT[unit as StockUnit] ?? unit}`;
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
const brDate = (iso: string) => iso.slice(0, 10).split('-').reverse().join('/');

interface Buildable {
  productId: string;
  name: string;
  active: boolean;
  units: number;
  limitedBy: string;
}
interface Purchase {
  id: string;
  supplier: string | null;
  date: string;
  dueDate: string;
  accountCode: string;
  paid: boolean;
  totalCents: number;
  items: { name: string; unit: string; qtyMilli: number; totalCents: number }[];
  cancelledAt: string | null;
}
interface Move {
  id: string;
  kind: StockMoveKind;
  qtyMilli: number;
  unitCostCents: number;
  note: string | null;
  createdAt: string;
}

type Panel = { kind: 'compra' } | { kind: 'producao' } | { kind: 'item'; item: StockItem } | { kind: 'novo' } | null;

/**
 * Estoque: o dono lança a compra (vira conta a pagar na Gestão), produz os preparos e vê o saldo.
 * A venda tira sozinha do estoque pela ficha técnica de cada produto.
 */
export function EstoquePanel() {
  const [items, setItems] = useState<StockItem[] | null>(null);
  const [montar, setMontar] = useState<Buildable[]>([]);
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [preps, setPreps] = useState<Prep[]>([]);
  const [panel, setPanel] = useState<Panel>(null);
  const [error, setError] = useState<string | null>(null);
  const [block, setBlock] = useState<boolean | null>(null);
  const [savingBlock, setSavingBlock] = useState(false);

  const load = async () => {
    try {
      const [i, m, c, p] = await Promise.all([
        api<StockItem[]>('/estoque/itens', { tenant: true }),
        api<Buildable[]>('/estoque/montar', { tenant: true }),
        api<Purchase[]>('/estoque/compras', { tenant: true }),
        api<Prep[]>('/cardapio/preparos', { tenant: true }),
      ]);
      setItems(i);
      setMontar(m);
      setPurchases(c);
      setPreps(p);
      setBlock((await api<{ blockOutOfStock: boolean }>('/cardapio/store', { tenant: true })).blockOutOfStock);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao carregar o estoque.');
    }
  };
  useEffect(() => {
    void load();
  }, []);

  if (!items) return error ? <ErrorBox message={error} /> : <Spinner />;
  const done = async () => {
    setPanel(null);
    await load();
  };
  const totalValue = items.reduce((s, i) => s + Math.max(0, Math.round((i.qtyMilli * i.avgCostCents) / 1000)), 0);
  const low = items.filter((i) => i.qtyMilli < 0 || (i.minQtyMilli != null && i.qtyMilli < i.minQtyMilli));
  const missing = montar.filter((m) => m.active && m.units === 0);
  const toggleBlock = async (next: boolean) => {
    setSavingBlock(true);
    setError(null);
    try {
      setBlock((await api<{ blockOutOfStock: boolean }>('/cardapio/store', { method: 'PUT', tenant: true, body: { blockOutOfStock: next } })).blockOutOfStock);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Erro ao salvar.');
    } finally {
      setSavingBlock(false);
    }
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]">
      <div className="space-y-4">
        <div className="card space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="mr-auto">
              <h2 className="font-semibold">Estoque</h2>
              <p className="text-sm text-zinc-600">
                {items.length} itens · valor parado {formatBRL(totalValue)}
                {low.length > 0 && <span className="text-red-700"> · {low.length} acabando</span>}
              </p>
            </div>
            <button className="btn-primary" onClick={() => setPanel({ kind: 'compra' })}>Lançar compra</button>
            <button className="btn-ghost" onClick={() => setPanel({ kind: 'producao' })} disabled={!preps.length} title={preps.length ? '' : 'Cadastre um preparo na aba Preparos'}>
              Registrar produção
            </button>
            <button className="btn-ghost" onClick={() => setPanel({ kind: 'novo' })}>+ Item</button>
          </div>
          <p className="text-xs text-zinc-500">
            A compra entra no estoque e vira uma conta a pagar na Gestão (não lance de novo lá). A venda tira do estoque pela ficha técnica de cada produto.
          </p>
        </div>

        <div className="card space-y-2">
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={!!block} disabled={block === null || savingBlock} onChange={(e) => void toggleBlock(e.target.checked)} />
            <span>
              <b>Parar de vender quando faltar insumo</b>
              <span className="block text-xs text-zinc-500">
                Ligado: o produto aparece como esgotado na loja, no totem, no salão e no PDV, e o pedido não passa se a quantidade for maior que o estoque.
                Desligado: continua vendendo (o saldo pode ficar negativo) e avisamos aqui.
              </span>
            </span>
          </label>
          {missing.length > 0 && (
            <p className={`rounded-lg px-3 py-2 text-sm ${block ? 'bg-zinc-50 text-zinc-700' : 'bg-red-50 text-red-800'}`}>
              {block ? 'Esgotados por falta de insumo: ' : 'Atenção: vendendo sem insumo no estoque: '}
              {missing.map((m) => m.name).join(', ')}.
            </p>
          )}
          <ErrorBox message={error} />
        </div>

        <div className="card overflow-x-auto p-0">
          {items.length === 0 ? (
            <p className="p-4 text-sm text-zinc-500">Nenhum item ainda. Comece lançando a compra do mercado.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="text-xs text-zinc-500">
                <tr className="border-b border-zinc-100">
                  <th className="px-4 py-2 text-left font-normal">Item</th>
                  <th className="px-2 text-right font-normal">Saldo</th>
                  <th className="px-2 text-right font-normal">Custo médio</th>
                  <th className="px-4 text-right font-normal">Valor</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => {
                  const warn = i.qtyMilli < 0 || (i.minQtyMilli != null && i.qtyMilli < i.minQtyMilli);
                  return (
                    <tr key={i.id} className="cursor-pointer border-b border-zinc-50 hover:bg-zinc-50" onClick={() => setPanel({ kind: 'item', item: i })}>
                      <td className="px-4 py-2">
                        {i.name}
                        {i.prepId && <span className="ml-1 rounded bg-amber-50 px-1 text-[11px] text-amber-800">preparo</span>}
                      </td>
                      <td className={`px-2 text-right ${warn ? 'font-semibold text-red-700' : ''}`}>{fmtQty(i.qtyMilli, i.unit)}</td>
                      <td className="px-2 text-right text-zinc-600">
                        {formatBRL(i.avgCostCents)}/{STOCK_UNIT_SHORT[i.unit]}
                      </td>
                      <td className="px-4 text-right">{formatBRL(Math.max(0, Math.round((i.qtyMilli * i.avgCostCents) / 1000)))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div className="card space-y-2">
          <h3 className="font-semibold">Quanto dá para montar</h3>
          {montar.length === 0 ? (
            <p className="text-sm text-zinc-500">Ligue a ficha técnica dos produtos ao estoque (botões "+ Do estoque" e "+ Preparo") para ver aqui.</p>
          ) : (
            <ul className="divide-y divide-zinc-100 text-sm">
              {montar.map((m) => (
                <li key={m.productId} className="flex items-center justify-between gap-2 py-1.5">
                  <span>{m.name}</span>
                  <span className={m.units === 0 ? 'font-semibold text-red-700' : m.units < 10 ? 'text-amber-800' : ''}>
                    {m.units} un. <span className="text-xs text-zinc-500">(acaba primeiro: {m.limitedBy})</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <PurchasesList purchases={purchases} onChanged={load} />
      </div>

      {panel?.kind === 'compra' && <PurchaseForm items={items} onClose={() => setPanel(null)} onDone={done} />}
      {panel?.kind === 'producao' && <ProductionForm preps={preps} items={items} onClose={() => setPanel(null)} onDone={done} />}
      {panel?.kind === 'novo' && <ItemForm onClose={() => setPanel(null)} onDone={done} />}
      {panel?.kind === 'item' && <ItemDetail key={panel.item.id} item={panel.item} onClose={() => setPanel(null)} onDone={done} />}
    </div>
  );
}

function Aside({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <aside className="card h-fit space-y-4 lg:sticky lg:top-4">
      <div className="flex items-center">
        <h2 className="font-semibold">{title}</h2>
        <button className="ml-auto text-sm text-zinc-500 hover:text-zinc-800" onClick={onClose}>Fechar</button>
      </div>
      {children}
    </aside>
  );
}

interface Line {
  name: string;
  unit: StockUnit;
  qty: string;
  total: string;
}

function PurchaseForm({ items, onClose, onDone }: { items: StockItem[]; onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ supplier: '', date: today(), accountCode: '3.1', paid: true, dueDate: today() });
  const [lines, setLines] = useState<Line[]>([{ name: '', unit: 'KG', qty: '', total: '' }]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const byName = new Map(items.map((i) => [plain(i.name), i]));
  const setLine = (n: number, patch: Partial<Line>) => setLines(lines.map((l, j) => (j === n ? { ...l, ...patch } : l)));
  const filled = lines.filter((l) => l.name.trim());
  const total = filled.reduce((s, l) => s + (parseBRL(l.total || '0') ?? 0), 0);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!filled.length) return setError('Lance pelo menos um item.');
    const body = {
      supplier: f.supplier.trim() || undefined,
      date: f.date,
      accountCode: f.accountCode,
      paid: f.paid,
      dueDate: f.paid ? undefined : f.dueDate,
      items: filled.map((l) => {
        const existing = byName.get(plain(l.name));
        return { ...(existing ? { itemId: existing.id } : { name: l.name.trim(), unit: l.unit }), qty: parseQty(l.qty), totalCents: parseBRL(l.total || '0') ?? 0 };
      }),
    };
    if (body.items.some((i) => !(i.qty > 0))) return setError('Confira a quantidade de cada item.');
    setSaving(true);
    setError(null);
    try {
      await api('/estoque/compras', { method: 'POST', body, tenant: true });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Aside title="Lançar compra" onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="label" htmlFor="pc-supplier">Onde comprou</label>
            <input id="pc-supplier" className="input" placeholder="Ex.: Atacadão" value={f.supplier} onChange={(e) => setF({ ...f, supplier: e.target.value })} />
          </div>
          <div>
            <label className="label" htmlFor="pc-date">Data</label>
            <input id="pc-date" type="date" className="input" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} />
          </div>
        </div>
        <div>
          <span className="label">Itens (como estão na nota)</span>
          <div className="space-y-2">
            <div className="grid grid-cols-[1fr_4.5rem_4.5rem_5.5rem_auto] gap-1.5 text-[11px] text-zinc-500">
              <span>Item</span>
              <span>Qtd.</span>
              <span>Medida</span>
              <span>Total (R$)</span>
              <span className="w-4" />
            </div>
            {lines.map((l, n) => {
              const existing = byName.get(plain(l.name));
              return (
                <div key={n} className="grid grid-cols-[1fr_4.5rem_4.5rem_5.5rem_auto] items-center gap-1.5">
                  <Combobox id={`pc-item-${n}`} placeholder="Ex.: Coxão duro" value={l.name} onChange={(v) => setLine(n, { name: v })} options={items.map((i) => i.name)} />
                  <input className="input px-2 py-1.5 text-right text-sm" aria-label={`Quantidade ${n + 1}`} inputMode="decimal" placeholder="6" value={l.qty} onChange={(e) => setLine(n, { qty: e.target.value })} />
                  {existing ? (
                    <span className="px-1 text-sm text-zinc-600">{STOCK_UNIT_SHORT[existing.unit]}</span>
                  ) : (
                    <select className="input px-1 py-1.5 text-xs" aria-label={`Medida ${n + 1}`} value={l.unit} onChange={(e) => setLine(n, { unit: e.target.value as StockUnit })}>
                      {(Object.keys(PREP_UNIT_LABELS) as StockUnit[]).map((u) => (
                        <option key={u} value={u}>{STOCK_UNIT_SHORT[u]}</option>
                      ))}
                    </select>
                  )}
                  <input className="input px-2 py-1.5 text-right text-sm" aria-label={`Total ${n + 1}`} inputMode="decimal" placeholder="0,00" value={l.total} onChange={(e) => setLine(n, { total: e.target.value })} />
                  <button type="button" className="w-4 text-zinc-400 hover:text-red-600" aria-label={`Remover item ${n + 1}`} onClick={() => setLines(lines.filter((_, j) => j !== n))}>
                    ✕
                  </button>
                </div>
              );
            })}
            <button type="button" className="text-sm text-[var(--brand)] hover:underline" onClick={() => setLines([...lines, { name: '', unit: 'KG', qty: '', total: '' }])}>
              + Item
            </button>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="label" htmlFor="pc-account">Conta no financeiro</label>
            <select id="pc-account" className="input" value={f.accountCode} onChange={(e) => setF({ ...f, accountCode: e.target.value })}>
              {STOCK_PURCHASE_ACCOUNTS.map((a) => (
                <option key={a.code} value={a.code}>{a.code} {a.label}</option>
              ))}
            </select>
          </div>
          <div>
            <span className="label">Pagamento</span>
            <select className="input" aria-label="Pagamento" value={f.paid ? 'pago' : 'prazo'} onChange={(e) => setF({ ...f, paid: e.target.value === 'pago' })}>
              <option value="pago">Já paguei</option>
              <option value="prazo">A prazo (contas a pagar)</option>
            </select>
          </div>
          {!f.paid && (
            <div className="col-span-2">
              <label className="label" htmlFor="pc-due">Vencimento</label>
              <input id="pc-due" type="date" className="input" value={f.dueDate} onChange={(e) => setF({ ...f, dueDate: e.target.value })} />
            </div>
          )}
        </div>
        <p className="rounded-lg bg-zinc-50 p-3 text-sm">
          Total da compra: <b>{formatBRL(total)}</b>. Vai para {f.paid ? 'o caixa como pago' : 'contas a pagar'} em {STOCK_PURCHASE_ACCOUNTS.find((a) => a.code === f.accountCode)?.label}.
        </p>
        <ErrorBox message={error} />
        <button className="btn-primary" disabled={saving}>{saving ? 'Salvando...' : 'Lançar compra'}</button>
      </form>
    </Aside>
  );
}

function ProductionForm({ preps, items, onClose, onDone }: { preps: Prep[]; items: StockItem[]; onClose: () => void; onDone: () => void }) {
  const [prepId, setPrepId] = useState(preps[0]?.id ?? '');
  const [qty, setQty] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const prep = preps.find((p) => p.id === prepId);
  const n = Math.round(parseQty(qty)) || 0;
  const factor = prep && n ? n / prep.yieldQty : 0;
  const byId = new Map(items.map((i) => [i.id, i]));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving || !prep) return;
    if (n < 1) return setError('Informe quantas unidades ficaram prontas.');
    setSaving(true);
    setError(null);
    try {
      await api('/estoque/producao', { method: 'POST', body: { prepId, qty: n }, tenant: true });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Aside title="Registrar produção" onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <div>
          <label className="label" htmlFor="pr-prep">Preparo</label>
          <select id="pr-prep" className="input" value={prepId} onChange={(e) => setPrepId(e.target.value)}>
            {preps.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="pr-qty">Quantos ficaram prontos{prep ? ` (${prep.yieldLabel})` : ''}</label>
          <input id="pr-qty" className="input" inputMode="numeric" placeholder={prep ? String(prep.yieldQty) : '100'} value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} />
        </div>
        {prep && factor > 0 && (
          <div className="rounded-lg bg-zinc-50 p-3 text-sm">
            <p className="mb-1 font-medium">Sai do estoque</p>
            <ul className="space-y-0.5 text-zinc-700">
              {prep.inputs.map((i, k) => {
                const s = i.stockItemId ? byId.get(i.stockItemId) : undefined;
                const milli = Math.round(i.qty * factor * 1000);
                return (
                  <li key={k} className="flex justify-between gap-2">
                    <span>{i.name}</span>
                    <span>{s ? fmtQty(milli, s.unit) : <span className="text-xs text-zinc-500">fora do estoque</span>}</span>
                  </li>
                );
              })}
            </ul>
            <p className="mt-2">
              Entra: <b>{n} {prep.yieldLabel}</b>
            </p>
          </div>
        )}
        <ErrorBox message={error} />
        <button className="btn-primary" disabled={saving}>{saving ? 'Salvando...' : 'Registrar'}</button>
      </form>
    </Aside>
  );
}

function ItemForm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: '', unit: 'UN' as StockUnit, min: '' });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await api('/estoque/itens', { method: 'POST', body: { name: f.name, unit: f.unit, minQty: f.min.trim() ? parseQty(f.min) : undefined }, tenant: true });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }
  return (
    <Aside title="Novo item do estoque" onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <div>
          <label className="label" htmlFor="it-name">Nome</label>
          <input id="it-name" className="input" required placeholder="Ex.: Queijo prato" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="label" htmlFor="it-unit">Medida</label>
            <select id="it-unit" className="input" value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value as StockUnit })}>
              {(Object.keys(PREP_UNIT_LABELS) as StockUnit[]).map((u) => (
                <option key={u} value={u}>{PREP_UNIT_LABELS[u]}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="it-min">Avisar abaixo de</label>
            <input id="it-min" className="input" inputMode="decimal" placeholder="Opcional" value={f.min} onChange={(e) => setF({ ...f, min: e.target.value })} />
          </div>
        </div>
        <p className="text-xs text-zinc-500">O saldo e o custo entram quando você lança a compra.</p>
        <ErrorBox message={error} />
        <button className="btn-primary" disabled={saving}>{saving ? 'Salvando...' : 'Salvar'}</button>
      </form>
    </Aside>
  );
}

function ItemDetail({ item, onClose, onDone }: { item: StockItem; onClose: () => void; onDone: () => void }) {
  const [moves, setMoves] = useState<Move[] | null>(null);
  const [min, setMin] = useState(item.minQtyMilli != null ? String(fromMilli(item.minQtyMilli)).replace('.', ',') : '');
  const [count, setCount] = useState({ qty: '', kind: 'AJUSTE' as 'AJUSTE' | 'PERDA', note: '' });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    api<Move[]>(`/estoque/itens/${item.id}/movimentos`, { tenant: true }).then(setMoves).catch(() => setMoves([]));
  }, [item.id]);

  async function run(fn: () => Promise<unknown>) {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await fn();
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Aside title={item.name} onClose={onClose}>
      <p className="text-sm">
        Saldo <b>{fmtQty(item.qtyMilli, item.unit)}</b> · custo médio {formatBRL(item.avgCostCents)}/{STOCK_UNIT_SHORT[item.unit]}
      </p>
      <form
        className="space-y-2 rounded-lg border border-zinc-200 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          const qty = parseQty(count.qty);
          if (!(qty >= 0) || !count.qty.trim()) return setError('Informe quanto tem de fato.');
          void run(() => api(`/estoque/itens/${item.id}/contagem`, { method: 'POST', body: { countedQty: qty, kind: count.kind, note: count.note || undefined }, tenant: true }));
        }}
      >
        <p className="text-sm font-medium">Contagem ou perda</p>
        <div className="grid grid-cols-2 gap-2">
          <input className="input" aria-label="Quanto tem de fato" inputMode="decimal" placeholder={`Quanto tem (${STOCK_UNIT_SHORT[item.unit]})`} value={count.qty} onChange={(e) => setCount({ ...count, qty: e.target.value })} />
          <select className="input" aria-label="Motivo" value={count.kind} onChange={(e) => setCount({ ...count, kind: e.target.value as 'AJUSTE' | 'PERDA' })}>
            <option value="AJUSTE">Contagem</option>
            <option value="PERDA">Perda (estragou, caiu...)</option>
          </select>
        </div>
        <input className="input" aria-label="Observação" placeholder="Observação (opcional)" value={count.note} onChange={(e) => setCount({ ...count, note: e.target.value })} />
        <button className="btn-ghost" disabled={saving}>Acertar saldo</button>
      </form>
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => api(`/estoque/itens/${item.id}`, { method: 'PATCH', body: { minQty: min.trim() ? parseQty(min) : null }, tenant: true }));
        }}
      >
        <div className="flex-1">
          <label className="label" htmlFor="it-min-edit">Avisar abaixo de ({STOCK_UNIT_SHORT[item.unit]})</label>
          <input id="it-min-edit" className="input" inputMode="decimal" placeholder="Sem aviso" value={min} onChange={(e) => setMin(e.target.value)} />
        </div>
        <button className="btn-ghost" disabled={saving}>Salvar</button>
      </form>
      <ErrorBox message={error} />
      <div>
        <p className="mb-1 text-sm font-medium">Movimentos</p>
        {!moves ? (
          <Spinner />
        ) : moves.length === 0 ? (
          <p className="text-sm text-zinc-500">Nenhum movimento ainda.</p>
        ) : (
          <ul className="divide-y divide-zinc-100 text-sm">
            {moves.map((m) => (
              <li key={m.id} className="flex justify-between gap-2 py-1.5">
                <span>
                  {STOCK_MOVE_LABELS[m.kind] ?? m.kind}
                  <span className="block text-xs text-zinc-500">
                    {new Date(m.createdAt).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' })}
                    {m.note ? ` · ${m.note}` : ''}
                  </span>
                </span>
                <span className={m.qtyMilli < 0 ? 'text-red-700' : 'text-emerald-700'}>
                  {m.qtyMilli > 0 ? '+' : ''}
                  {fmtQty(m.qtyMilli, item.unit)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <button
        type="button"
        className="text-sm text-red-600 hover:underline"
        onClick={() => {
          if (window.confirm(`Apagar ${item.name} do estoque? As fichas técnicas que usam o item ficam com o custo de hoje.`)) {
            void run(() => api(`/estoque/itens/${item.id}`, { method: 'DELETE', tenant: true }));
          }
        }}
      >
        Apagar item
      </button>
    </Aside>
  );
}

function PurchasesList({ purchases, onChanged }: { purchases: Purchase[]; onChanged: () => void }) {
  const [error, setError] = useState<string | null>(null);
  if (!purchases.length) return null;
  return (
    <div className="card space-y-2">
      <h3 className="font-semibold">Últimas compras</h3>
      <ErrorBox message={error} />
      <ul className="divide-y divide-zinc-100 text-sm">
        {purchases.map((p) => (
          <li key={p.id} className={`flex items-start gap-2 py-2 ${p.cancelledAt ? 'opacity-50' : ''}`}>
            <div className="min-w-0 flex-1">
              <p>
                {brDate(p.date)} · {p.supplier ?? 'Compra'} · <b>{formatBRL(p.totalCents)}</b>
                {p.cancelledAt ? ' · cancelada' : p.paid ? '' : ` · vence ${brDate(p.dueDate)}`}
              </p>
              <p className="text-xs text-zinc-500">{p.items.map((i) => `${i.name} ${fmtQty(i.qtyMilli, i.unit)}`).join(' · ')}</p>
            </div>
            {!p.cancelledAt && (
              <button
                className="text-xs text-red-600 hover:underline"
                onClick={async () => {
                  if (!window.confirm('Cancelar esta compra? Os itens saem do estoque e a conta a pagar é cancelada. Se parte dela já foi usada, o sistema não deixa: corrija pela contagem.')) return;
                  try {
                    await api(`/estoque/compras/${p.id}`, { method: 'DELETE', tenant: true });
                    onChanged();
                  } catch (e) {
                    setError(e instanceof Error ? e.message : 'Erro ao cancelar.');
                  }
                }}
              >
                Cancelar
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
