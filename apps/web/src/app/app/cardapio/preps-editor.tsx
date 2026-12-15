'use client';

import { useEffect, useState } from 'react';
import { formatBRL, parseBRL, PREP_UNIT_LABELS, prepSummary, STOCK_UNIT_SHORT, stockUnitCost, stockMeasureOptions, unitCostLabel, convertStockQty, type Prep, type PrepInput, type PrepUnit, type StockItem } from '@delivery360/shared';
import { Combobox } from '@/components/combobox';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';

interface InputRow {
  name: string;
  qty: string;
  unit: PrepUnit;
  price: string;
  stockUnit?: PrepUnit;
}
interface Form {
  id?: string;
  name: string;
  yieldQty: string;
  yieldLabel: string;
  inputs: InputRow[];
}

/** Aceita 1,5 ou 1.5. */
const num = (t: string) => {
  const v = t.trim();
  const n = Number(v.includes(',') ? v.replace(/\./g, '').replace(',', '.') : v);
  return Number.isFinite(n) ? n : NaN;
};
const qtyText = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 3, useGrouping: false });
const money = (c: number) => (c / 100).toFixed(2).replace('.', ',');
const empty = (): Form => ({ name: '', yieldQty: '', yieldLabel: '', inputs: [{ name: '', qty: '', unit: 'KG', price: '' }] });
const toForm = (p: Prep): Form => ({
  id: p.id,
  name: p.name,
  yieldQty: String(p.yieldQty),
  yieldLabel: p.yieldLabel,
  inputs: p.inputs.map((i) => ({ name: i.name, qty: qtyText(i.qty), unit: i.unit, price: money(i.priceCents) })),
});
const plain = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
type StockByName = Map<string, StockItem>;
/** Matéria-prima com o mesmo nome de um item do estoque fica ligada a ele: medida e preço (custo médio) vêm do estoque. */
const parsedInputs = (rows: InputRow[], stock: StockByName): PrepInput[] =>
  rows
    .filter((r) => r.name.trim())
    .map((r) => {
      const s = stock.get(plain(r.name));
      if (s) return { name: s.name, qty: convertStockQty(num(r.qty) || 0, r.stockUnit ?? s.unit, s.unit), unit: s.unit, priceCents: stockUnitCost(s), stockItemId: s.id };
      return { name: r.name.trim(), qty: num(r.qty) || 0, unit: r.unit, priceCents: parseBRL(r.price || '0') ?? 0 };
    });

/**
 * Preparos de produção própria: hambúrguer, molho, massa...
 * Cadastra a matéria-prima de uma receita e quanto ela rende; o sistema calcula o custo de 1 unidade,
 * que vai para a ficha técnica dos lanches pelo botão "+ Preparo".
 */
