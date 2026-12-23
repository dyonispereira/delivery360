'use client';

import { useEffect, useState } from 'react';
import { blendProblem, blendTotalPct, blendWeights, formatBRL, isMassUnit, parseBRL, PREP_UNIT_LABELS, prepSummary, STOCK_UNIT_SHORT, stockUnitCost, stockMeasureOptions, unitCostLabel, convertStockQty, type Prep, type PrepInput, type PrepUnit, type StockItem } from '@delivery360/shared';
import { Combobox } from '@/components/combobox';
import { ErrorBox, Reveal, Spinner } from '@/components/ui';
import { api } from '@/lib/api';

interface InputRow {
  name: string;
  qty: string;
  unit: PrepUnit;
  price: string;
  stockUnit?: PrepUnit;
  /** Blend por percentual (ex.: "40"). */
  pct: string;
}
interface Form {
  id?: string;
  name: string;
  yieldQty: string;
  yieldLabel: string;
  inputs: InputRow[];
  /** Blend por percentual: informa o peso de 1 unidade e o % de cada corte. */
  blend: boolean;
  unitGrams: string;
}

/** Aceita 1,5 ou 1.5. */
const num = (t: string) => {
  const v = t.trim();
  const n = Number(v.includes(',') ? v.replace(/\./g, '').replace(',', '.') : v);
  return Number.isFinite(n) ? n : NaN;
};
const qtyText = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 3, useGrouping: false });
const money = (c: number) => (c / 100).toFixed(2).replace('.', ',');
const newRow = (): InputRow => ({ name: '', qty: '', unit: 'KG', price: '', pct: '' });
const empty = (): Form => ({ name: '', yieldQty: '', yieldLabel: '', inputs: [newRow()], blend: false, unitGrams: '' });
const toForm = (p: Prep): Form => ({
  id: p.id,
  name: p.name,
  yieldQty: String(p.yieldQty),
  yieldLabel: p.yieldLabel,
  inputs: p.inputs.map((i) => ({ name: i.name, qty: qtyText(i.qty), unit: i.unit, price: money(i.priceCents), pct: typeof i.pct === 'number' ? qtyText(i.pct) : '' })),
  blend: !!p.blendUnitGrams,
  unitGrams: p.blendUnitGrams ? String(p.blendUnitGrams) : '',
});
/** Peso em gramas para ler: 480 g, 4,8 kg. */
const gramsText = (g: number) => (g >= 1000 ? `${(g / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 3 })} kg` : `${g.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} g`);
const plain = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
type StockByName = Map<string, StockItem>;
/**
 * Matéria-prima com o mesmo nome de um item do estoque fica ligada a ele: medida e preço (custo médio) vêm do estoque.
 * No blend, a quantidade do lote sai do percentual (peso de 1 unidade × % × rendimento).
 */
const parsedInputs = (rows: InputRow[], stock: StockByName, blend?: { unitGrams: number; yieldQty: number }): PrepInput[] =>
  rows
    .filter((r) => r.name.trim())
    .map((r) => {
      const s = stock.get(plain(r.name));
      const base: PrepInput = s
        ? { name: s.name, qty: convertStockQty(num(r.qty) || 0, r.stockUnit ?? s.unit, s.unit), unit: s.unit, priceCents: stockUnitCost(s), stockItemId: s.id }
        : { name: r.name.trim(), qty: num(r.qty) || 0, unit: r.unit, priceCents: parseBRL(r.price || '0') ?? 0 };
      if (!blend) return base;
      const pct = num(r.pct) || 0;
      return { ...base, pct, qty: blendWeights(pct, blend.unitGrams, blend.yieldQty, base.unit).batchQty };
    });
