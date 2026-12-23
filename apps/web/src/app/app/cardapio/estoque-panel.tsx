'use client';

import { useEffect, useState } from 'react';
import {
  formatBRL,
  fromMilli,
  lotSummary,
  productionLines,
  parseBRL,
  PREP_UNIT_LABELS,
  STOCK_MOVE_LABELS,
  STOCK_PURCHASE_ACCOUNTS,
  STOCK_UNIT_SHORT,
  stockAlert,
  stockUnitCost,
  stockMeasureOptions,
  convertStockQty,
  packQty,
  purchaseUnitCost,
  unitCostLabel,
  type Prep,
  type StockItem,
  type StockMoveKind,
  type StockUnit,
} from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { ErrorBox, Reveal, Spinner } from '@/components/ui';
import { Combobox } from '@/components/combobox';
import { api } from '@/lib/api';
import { ProportionReport } from './proportion-report';
import { storeTz } from '@/lib/timezone';
import { WriteOffForm, WriteOffReport } from './write-off';
import { PriceAlertCard, type PriceAlert } from './price-alert';

const plain = (v: string) => v.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
/** Aceita 1,5 ou 1.5. */
export const parseQty = (t: string) => {
  const v = t.trim();
  const n = Number(v.includes(',') ? v.replace(/\./g, '').replace(',', '.') : v);
  return Number.isFinite(n) ? n : NaN;
};
export const fmtQty = (milli: number, unit: string) =>
  `${fromMilli(milli).toLocaleString('pt-BR', { maximumFractionDigits: 3 })} ${STOCK_UNIT_SHORT[unit as StockUnit] ?? unit}`;
/** Custo por medida: centavos com fração (ml, g) aparecem com até 4 casas; kg, L e un com 2. */
export const fmtCost = (cents: number) =>
  (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: cents < 100 && cents % 1 !== 0 ? 4 : 2 });
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: storeTz() });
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
  items: { name: string; unit: string; qtyMilli: number; totalCents: number; packs?: number; packSize?: number; packUnit?: string; packName?: string }[];
  cancelledAt: string | null;
}
interface Move {
  id: string;
  kind: StockMoveKind;
  qtyMilli: number;
  unitCostCents: number;
  note: string | null;
  balanceAfterMilli: number | null;
  alert: 'BAIXO' | 'SEM_ESTOQUE' | null;
  createdAt: string;
}