export function PrepsEditor() {
  const [preps, setPreps] = useState<Prep[] | null>(null);
  const [stock, setStock] = useState<StockByName>(new Map());
  const [form, setForm] = useState<Form | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = () => api<Prep[]>('/cardapio/preparos', { tenant: true }).then(setPreps).catch((e) => setError(e.message));
  useEffect(() => {
    load();
    api<StockItem[]>('/estoque/itens', { tenant: true })
      .then((list) => setStock(new Map(list.map((i) => [plain(i.name), i]))))
      .catch(() => undefined);
  }, []);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!form || saving) return;
    const yieldQty = Math.round(num(form.yieldQty));
    const inputs = parsedInputs(form.inputs, stock);
    if (!form.name.trim()) return setError('Dê um nome ao preparo.');
    if (!inputs.length) return setError('Cadastre pelo menos uma matéria-prima.');
    if (inputs.some((i) => !(i.qty > 0))) return setError('Confira a quantidade de cada matéria-prima.');
    if (!(yieldQty >= 1)) return setError('Informe quantas unidades a receita rende (ex.: 100).');
    setSaving(true);
    setError(null);
    const body = { name: form.name.trim(), yieldQty, yieldLabel: form.yieldLabel.trim() || undefined, inputs };
    try {
      if (form.id) await api(`/cardapio/preparos/${form.id}`, { method: 'PUT', body, tenant: true });
      else await api('/cardapio/preparos', { method: 'POST', body, tenant: true });
      setForm(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  async function remove(p: Prep) {
    const msg = p.usedBy
      ? `Apagar ${p.name}? ${p.usedBy} produto(s) usam este preparo e ficam com o custo de hoje, sem atualizar mais.`
      : `Apagar ${p.name}?`;
    if (!window.confirm(msg)) return;
    try {
      await api(`/cardapio/preparos/${p.id}`, { method: 'DELETE', tenant: true });
      setForm(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao apagar.');
    }
  }

  if (!preps) return error ? <ErrorBox message={error} /> : <Spinner />;

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
      <div className="space-y-4">
        <div className="card space-y-2 text-sm text-zinc-700">
          <h2 className="font-semibold text-zinc-900">Preparos da casa</h2>
          <p>
            Para o que você produz: hambúrguer, molho, massa. Cadastre a matéria-prima de uma receita e quanto ela rende. Ex.: 6 kg de coxão duro + 4 kg de ponta de
            peito rendem 100 hambúrgueres de 100 g.
          </p>
          <p>
            Depois, na ficha técnica do lanche, use <b>+ Preparo</b>. Quando o preço da carne mudar, é só atualizar aqui: o custo de todos os lanches acompanha.
          </p>
          <button className="btn-primary" onClick={() => (setError(null), setForm(empty()))}>Novo preparo</button>
        </div>
        <div className="card divide-y divide-zinc-100 p-0">
          {preps.length === 0 && <p className="p-4 text-sm text-zinc-500">Nenhum preparo cadastrado ainda.</p>}
          {preps.map((p) => (
            <button key={p.id} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-zinc-50" onClick={() => (setError(null), setForm(toForm(p)))}>
              <div className="min-w-0 flex-1">
                <p className="font-medium">{p.name}</p>
                <p className="text-xs text-zinc-500">
                  Rende {p.yieldQty} {p.yieldLabel} · {p.inputs.map((i) => i.name).join(', ')}
                  {p.usedBy ? ` · em ${p.usedBy} produto(s)` : ''}
                </p>
              </div>
              <div className="text-right">
                <p className="font-semibold">{formatBRL(p.unitCostCents)}</p>
                <p className="text-xs text-zinc-500">por {p.yieldLabel}</p>
              </div>
            </button>
          ))}
        </div>
      </div>
      {form && <PrepForm stock={stock} form={form} setForm={setForm} onSubmit={save} onRemove={remove} prep={preps.find((p) => p.id === form.id)} saving={saving} error={error} />}
      {!form && <ErrorBox message={error} />}
    </div>
  );
}

function PrepForm({
  stock,
  form,
  setForm,
  onSubmit,
  onRemove,
  prep,
  saving,
  error,
}: {
  stock: StockByName;
  form: Form;
  setForm: (f: Form | null) => void;
  onSubmit: (e: React.FormEvent) => void;
  onRemove: (p: Prep) => void;
  prep?: Prep;
  saving: boolean;
  error: string | null;
}) {
  const yieldQty = Math.round(num(form.yieldQty)) || 0;
  const s = prepSummary(parsedInputs(form.inputs, stock), yieldQty);
  const setRow = (i: number, patch: Partial<InputRow>) => setForm({ ...form, inputs: form.inputs.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const unitName = form.yieldLabel.trim() || 'unidade';

  return (
    <aside className="card h-fit space-y-4 lg:sticky lg:top-4">
      <div className="flex items-center">
        <h2 className="font-semibold">{form.id ? 'Editar preparo' : 'Novo preparo'}</h2>
        <button className="ml-auto text-sm text-zinc-500 hover:text-zinc-800" onClick={() => setForm(null)}>Fechar</button>
      </div>
      <form onSubmit={onSubmit} className="space-y-3">
        <div>
          <label className="label" htmlFor="prep-name">Nome do preparo</label>
          <input id="prep-name" className="input" placeholder="Ex.: Hambúrguer da casa" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        </div>

        <div>
          <span className="label">Matéria-prima de uma receita</span>
          <div className="space-y-2">
            <div className="grid grid-cols-[1fr_4.5rem_5.5rem_5.5rem_auto] gap-1.5 text-[11px] text-zinc-500">
              <span>Item</span>
              <span>Quantidade</span>
              <span>Medida</span>
              <span>Preço (R$)</span>
              <span className="w-4" />
            </div>
            {form.inputs.map((r, i) => {
              const linked = stock.get(plain(r.name));
              return (
                <div key={i} className="grid grid-cols-[1fr_4.5rem_5.5rem_5.5rem_auto] items-center gap-1.5">
                {stock.size > 0 ? (
                  <Combobox id={`prep-input-${i}`} placeholder="Ex.: Coxão duro" value={r.name} onChange={(v) => setRow(i, { name: v, stockUnit: undefined })} options={[...stock.values()].map((x) => x.name)} />
                ) : (
                  <input className="input px-2 py-1.5 text-sm" aria-label={`Matéria-prima ${i + 1}`} placeholder="Ex.: Coxão duro" value={r.name} onChange={(e) => setRow(i, { name: e.target.value })} />
                )}
                <input className="input px-2 py-1.5 text-right text-sm" aria-label={`Quantidade ${i + 1}`} inputMode="decimal" placeholder="6" value={r.qty} onChange={(e) => setRow(i, { qty: e.target.value })} />
                {linked ? (
                  <select className="input px-1 py-1.5 text-xs" aria-label={`Medida ${i + 1}`} value={r.stockUnit ?? linked.unit} onChange={(e) => setRow(i, { stockUnit: e.target.value as PrepUnit })}>
                    {stockMeasureOptions(linked.unit).map((unit) => <option key={unit} value={unit}>{STOCK_UNIT_SHORT[unit]}</option>)}
                  </select>
                ) : (
                  <select className="input px-1 py-1.5 text-xs" aria-label={`Medida ${i + 1}`} value={r.unit} onChange={(e) => setRow(i, { unit: e.target.value as PrepUnit })}>
                    {(Object.keys(PREP_UNIT_LABELS) as PrepUnit[]).map((u) => (
                      <option key={u} value={u}>{PREP_UNIT_LABELS[u]}</option>
                    ))}
                  </select>
                )}
                {linked ? (
                  <span className="px-2 text-right text-sm text-zinc-700" title={`Custo por ${STOCK_UNIT_SHORT[linked.unit]}`}>{stockUnitCost(linked) ? unitCostLabel(stockUnitCost(linked), linked.unit, formatBRL) : 'Pendente'}</span>
                ) : (
                  <input className="input px-2 py-1.5 text-right text-sm" aria-label={`Preço por ${PREP_UNIT_LABELS[r.unit]} ${i + 1}`} inputMode="decimal" placeholder="0,00" value={r.price} onChange={(e) => setRow(i, { price: e.target.value })} />
                )}
                <button type="button" className="w-4 text-zinc-400 hover:text-red-600" aria-label={`Remover matéria-prima ${i + 1}`} onClick={() => setForm({ ...form, inputs: form.inputs.filter((_, j) => j !== i) })}>
                  ✕
                </button>
                </div>
              );
            })}
            <p className="text-xs text-zinc-500">
              Preço de compra por medida: ex.: R$ 42,99 o kg. Item do estoque usa o custo médio das compras e a produção dá baixa nele.
            </p>
            <button type="button" className="text-sm text-[var(--brand)] hover:underline" onClick={() => setForm({ ...form, inputs: [...form.inputs, { name: '', qty: '', unit: 'KG', price: '' }] })}>
              + Matéria-prima
            </button>
          </div>
        </div>

        <div className="grid grid-cols-[6rem_1fr] gap-2">
          <div>
            <label className="label" htmlFor="prep-yield">Rendeu</label>
            <input id="prep-yield" className="input" inputMode="numeric" placeholder="100" value={form.yieldQty} onChange={(e) => setForm({ ...form, yieldQty: e.target.value.replace(/\D/g, '') })} />
          </div>
          <div>
            <label className="label" htmlFor="prep-label">Unidade pronta</label>
            <input id="prep-label" className="input" placeholder="Ex.: hambúrguer de 100 g" value={form.yieldLabel} onChange={(e) => setForm({ ...form, yieldLabel: e.target.value })} />
          </div>
        </div>

        <dl className="space-y-1 rounded-lg bg-zinc-50 p-3 text-sm">
          {s.lines.map((l, i) => (
            <div key={i} className="flex justify-between gap-2 text-zinc-600">
              <dt>
                {l.name}
                {l.sharePct !== null && <span className="text-zinc-400"> ({l.sharePct.toLocaleString('pt-BR')}%)</span>}
              </dt>
              <dd>{formatBRL(l.costCents)}</dd>
            </div>
          ))}
          <div className="flex justify-between gap-2 font-semibold">
            <dt>Custo da receita</dt>
            <dd>{formatBRL(s.totalCents)}</dd>
          </div>
          <div className="my-1 border-t border-zinc-200" />
          <div className="flex justify-between gap-2 font-semibold text-emerald-700">
            <dt>Custo de 1 {unitName}</dt>
            <dd>{yieldQty ? formatBRL(s.unitCostCents) : '—'}</dd>
          </div>
        </dl>

        {prep?.usedBy ? <p className="text-xs text-zinc-600">Usado em {prep.usedBy} produto(s): ao salvar, o custo deles é atualizado.</p> : null}
        <ErrorBox message={error} />
        <div className="flex gap-2">
          <button className="btn-primary" disabled={saving}>{saving ? 'Salvando...' : 'Salvar'}</button>
          {prep && (
            <button type="button" className="btn-ghost text-red-600" onClick={() => onRemove(prep)}>
              Apagar
            </button>
          )}
        </div>
      </form>
    </aside>
  );
}