const blendOf = (form: Form) => (form.blend ? { unitGrams: Math.round(num(form.unitGrams)) || 0, yieldQty: Math.round(num(form.yieldQty)) || 0 } : undefined);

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
    const blend = blendOf(form);
    const inputs = parsedInputs(form.inputs, stock, blend);
    if (!form.name.trim()) return setError('Dê um nome ao preparo.');
    if (!inputs.length) return setError('Cadastre pelo menos uma matéria-prima.');
    if (!(yieldQty >= 1)) return setError('Informe quantas unidades a receita rende (ex.: 100).');
    if (blend) {
      const problem = blendProblem(inputs, blend.unitGrams);
      if (problem) return setError(problem);
    } else if (inputs.some((i) => !(i.qty > 0))) return setError('Confira a quantidade de cada matéria-prima.');
    setSaving(true);
    setError(null);
    const yieldLabel = form.yieldLabel.trim() || (blend ? `unidade de ${blend.unitGrams} g` : undefined);
    const body = { name: form.name.trim(), yieldQty, yieldLabel, inputs, blendUnitGrams: blend ? blend.unitGrams : null };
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
    <div className="grid grid-cols-1 gap-4 lg:has-[>:nth-child(2)]:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
      <div className="space-y-4">
        <div className="card space-y-2 text-sm text-zinc-700">
          <h2 className="font-semibold text-zinc-900">Preparos da casa</h2>
          <p>
            Para o que você produz: hambúrguer, molho, massa. Cadastre a matéria-prima de uma receita e quanto ela rende. Ex.: 6 kg de coxão duro + 4 kg de ponta de
            peito rendem 100 hambúrgueres de 100 g.
          </p>
          <p>
            Para hambúrguer de blend, use <b>Blend por percentual</b>: informe o peso de 1 hambúrguer e o % de cada corte (ex.: 40% patinho, 30% maminha, 30% bacon). O
            sistema mostra o peso de cada corte.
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
                  Rende {p.yieldQty} {p.yieldLabel} · {p.blendUnitGrams ? p.inputs.map((i) => `${i.name} ${qtyText(i.pct ?? 0)}%`).join(' + ') : p.inputs.map((i) => i.name).join(', ')}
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
      {form && <Reveal key={form.id ?? 'novo'}><PrepForm stock={stock} form={form} setForm={setForm} onSubmit={save} onRemove={remove} prep={preps.find((p) => p.id === form.id)} saving={saving} error={error} /></Reveal>}
      {!form && <ErrorBox message={error} />}
    </div>
  );
}