type Panel = { kind: 'compra' } | { kind: 'baixa' } | { kind: 'producao' } | { kind: 'item'; item: StockItem } | { kind: 'novo' } | null;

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
  const [revision, setRevision] = useState(0);
  const [priceAlert, setPriceAlert] = useState<PriceAlert | null>(null);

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
      setRevision((n) => n + 1);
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
  const low = items.filter((i) => stockAlert(i));
  const missing = montar.filter((m) => m.active && m.units === 0);

  return (
    <div className="grid grid-cols-1 gap-4 lg:has-[>:nth-child(2)]:grid-cols-[minmax(0,1fr)_minmax(0,30rem)]">
      <div className="space-y-4">
        {priceAlert && <PriceAlertCard alert={priceAlert} onClose={() => setPriceAlert(null)} />}
        <div className="card space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="mr-auto">
              <h2 className="font-semibold">Estoque</h2>
              <p className="text-sm text-zinc-600">
                {items.length} itens
                {low.length > 0 && <span className="text-red-700"> · {low.length} com alerta</span>}
              </p>
            </div>
            <button className="btn-primary" onClick={() => setPanel({ kind: 'compra' })}>Lançar compra</button>
            <button className="btn-ghost" onClick={() => setPanel({ kind: 'producao' })} disabled={!preps.length} title={preps.length ? '' : 'Cadastre um preparo na aba Preparos'}>
              Registrar produção
            </button>
            <button className="btn-ghost" onClick={() => setPanel({ kind: 'baixa' })} disabled={!items.length}>Perda / uso e consumo</button>
            <button className="btn-ghost" onClick={() => setPanel({ kind: 'novo' })}>+ Item</button>
          </div>
          <p className="text-xs text-zinc-500">
            A compra entra no estoque e vira uma conta a pagar na Gestão (não lance de novo lá). A venda tira do estoque pela ficha técnica de cada produto.
          </p>
        </div>

        <div className="card space-y-2">
          <h3 className="font-semibold">Alertas de estoque</h3>
          {low.length === 0 && missing.length === 0 && <p className="text-sm text-zinc-600">Nenhum alerta de saldo.</p>}
          {low.length > 0 && <ul className="divide-y divide-zinc-100 text-sm">
            {low.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-2 py-1.5">
                <button className="text-left underline" onClick={() => setPanel({ kind: 'item', item: i })}>{i.name}</button>
                <span className="text-red-800">{stockAlert(i) === 'BAIXO' ? 'Saldo baixo' : 'Sem saldo'} · {fmtQty(i.qtyMilli, i.unit)}</span>
              </li>
            ))}
          </ul>}
          {missing.length > 0 && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
            Produtos sem saldo para montar: {missing.map((m) => `${m.name} (${m.limitedBy})`).join(', ')}.
          </p>}
          <p className="text-xs text-zinc-500">A falta de saldo gera alerta e a venda continua.</p>
          <ErrorBox message={error} />
        </div>

        <div className="card overflow-x-auto p-0">
          {items.length === 0 ? (
            <p className="p-4 text-sm text-zinc-500">Nenhum item ainda. Comece lançando a compra do mercado.</p>
          ) : (
            <CardTable className="w-full text-sm">
              <thead className="text-xs text-zinc-500">
                <tr className="border-b border-zinc-100">
                  <th className="px-4 py-2 text-left font-normal">Item</th>
                  <th className="px-2 text-right font-normal">Saldo</th>
                  <th className="px-2 text-right font-normal">Custo por medida</th>
                  <th className="px-4 text-right font-normal">Valor</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => {
                  const warn = stockAlert(i);
                  return (
                    <tr key={i.id} className="cursor-pointer border-b border-zinc-50 hover:bg-zinc-50" onClick={() => setPanel({ kind: 'item', item: i })}>
                      <td className="px-4 py-2">
                        {i.name}
                        {i.prepId && <span className="ml-1 rounded bg-amber-50 px-1 text-xs text-amber-800">preparo</span>}
                      </td>
                      <td className={`px-2 text-right ${warn ? 'font-semibold text-red-700' : ''}`}>{fmtQty(i.qtyMilli, i.unit)}</td>
                      <td className="px-2 text-right text-zinc-600">
                        {stockUnitCost(i) ? unitCostLabel(stockUnitCost(i), i.unit, fmtCost) : 'Pendente'}
                      </td>
                      <td className="px-4 text-right">{formatBRL(Math.max(0, Math.round((i.qtyMilli * stockUnitCost(i)) / 1000)))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </CardTable>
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

        <ProportionReport revision={revision} />
        <WriteOffReport revision={revision} />
        <StockReport revision={revision} />
        <PurchasesList purchases={purchases} onChanged={load} />
      </div>

      {panel?.kind === 'compra' && <PurchaseForm
          items={items}
          onClose={() => setPanel(null)}
          onDone={async (alert) => {
            setPriceAlert(alert && alert.items.length ? alert : null);
            await done();
          }}
        />}
      {panel?.kind === 'producao' && <ProductionForm preps={preps} items={items} onClose={() => setPanel(null)} onDone={done} />}
      {panel?.kind === 'baixa' && <WriteOffForm items={items} Aside={Aside} onClose={() => setPanel(null)} onDone={done} />}
      {panel?.kind === 'novo' && <ItemForm onClose={() => setPanel(null)} onDone={done} />}
      {panel?.kind === 'item' && <ItemDetail key={panel.item.id} item={panel.item} onClose={() => setPanel(null)} onDone={done} />}
    </div>
  );
}

function Aside({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Reveal>
      <aside className="card h-fit space-y-4 lg:sticky lg:top-4">
        <div className="flex items-center">
          <h2 className="font-semibold">{title}</h2>
          <button className="ml-auto text-sm text-zinc-500 hover:text-zinc-800" onClick={onClose}>Fechar</button>
        </div>
        {children}
      </aside>
    </Reveal>
  );
}

interface Line {
  name: string;
  /** Medida da quantidade (item novo: a medida do item; item cadastrado: a do item ou uma compatível, ex.: ml num item em L). */
  unit: StockUnit;
  qty: string;
  total: string;
  /** BULK = a granel (quantidade direta); PACK = embalagens × conteúdo de cada uma (caixa com 15 un, garrafa de 900 ml). */
  mode: 'BULK' | 'PACK';
  packSize: string;
  packUnit: StockUnit;
  packName: string;
}
const blankLine = (): Line => ({ name: '', unit: 'KG', qty: '', total: '', mode: 'BULK', packSize: '', packUnit: 'UN', packName: '' });

/** Quantidade da linha na medida do item, para mostrar a conta antes de salvar. NaN = incompleta. */
function lineStockQty(l: Line, itemUnit: StockUnit): number {
  const qty = parseQty(l.qty);
  if (l.mode === 'PACK') return packQty(qty, parseQty(l.packSize), l.packUnit, itemUnit);
  return qty > 0 ? convertStockQty(qty, l.unit, itemUnit) : NaN;
}

function PurchaseForm({ items, onClose, onDone }: { items: StockItem[]; onClose: () => void; onDone: (alert: PriceAlert | null) => void }) {
  const [f, setF] = useState({ supplier: '', date: today(), accountCode: '3.1', paid: true, dueDate: today() });
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const byName = new Map(items.map((i) => [plain(i.name), i]));
  const setLine = (n: number, patch: Partial<Line>) => setLines(lines.map((l, j) => (j === n ? { ...l, ...patch } : l)));
  /** Escolheu um item: segue a medida dele e, se ele tem embalagem padrão, já abre a compra por embalagem. */
  const pickItem = (n: number, name: string) => {
    const it = byName.get(plain(name));
    if (!it) return setLine(n, { name });
    const pack = it.packSizeMilli ? { mode: 'PACK' as const, packSize: fromMilli(it.packSizeMilli).toLocaleString('pt-BR', { maximumFractionDigits: 3 }), packUnit: it.unit, packName: it.packName ?? '' } : { mode: 'BULK' as const };
    setLine(n, { name, unit: it.unit, packUnit: it.unit, ...pack });
  };
  const filled = lines.filter((l) => l.name.trim());
  const total = filled.reduce((s, l) => s + (parseBRL(l.total || '0') ?? 0), 0);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!filled.length) return setError('Lance pelo menos um item.');
    for (const l of filled) {
      const itemUnit = byName.get(plain(l.name))?.unit ?? (l.mode === 'PACK' ? l.packUnit : l.unit);
      if (!(lineStockQty(l, itemUnit) > 0)) {
        return setError(l.mode === 'PACK' ? `Confira quantas embalagens e o conteúdo de cada uma em "${l.name.trim()}" (não pode ser zero).` : `Confira a quantidade de "${l.name.trim()}".`);
      }
    }
    const body = {
      supplier: f.supplier.trim() || undefined,
      date: f.date,
      accountCode: f.accountCode,
      paid: f.paid,
      dueDate: f.paid ? undefined : f.dueDate,
      items: filled.map((l) => {
        const existing = byName.get(plain(l.name));
        const itemUnit = existing?.unit ?? (l.mode === 'PACK' ? l.packUnit : l.unit);
        const what = existing ? { itemId: existing.id } : { name: l.name.trim(), unit: itemUnit };
        const qty = l.mode === 'PACK'
          ? { packs: parseQty(l.qty), packSize: parseQty(l.packSize), packUnit: l.packUnit, packName: l.packName.trim() || undefined }
          : { qty: Math.round(convertStockQty(parseQty(l.qty), l.unit, itemUnit) * 1000) / 1000 };
        return { ...what, ...qty, totalCents: parseBRL(l.total || '0') ?? 0 };
      }),
    };
    setSaving(true);
    setError(null);
    try {
      const r = await api<{ priceAlert?: PriceAlert }>('/estoque/compras', { method: 'POST', body, tenant: true });
      onDone(r.priceAlert ?? null);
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
            <div className="item-row grid grid-cols-[1fr_4.5rem_4.5rem_5.5rem_auto] gap-1.5 text-xs text-zinc-500">
              <span>Item</span>
              <span>Qtd.</span>
              <span>Medida</span>
              <span>Total (R$)</span>
              <span className="w-4" />
            </div>
            {lines.map((l, n) => {
              const existing = byName.get(plain(l.name));
              const itemUnit = existing?.unit ?? (l.mode === 'PACK' ? l.packUnit : l.unit);
              const units = existing ? stockMeasureOptions(existing.unit) : (Object.keys(PREP_UNIT_LABELS) as StockUnit[]);
              const qty = lineStockQty(l, itemUnit);
              const totalCents = parseBRL(l.total || '0') ?? 0;
              const ok = qty > 0 && totalCents > 0;
              return (
                <div key={n} className="space-y-1">
                  <div className="item-row grid grid-cols-[1fr_4.5rem_5.5rem_5.5rem_auto] items-center gap-1.5">
                    <Combobox id={`pc-item-${n}`} placeholder="Ex.: Óleo de soja" value={l.name} onChange={(v) => pickItem(n, v)} options={items.map((i) => i.name)} />
                    <input className="input px-2 py-1.5 text-right text-sm" aria-label={`Quantidade ${n + 1}`} inputMode="decimal" placeholder={l.mode === 'PACK' ? '1' : '6'} value={l.qty} onChange={(e) => setLine(n, { qty: e.target.value })} />
                    <select
                      className="input px-1 py-1.5 text-xs"
                      aria-label={`Medida ${n + 1}`}
                      value={l.mode === 'PACK' ? 'PACK' : l.unit}
                      onChange={(e) =>
                        e.target.value === 'PACK'
                          ? setLine(n, { mode: 'PACK', packUnit: existing?.unit ?? l.unit, packName: l.packName || existing?.packName || '' })
                          : setLine(n, { mode: 'BULK', unit: e.target.value as StockUnit })
                      }
                    >
                      {units.map((u) => (
                        <option key={u} value={u}>{STOCK_UNIT_SHORT[u]}</option>
                      ))}
                      <option value="PACK">{existing?.packName || 'caixa/emb.'}</option>
                    </select>
                    <input className="input px-2 py-1.5 text-right text-sm" aria-label={`Total ${n + 1}`} inputMode="decimal" placeholder="0,00" value={l.total} onChange={(e) => setLine(n, { total: e.target.value })} />
                    <button type="button" className="w-4 text-zinc-400 hover:text-red-600" aria-label={`Remover item ${n + 1}`} onClick={() => setLines(lines.filter((_, j) => j !== n))}>
                      ✕
                    </button>
                  </div>
                  {l.mode === 'PACK' && (
                    <div className="flex flex-wrap items-center gap-1.5 pl-2 text-xs text-zinc-600">
                      <span>cada</span>
                      <input className="input w-24 px-2 py-1 text-xs" aria-label={`Nome da embalagem ${n + 1}`} placeholder="caixa, garrafa" value={l.packName} onChange={(e) => setLine(n, { packName: e.target.value })} />
                      <span>com</span>
                      <input className="input w-16 px-2 py-1 text-right text-xs" aria-label={`Conteúdo de cada embalagem ${n + 1}`} inputMode="decimal" placeholder={itemUnit === 'UN' ? '15' : '900'} value={l.packSize} onChange={(e) => setLine(n, { packSize: e.target.value })} />
                      <select className="input w-auto px-1 py-1 text-xs" aria-label={`Medida do conteúdo ${n + 1}`} value={l.packUnit} onChange={(e) => setLine(n, { packUnit: e.target.value as StockUnit })}>
                        {(existing ? stockMeasureOptions(existing.unit) : (Object.keys(PREP_UNIT_LABELS) as StockUnit[])).map((u) => (
                          <option key={u} value={u}>{STOCK_UNIT_SHORT[u]}</option>
                        ))}
                      </select>
                    </div>
                  )}
                  {l.name.trim() && ok && (
                    <p className="pl-2 text-xs text-zinc-500" aria-live="polite">
                      Entra {fmtQty(Math.round(qty * 1000), itemUnit)} · custo {unitCostLabel(purchaseUnitCost(totalCents, Math.round(qty * 1000)), itemUnit, fmtCost)}
                    </p>
                  )}
                </div>
              );
            })}
            <p className="text-xs text-zinc-500">Comprou em caixa, pacote ou garrafa? Escolha &quot;caixa/emb.&quot; na medida e informe o conteúdo de cada uma (ex.: 1 garrafa com 900 ml).</p>
            <button type="button" className="text-sm text-zinc-900 underline underline-offset-4" onClick={() => setLines([...lines, blankLine()])}>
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
  const [used, setUsed] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const prep = preps.find((p) => p.id === prepId);
  const n = Math.round(parseQty(qty)) || 0;
  const byId = new Map(items.map((i) => [i.id, i]));
  // Preço de agora: item do estoque usa o custo médio atual.
  const inputs = (prep?.inputs ?? []).map((i) => {
    const s = i.stockItemId ? byId.get(i.stockItemId) : undefined;
    return s ? { ...i, priceCents: stockUnitCost(s) } : i;
  });
  const usedNums = used.map((u) => (u.trim() ? parseQty(u) : null));
  const lines = prep && n ? productionLines(inputs, prep.yieldQty, n, usedNums) : [];
  const lot = lines.length ? lotSummary(lines, n) : null;
  const anyUsed = usedNums.some((u) => u !== null && Number.isFinite(u));
  const unitShort = (u: string) => STOCK_UNIT_SHORT[u as StockUnit] ?? u;
  const signed = (v: number, digits = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toLocaleString('pt-BR', { maximumFractionDigits: digits })}`;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving || !prep) return;
    if (n < 1) return setError('Informe quantas unidades ficaram prontas.');
    if (usedNums.some((u) => u !== null && !(Number.isFinite(u) && u >= 0))) return setError('Confira o peso usado de verdade (ex.: 5,1).');
    setSaving(true);
    setError(null);
    const usedBody = usedNums.flatMap((u, index) => (u !== null && index < inputs.length ? [{ index, qty: u }] : []));
    try {
      await api('/estoque/producao', { method: 'POST', body: { prepId, qty: n, ...(usedBody.length ? { used: usedBody } : {}) }, tenant: true });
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
          <select id="pr-prep" className="input" value={prepId} onChange={(e) => (setPrepId(e.target.value), setUsed([]))}>
            {preps.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="pr-qty">Quantos ficaram prontos{prep ? ` (${prep.yieldLabel})` : ''}</label>
          <input id="pr-qty" className="input" inputMode="numeric" placeholder={prep ? String(prep.yieldQty) : '100'} value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} />
        </div>
        {prep && lines.length > 0 && (
          <>
            <table className="w-full text-sm">
              <thead className="text-xs text-zinc-500">
                <tr>
                  <th className="py-1 text-left font-normal">Sai do estoque</th>
                  <th className="text-right font-normal">Previsto</th>
                  <th className="text-right font-normal">Usou de verdade<span className="block">(opcional)</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {lines.map((l, k) => (
                  <tr key={k}>
                    <td className="py-1.5">
                      {l.name}
                      {l.targetPct !== null && <span className="text-xs text-zinc-400"> {l.targetPct.toLocaleString('pt-BR')}%</span>}
                      {!l.stockItemId && <span className="block text-xs text-zinc-500">fora do estoque</span>}
                    </td>
                    <td className="text-right">{fmtQty(Math.round(l.plannedQty * 1000), l.unit)}</td>
                    <td className="py-1 text-right">
                      <input
                        className="input w-24 px-2 py-1 text-right text-sm"
                        aria-label={`Usou de verdade: ${l.name} (${unitShort(l.unit)})`}
                        inputMode="decimal"
                        placeholder={l.plannedQty.toLocaleString('pt-BR', { maximumFractionDigits: 3 })}
                        value={used[k] ?? ''}
                        onChange={(e) => setUsed(Object.assign([...used], { [k]: e.target.value }))}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {lot && (
              <div className="rounded-lg bg-zinc-50 p-3 text-sm">
                <p className="mb-1 font-medium">{anyUsed ? 'Como ficou este lote' : 'Previsto para este lote'}</p>
                <ul className="space-y-0.5 text-zinc-700">
                  {anyUsed &&
                    lines.map((l, k) => {
                      const real = lot.realPct[k];
                      if (real === null || l.targetPct === null) return null;
                      const diff = Math.round((real - l.targetPct) * 10) / 10;
                      return (
                        <li key={k} className="flex justify-between gap-2">
                          <span>{l.name}</span>
                          <span>
                            {real.toLocaleString('pt-BR')}% <span className={Math.abs(diff) <= 1 ? 'text-emerald-700' : 'text-amber-700'}>({signed(diff)})</span>
                          </span>
                        </li>
                      );
                    })}
                  {lot.avgUnitGrams !== null && (
                    <li className="flex justify-between gap-2">
                      <span>Peso médio de 1 unidade</span>
                      <span>
                        {lot.avgUnitGrams.toLocaleString('pt-BR')} g
                        {prep.blendUnitGrams ? (
                          <span className={Math.abs(lot.avgUnitGrams - prep.blendUnitGrams) / prep.blendUnitGrams <= 0.01 ? ' text-emerald-700' : ' text-amber-700'}>
                            {' '}({signed(Math.round(((lot.avgUnitGrams - prep.blendUnitGrams) / prep.blendUnitGrams) * 1000) / 10)}%)
                          </span>
                        ) : null}
                      </span>
                    </li>
                  )}
                  <li className="mt-1 flex justify-between gap-2 border-t border-zinc-200 pt-1 font-semibold">
                    <span>Custo {anyUsed ? 'real' : 'previsto'} do lote</span>
                    <span>
                      {formatBRL(lot.realCents)}
                      {lot.realCents !== lot.plannedCents && (
                        <span className={lot.realCents > lot.plannedCents ? ' text-red-700' : ' text-emerald-700'}>
                          {' '}({lot.realCents > lot.plannedCents ? '+' : '−'}{formatBRL(Math.abs(lot.realCents - lot.plannedCents))})
                        </span>
                      )}
                    </span>
                  </li>
                </ul>
                <p className="mt-2">
                  Entra: <b>{n} {prep.yieldLabel}</b>
                </p>
              </div>
            )}
            <p className="text-xs text-zinc-500">Pesou os cortes? Informe o que usou de verdade: o estoque baixa o real. Em branco, baixa o previsto.</p>
          </>
        )}
        <ErrorBox message={error} />
        <button className="btn-primary" disabled={saving}>{saving ? 'Salvando...' : 'Registrar'}</button>
      </form>
    </Aside>
  );
}

/** Embalagem padrão da compra: o nome (caixa, garrafa) e quanto vem dentro, na medida do item. */
function PackFields({ name, size, unit, onChange }: { name: string; size: string; unit: StockUnit; onChange: (name: string, size: string) => void }) {
  return (
    <div className="space-y-1">
      <span className="label">Embalagem de compra (opcional)</span>
      <div className="flex items-center gap-1.5 text-sm text-zinc-600">
        <input className="input flex-1" aria-label="Nome da embalagem" placeholder="Ex.: Caixa, Garrafa" value={name} onChange={(e) => onChange(e.target.value, size)} />
        <span>com</span>
        <input className="input w-20 text-right" aria-label="Conteúdo da embalagem" inputMode="decimal" placeholder={unit === 'UN' ? '15' : unit === 'L' ? '0,9' : ''} value={size} onChange={(e) => onChange(name, e.target.value)} />
        <span>{STOCK_UNIT_SHORT[unit]}</span>
      </div>
      <p className="text-xs text-zinc-500">Ex.: caixa com 15 un, garrafa com 0,9 L. Na compra, é só dizer quantas embalagens: o sistema divide o preço pelo conteúdo real.</p>
    </div>
  );
}

function ItemForm({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [f, setF] = useState({ name: '', unit: 'UN' as StockUnit, min: '', reference: '', packName: '', packSize: '' });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    const referenceCostCents = f.reference.trim() ? parseBRL(f.reference) : null;
    if (f.reference.trim() && (referenceCostCents === null || referenceCostCents <= 0)) return setError('Informe um custo de referência maior que zero.');
    const packSize = f.packSize.trim() ? parseQty(f.packSize) : null;
    if (packSize !== null && !(packSize > 0)) return setError('O conteúdo da embalagem precisa ser maior que zero.');
    setSaving(true);
    setError(null);
    try {
      const pack = packSize ? { packSize, packName: f.packName.trim() || undefined } : {};
      await api('/estoque/itens', { method: 'POST', body: { name: f.name, unit: f.unit, referenceCostCents, minQty: f.min.trim() ? parseQty(f.min) : undefined, ...pack }, tenant: true });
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
        <label className="block text-sm">
          <span className="label">Custo de referência por {STOCK_UNIT_SHORT[f.unit]}</span>
          <input className="input" inputMode="decimal" placeholder="Opcional" value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} />
        </label>
        <PackFields name={f.packName} size={f.packSize} unit={f.unit} onChange={(packName, packSize) => setF({ ...f, packName, packSize })} />
        <p className="text-xs text-zinc-500">Quando houver custo médio de compra, ele passa a alimentar o CMV.</p>
        <ErrorBox message={error} />
        <button className="btn-primary" disabled={saving}>{saving ? 'Salvando...' : 'Salvar'}</button>
      </form>
    </Aside>
  );
}

interface UnitChangePlan {
  from: StockUnit;
  to: StockUnit;
  canChange: boolean;
  converts: boolean;
  factor: number | null;
  products: string[];
  preps: string[];
  reason: string | null;
}

/** Nome e medida do item. Trocar kg ↔ g ou L ↔ ml converte saldo, custo e fichas; a tela mostra antes o que muda. */
function ItemDataForm({ item, onDone }: { item: StockItem; onDone: () => void }) {
  const [name, setName] = useState(item.name);
  const [unit, setUnit] = useState<StockUnit>(item.unit);
  const [plan, setPlan] = useState<UnitChangePlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setPlan(null);
    if (unit === item.unit) return;
    let alive = true;
    api<UnitChangePlan>(`/estoque/itens/${item.id}/troca-medida?para=${unit}`, { tenant: true })
      .then((p) => alive && setPlan(p))
      .catch((err) => alive && setError((err as Error).message));
    return () => {
      alive = false;
    };
  }, [unit, item.id, item.unit]);

  const unitChanged = unit !== item.unit;
  const blocked = unitChanged && (!plan || !plan.canChange);
  const used = plan ? [...plan.products.map((n) => `${n} (ficha)`), ...plan.preps.map((n) => `${n} (preparo)`)] : [];

  return (
    <form
      className="space-y-2 rounded-lg border border-zinc-200 p-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (saving || blocked) return;
        if (!name.trim()) return setError('Dê um nome ao item.');
        setSaving(true);
        setError(null);
        try {
          await api(`/estoque/itens/${item.id}`, { method: 'PATCH', tenant: true, body: { name: name.trim(), ...(unitChanged ? { unit } : {}) } });
          onDone();
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setSaving(false);
        }
      }}
    >
      <h3 className="text-sm font-medium">Dados do item</h3>
      <div className="grid grid-cols-[1fr_8rem] gap-2">
        <input id="it-name-edit" className="input" aria-label="Nome do item" maxLength={80} disabled={saving} value={name} onChange={(e) => setName(e.target.value)} />
        <select id="it-unit-edit" className="input" aria-label="Medida" disabled={saving} value={unit} onChange={(e) => { setError(null); setUnit(e.target.value as StockUnit); }}>
          {(Object.keys(PREP_UNIT_LABELS) as StockUnit[]).map((u) => (
            <option key={u} value={u}>{PREP_UNIT_LABELS[u]}</option>
          ))}
        </select>
      </div>
      {unitChanged && !plan && !error && <p className="text-xs text-zinc-500">Conferindo a troca de medida...</p>}
      {plan && !plan.canChange && <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-900">{plan.reason}</p>}
      {plan && plan.canChange && plan.converts && plan.factor !== null && (
        <div className="rounded-md bg-sky-50 p-2 text-xs text-sky-900">
          <p>
            Vai converter tudo de {STOCK_UNIT_SHORT[plan.from]} para {STOCK_UNIT_SHORT[plan.to]}: saldo {fmtQty(item.qtyMilli, item.unit)} vira{' '}
            <b>{fmtQty(Math.round(item.qtyMilli * plan.factor), plan.to)}</b>
            {item.avgCostCents > 0 && (
              <>
                {' '}e o custo continua <b>{unitCostLabel(item.avgCostCents / plan.factor, plan.to, fmtCost)}</b>
              </>
            )}
            . O histórico e as compras acompanham. Nada muda no financeiro.
          </p>
          {used.length > 0 && <p className="mt-1">Também atualiza as quantidades em: {used.join(', ')}.</p>}
        </div>
      )}
      {plan && plan.canChange && !plan.converts && <p className="text-xs text-zinc-500">O item ainda não tem movimento nem uso: a medida troca sem conversão.</p>}
      <ErrorBox message={error} />
      <button className="btn-ghost" disabled={saving || blocked}>{saving ? 'Salvando...' : unitChanged ? 'Salvar e converter' : 'Salvar nome'}</button>
    </form>
  );
}

function ItemDetail({ item, onClose, onDone }: { item: StockItem; onClose: () => void; onDone: () => void }) {
  const [moves, setMoves] = useState<Move[] | null>(null);
  const [min, setMin] = useState(item.minQtyMilli != null ? String(fromMilli(item.minQtyMilli)).replace('.', ',') : '');
  const [reference, setReference] = useState(item.referenceCostCents ? (item.referenceCostCents / 100).toFixed(2).replace('.', ',') : '');
  const [pack, setPack] = useState({ name: item.packName ?? '', size: item.packSizeMilli ? fromMilli(item.packSizeMilli).toLocaleString('pt-BR', { maximumFractionDigits: 3 }) : '' });
  const [manual, setManual] = useState({ kind: 'ENTRADA_AVULSA' as 'ENTRADA_AVULSA' | 'SAIDA_AVULSA', qty: '', note: '' });
  const [requestId, setRequestId] = useState<string | null>(null);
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
        Saldo <b>{fmtQty(item.qtyMilli, item.unit)}</b> ·{' '}
        {item.avgCostCents > 0
          ? `custo médio ${unitCostLabel(item.avgCostCents, item.unit, fmtCost)}`
          : item.referenceCostCents
            ? `referência ${unitCostLabel(item.referenceCostCents, item.unit, fmtCost)}`
            : 'custo pendente'}
        {item.packSizeMilli ? ` · ${item.packName || 'embalagem'} com ${fmtQty(item.packSizeMilli, item.unit)}` : ''}
      </p>
      <ItemDataForm key={`${item.id}:${item.unit}:${item.name}`} item={item} onDone={onDone} />
      <form className="space-y-2 rounded-lg border border-zinc-200 p-3" onSubmit={(e) => {
        e.preventDefault();
        const qty = parseQty(manual.qty);
        if (!(qty > 0) || !manual.note.trim()) return setError('Informe a quantidade positiva e o motivo.');
        const key = requestId ?? crypto.randomUUID();
        setRequestId(key);
        void run(() => api(`/estoque/itens/${item.id}/movimentos`, {
          method: 'POST', tenant: true, body: { ...manual, qty, requestId: key },
        }));
      }}>
        <h3 className="text-sm font-medium">Movimento avulso</h3>
        <div className="grid grid-cols-2 gap-2">
          <select className="input" aria-label="Tipo de movimento" disabled={saving} value={manual.kind} onChange={(e) => { setRequestId(null); setManual({ ...manual, kind: e.target.value as typeof manual.kind }); }}>
            <option value="ENTRADA_AVULSA">Entrada avulsa</option>
            <option value="SAIDA_AVULSA">Saída avulsa</option>
          </select>
          <input className="input" aria-label="Quantidade da movimentação" required disabled={saving} inputMode="decimal" placeholder={`Quantidade (${STOCK_UNIT_SHORT[item.unit]})`} value={manual.qty} onChange={(e) => { setRequestId(null); setManual({ ...manual, qty: e.target.value }); }} />
        </div>
        <input className="input" aria-label="Motivo da movimentação" required disabled={saving} maxLength={200} placeholder="Ex.: consumo interno" value={manual.note} onChange={(e) => { setRequestId(null); setManual({ ...manual, note: e.target.value }); }} />
        <p className="text-xs text-zinc-500">Movimenta apenas o estoque. Para registrar uma despesa, use Lançar compra.</p>
        <button className="btn-ghost" disabled={saving}>Registrar movimento</button>
      </form>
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
          const referenceCostCents = reference.trim() ? parseBRL(reference) : null;
          if (reference.trim() && (referenceCostCents === null || referenceCostCents <= 0)) return setError('Informe um custo de referência maior que zero.');
          void run(() => api(`/estoque/itens/${item.id}`, { method: 'PATCH', body: { minQty: min.trim() ? parseQty(min) : null, referenceCostCents }, tenant: true }));
        }}
      >
        <div className="flex-1">
          <label className="label" htmlFor="it-min-edit">Avisar abaixo de ({STOCK_UNIT_SHORT[item.unit]})</label>
          <input id="it-min-edit" className="input" inputMode="decimal" placeholder="Sem aviso" value={min} onChange={(e) => setMin(e.target.value)} />
        </div>
        <label className="flex-1 text-sm">
          <span className="label">Custo de referência</span>
          <input className="input" inputMode="decimal" value={reference} onChange={(e) => setReference(e.target.value)} />
        </label>
        <button className="btn-ghost" disabled={saving}>Salvar</button>
      </form>
      <form
        className="space-y-2 rounded-lg border border-zinc-200 p-3"
        onSubmit={(e) => {
          e.preventDefault();
          const packSize = pack.size.trim() ? parseQty(pack.size) : null;
          if (packSize !== null && !(packSize > 0)) return setError('O conteúdo da embalagem precisa ser maior que zero.');
          void run(() => api(`/estoque/itens/${item.id}`, { method: 'PATCH', body: { packSize, packName: packSize ? pack.name.trim() || null : null }, tenant: true }));
        }}
      >
        <PackFields name={pack.name} size={pack.size} unit={item.unit} onChange={(name, size) => setPack({ name, size })} />
        <button className="btn-ghost" disabled={saving}>Salvar embalagem</button>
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
                    {new Date(m.createdAt).toLocaleString('pt-BR', { timeZone: storeTz(), dateStyle: 'short', timeStyle: 'short' })}
                    {m.note ? ` · ${m.note}` : ''}
                    {m.alert && ` · ${m.alert === 'BAIXO' ? 'Saldo baixo' : 'Sem saldo'} (${fmtQty(m.balanceAfterMilli ?? 0, item.unit)})`}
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

function StockReport({ revision }: { revision: number }) {
  const [from, setFrom] = useState(() => `${today().slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [data, setData] = useState<{
    totals: { kind: StockMoveKind; count: number; inCents: number; outCents: number }[];
    movements: (Move & { item: { name: string; unit: StockUnit } })[];
    inventoryCents: number;
    deficitCents: number;
    unpricedItems: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setData(null);
    if (!from || !to || from > to) {
      setError('Informe um período válido.');
      return;
    }
    setError(null);
    api<NonNullable<typeof data>>(`/estoque/relatorio?from=${from}&to=${to}`, { tenant: true })
      .then((report) => { if (current) setData(report); })
      .catch((e: Error) => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [from, to, revision]);

  return (
    <section className="card space-y-3">
      <h3 className="font-semibold">Relatório financeiro do estoque</h3>
      <div className="flex flex-wrap gap-2">
        <div className="dates">
          <label className="text-sm">De <input className="input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label className="text-sm">Até <input className="input" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
      </div>
      <ErrorBox message={error} />
      {!data && !error && <Spinner />}
      {data && <>
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="rounded-lg bg-zinc-50 p-3 text-sm">Valor estimado do saldo atual<b className="block text-lg">{formatBRL(data.inventoryCents)}</b></div>
          <div className="rounded-lg bg-red-50 p-3 text-sm">Saldo negativo a custo estimado<b className="block text-lg">{formatBRL(data.deficitCents)}</b></div>
        </div>
        {data.unpricedItems > 0 && <p className="text-sm text-amber-800">{data.unpricedItems} item(ns) com saldo e custo pendente.</p>}
        <div className="overflow-x-auto">
          <CardTable className="w-full text-sm">
            <thead><tr className="text-left"><th>Movimento</th><th className="text-right">Qtd.</th><th className="text-right">Entradas</th><th className="text-right">Saídas</th></tr></thead>
            <tbody className="divide-y divide-zinc-100">{data.totals.map((m) => (
              <tr key={m.kind}><td className="py-1">{STOCK_MOVE_LABELS[m.kind] ?? m.kind}</td><td className="text-right">{m.count}</td><td className="text-right">{formatBRL(m.inCents)}</td><td className="text-right">{formatBRL(m.outCents)}</td></tr>
            ))}</tbody>
          </CardTable>
        </div>
        <p className="text-xs text-zinc-500">Entradas e saídas são valores de estoque pelo custo registrado, sem representar recebimentos ou pagamentos.</p>
        <details className="text-sm">
          <summary className="cursor-pointer font-medium">Últimas 100 movimentações do período</summary>
          <ul className="divide-y divide-zinc-100">{data.movements.map((m) => (
            <li key={m.id} className="flex flex-wrap justify-between gap-2 py-2">
              <span>{m.item.name} · {STOCK_MOVE_LABELS[m.kind] ?? m.kind}<span className="block text-xs text-zinc-500">{new Date(m.createdAt).toLocaleString('pt-BR', { timeZone: storeTz() })}{m.note ? ` · ${m.note}` : ''}</span></span>
              <span>{fmtQty(m.qtyMilli, m.item.unit)}{m.alert && <span className="block text-xs text-red-800">{m.alert === 'BAIXO' ? 'Saldo baixo' : 'Sem saldo'}</span>}</span>
            </li>
          ))}</ul>
        </details>
      </>}
    </section>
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
              <p className="text-xs text-zinc-500">{p.items.map((i) => `${i.name} ${fmtQty(i.qtyMilli, i.unit)}${i.packs && i.packSize ? ` (${i.packs.toLocaleString('pt-BR')} ${i.packName ?? 'emb.'} de ${fmtQty(Math.round(i.packSize * 1000), i.packUnit ?? i.unit)})` : ''}`).join(' · ')}</p>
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