/** Cores das fatias do blend (repete depois da sexta). */
const SLICE = ['bg-orange-600', 'bg-amber-500', 'bg-[var(--noite)]', 'bg-red-500', 'bg-emerald-500', 'bg-sky-600'];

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
  const blend = blendOf(form);
  const s = prepSummary(parsedInputs(form.inputs, stock, blend), yieldQty);
  const setRow = (i: number, patch: Partial<InputRow>) => setForm({ ...form, inputs: form.inputs.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const unitName = form.yieldLabel.trim() || (blend?.unitGrams ? `unidade de ${blend.unitGrams} g` : 'unidade');
  const named = form.inputs.filter((r) => r.name.trim());
  const total = blendTotalPct(named.map((r) => num(r.pct) || 0));
  const cols = form.blend ? 'grid-cols-[1fr_3.75rem_4.5rem_5.5rem_auto]' : 'grid-cols-[1fr_4.5rem_5.5rem_5.5rem_auto]';
  // Ao trocar para blend, sugere o % que a receita em quilos já tem; corte digitado à mão fica em kg.
  const toBlend = () => {
    const shares = prepSummary(parsedInputs(form.inputs, stock), yieldQty || 1).lines.map((l) => l.sharePct);
    let k = 0;
    const inputs = form.inputs.map((r) => {
      const unit = isMassUnit(r.unit) ? r.unit : 'KG';
      if (!r.name.trim()) return { ...r, unit };
      const share = shares[k++];
      return { ...r, unit, pct: r.pct || (share !== null && share !== undefined ? qtyText(share) : '') };
    });
    setForm({ ...form, blend: true, inputs });
  };

  const yieldFields = (
    <div className="grid grid-cols-[7.5rem_1fr] gap-2">
      <div>
        <label className="label" htmlFor="prep-yield">{form.blend ? 'Rende por lote' : 'Rendeu'}</label>
        <input id="prep-yield" className="input" inputMode="numeric" placeholder="100" value={form.yieldQty} onChange={(e) => setForm({ ...form, yieldQty: e.target.value.replace(/\D/g, '') })} />
      </div>
      <div>
        <label className="label" htmlFor="prep-label">Unidade pronta</label>
        <input id="prep-label" className="input" placeholder={form.blend ? 'Ex.: hambúrguer de 120 g' : 'Ex.: hambúrguer de 100 g'} value={form.yieldLabel} onChange={(e) => setForm({ ...form, yieldLabel: e.target.value })} />
      </div>
    </div>
  );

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

        <div className="grid grid-cols-2 overflow-hidden rounded-lg border border-zinc-300 text-sm" role="group" aria-label="Como montar a receita">
          <button type="button" aria-pressed={!form.blend} className={`px-2 py-1.5 ${!form.blend ? 'bg-zinc-900 font-semibold text-white' : 'text-zinc-700'}`} onClick={() => setForm({ ...form, blend: false })}>
            Por quantidade (kg)
          </button>
          <button type="button" aria-pressed={form.blend} className={`px-2 py-1.5 ${form.blend ? 'bg-zinc-900 font-semibold text-white' : 'text-zinc-700'}`} onClick={toBlend}>
            Blend por percentual
          </button>
        </div>

        {form.blend && (
          <>
            <div>
              <label className="label" htmlFor="prep-grams">Peso de 1 unidade, cru (gramas)</label>
              <input id="prep-grams" className="input" inputMode="numeric" placeholder="120" value={form.unitGrams} onChange={(e) => setForm({ ...form, unitGrams: e.target.value.replace(/\D/g, '') })} />
            </div>
            {yieldFields}
          </>
        )}

        <div>
          <span className="label">{form.blend ? 'Cortes do blend' : 'Matéria-prima de uma receita'}</span>
          <div className="space-y-2">
            <div className={`item-row grid ${cols} gap-1.5 text-xs text-zinc-500`}>
              <span>{form.blend ? 'Corte' : 'Item'}</span>
              <span>{form.blend ? '%' : 'Quantidade'}</span>
              <span>Medida</span>
              <span>{form.blend ? 'Preço' : 'Preço (R$)'}</span>
              <span className="w-4" />
            </div>
            {form.inputs.map((r, i) => {
              const linked = stock.get(plain(r.name));
              const unit = linked ? linked.unit : r.unit;
              const pct = num(r.pct) || 0;
              const w = blend && pct > 0 && blend.unitGrams > 0 ? blendWeights(pct, blend.unitGrams, Math.max(1, blend.yieldQty), 'G') : null;
              const unitOptions = linked ? stockMeasureOptions(linked.unit) : (Object.keys(PREP_UNIT_LABELS) as PrepUnit[]).filter((u) => !form.blend || isMassUnit(u));
              return (
                <div key={i}>
                  <div className={`item-row grid ${cols} items-center gap-1.5`}>
                    {stock.size > 0 ? (
                      <Combobox id={`prep-input-${i}`} placeholder={form.blend ? 'Ex.: Patinho' : 'Ex.: Coxão duro'} value={r.name} onChange={(v) => setRow(i, { name: v, stockUnit: undefined })} options={[...stock.values()].map((x) => x.name)} />
                    ) : (
                      <input className="input px-2 py-1.5 text-sm" aria-label={`Matéria-prima ${i + 1}`} placeholder={form.blend ? 'Ex.: Patinho' : 'Ex.: Coxão duro'} value={r.name} onChange={(e) => setRow(i, { name: e.target.value })} />
                    )}
                    {form.blend ? (
                      <input className="input px-2 py-1.5 text-right text-sm" aria-label={`Percentual ${i + 1}`} inputMode="decimal" placeholder="40" value={r.pct} onChange={(e) => setRow(i, { pct: e.target.value })} />
                    ) : (
                      <input className="input px-2 py-1.5 text-right text-sm" aria-label={`Quantidade ${i + 1}`} inputMode="decimal" placeholder="6" value={r.qty} onChange={(e) => setRow(i, { qty: e.target.value })} />
                    )}
                    {linked && form.blend ? (
                      <span className="px-2 text-xs text-zinc-600">{STOCK_UNIT_SHORT[linked.unit]}</span>
                    ) : (
                      <select
                        className="input px-1 py-1.5 text-xs"
                        aria-label={`Medida ${i + 1}`}
                        value={linked ? r.stockUnit ?? linked.unit : r.unit}
                        onChange={(e) => setRow(i, linked ? { stockUnit: e.target.value as PrepUnit } : { unit: e.target.value as PrepUnit })}
                      >
                        {unitOptions.map((u) => <option key={u} value={u}>{linked ? STOCK_UNIT_SHORT[u] : PREP_UNIT_LABELS[u]}</option>)}
                      </select>
                    )}
                    {linked ? (
                      <span className="px-2 text-right text-sm text-zinc-700" title={`Custo por ${STOCK_UNIT_SHORT[linked.unit]}`}>{stockUnitCost(linked) ? unitCostLabel(stockUnitCost(linked), linked.unit, formatBRL) : 'Pendente'}</span>
                    ) : (
                      <input className="input px-2 py-1.5 text-right text-sm" aria-label={`Preço por ${PREP_UNIT_LABELS[unit]} ${i + 1}`} inputMode="decimal" placeholder="0,00" value={r.price} onChange={(e) => setRow(i, { price: e.target.value })} />
                    )}
                    <button type="button" className="w-4 text-zinc-400 hover:text-red-600" aria-label={`Remover matéria-prima ${i + 1}`} onClick={() => setForm({ ...form, inputs: form.inputs.filter((_, j) => j !== i) })}>
                      ✕
                    </button>
                  </div>
                  {form.blend && r.name.trim() && (
                    <p className="mt-0.5 text-xs text-emerald-700">
                      {w ? `${gramsText(w.perUnitGrams)} por unidade${blend!.yieldQty ? ` · ${gramsText(w.batchQty)} no lote de ${blend!.yieldQty}` : ''}` : 'Informe o % e o peso de 1 unidade para ver o peso previsto'}
                      {linked && !isMassUnit(linked.unit) && <span className="text-red-700"> · este item do estoque não é medido em peso</span>}
                    </p>
                  )}
                </div>
              );
            })}
            {form.blend ? (
              <p className="text-xs text-zinc-500">Cada corte em peso (kg ou g). Tempero e sal também podem entrar com um % pequeno.</p>
            ) : (
              <p className="text-xs text-zinc-500">
                Preço de compra por medida: ex.: R$ 42,99 o kg. Item do estoque usa o custo médio das compras e a produção dá baixa nele.
              </p>
            )}
            <button type="button" className="text-sm text-zinc-900 underline underline-offset-4" onClick={() => setForm({ ...form, inputs: [...form.inputs, newRow()] })}>
              {form.blend ? '+ Corte' : '+ Matéria-prima'}
            </button>
          </div>
        </div>

        {form.blend && named.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex h-2.5 overflow-hidden rounded-full bg-zinc-100" aria-hidden>
              {named.map((r, k) => (
                <div key={k} className={SLICE[k % SLICE.length]} style={{ width: `${Math.min(100, Math.max(0, num(r.pct) || 0))}%` }} />
              ))}
            </div>
            <p className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${total === 100 ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'}`}>
              {total === 100
                ? '✓ 100% · blend completo'
                : total < 100
                  ? `${total.toLocaleString('pt-BR')}% · faltam ${(Math.round((100 - total) * 10) / 10).toLocaleString('pt-BR')}% para fechar`
                  : `${total.toLocaleString('pt-BR')}% · passou ${(Math.round((total - 100) * 10) / 10).toLocaleString('pt-BR')}% de 100%`}
            </p>
          </div>
        )}

        {!form.blend && yieldFields}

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
            <dt>Custo {form.blend && blend?.unitGrams && yieldQty ? `do lote (${gramsText((blend.unitGrams * yieldQty * total) / 100)})` : 'da receita'}</dt>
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
