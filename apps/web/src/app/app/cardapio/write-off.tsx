'use client';

import { useEffect, useState } from 'react';
import {
  formatBRL,
  fromMilli,
  STOCK_UNIT_SHORT,
  stockUnitCost,
  WRITE_OFF_ACCOUNT,
  WRITE_OFF_LABELS,
  WRITE_OFF_REASONS,
  type StockItem,
  type StockUnit,
  type WriteOffKind,
} from '@delivery360/shared';
import { ErrorBox, Spinner } from '@/components/ui';
import { Combobox } from '@/components/combobox';
import { api } from '@/lib/api';
import { storeTz } from '@/lib/timezone';

const plain = (v: string) => v.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
const parseQty = (t: string) => {
  const v = t.trim();
  const n = Number(v.includes(',') ? v.replace(/\./g, '').replace(',', '.') : v);
  return Number.isFinite(n) ? n : NaN;
};
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: storeTz() });
const fmtQty = (milli: number, unit: string) =>
  `${fromMilli(milli).toLocaleString('pt-BR', { maximumFractionDigits: 3 })} ${STOCK_UNIT_SHORT[unit as StockUnit] ?? unit}`;

const ACCOUNT_NAMES: Record<string, string> = { '3.4': '3.4 Perdas e desperdício', '8.6': '8.6 Uso e consumo interno' };

/**
 * Registrar perda ou uso e consumo: tira os itens do estoque pelo custo médio
 * e, na DRE, o custo passa da conta da compra para Perdas (3.4) ou Uso e consumo (8.6). O caixa não muda.
 */
export function WriteOffForm({ items, onClose, onDone, Aside }: {
  items: StockItem[];
  onClose: () => void;
  onDone: () => void;
  Aside: (p: { title: string; onClose: () => void; children: React.ReactNode }) => React.ReactNode;
}) {
  const [kind, setKind] = useState<WriteOffKind>('PERDA');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [lines, setLines] = useState([{ name: '', qty: '' }]);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const byName = new Map(items.map((i) => [plain(i.name), i]));
  const edit = () => setRequestId(null);

  const rows = lines.map((l) => {
    const item = byName.get(plain(l.name));
    const qty = parseQty(l.qty);
    const cost = item && qty > 0 ? Math.round(qty * stockUnitCost(item)) : 0;
    return { ...l, item, qty, cost };
  });
  const total = rows.reduce((s, r) => s + r.cost, 0);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!reason) return setError('Escolha o motivo.');
    if (reason === 'OUTRO' && !note.trim()) return setError('Descreva o motivo.');
    const filled = rows.filter((r) => r.name.trim() || r.qty);
    if (!filled.length) return setError('Escolha pelo menos um item.');
    const bad = filled.find((r) => !r.item || !(r.qty > 0));
    if (bad) return setError(bad.item ? `Informe a quantidade de ${bad.item.name}.` : `"${bad.name}" não está no estoque.`);
    const key = requestId ?? crypto.randomUUID();
    setRequestId(key);
    setSaving(true);
    setError(null);
    try {
      await api('/estoque/baixas', {
        method: 'POST',
        tenant: true,
        body: { kind, reason, note: note.trim() || undefined, requestId: key, items: filled.map((r) => ({ itemId: r.item!.id, qty: r.qty })) },
      });
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Aside title="Perda ou uso e consumo" onClose={onClose}>
      <form className="space-y-3" onSubmit={save}>
        <div className="grid grid-cols-2 gap-2">
          {(['PERDA', 'USO_CONSUMO'] as WriteOffKind[]).map((k) => (
            <button
              key={k}
              type="button"
              disabled={saving}
              className={`rounded-lg border px-3 py-2 text-sm ${kind === k ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-200'}`}
              onClick={() => { edit(); setKind(k); setReason(''); }}
            >
              {WRITE_OFF_LABELS[k]}
            </button>
          ))}
        </div>
        <p className="text-xs text-zinc-500">
          {kind === 'PERDA' ? 'Produto vencido, estragado, danificado ou feito errado.' : 'Produto usado na casa: refeição da equipe, cortesia, degustação.'}
        </p>
        <label className="label">
          Motivo
          <select className="input" required disabled={saving} value={reason} onChange={(e) => { edit(); setReason(e.target.value); }}>
            <option value="">Escolha</option>
            {WRITE_OFF_REASONS[kind].map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
          </select>
        </label>
        <div className="space-y-1.5">
          <div className="item-row grid grid-cols-[1fr_5rem_5rem_auto] [--item-cols:2] gap-1.5 text-xs text-zinc-500">
            <span>Item do estoque</span><span>Qtd.</span><span className="text-right">Custo</span><span className="w-4" />
          </div>
          {rows.map((r, n) => (
            <div key={n} className="item-row grid grid-cols-[1fr_5rem_5rem_auto] [--item-cols:2] items-center gap-1.5">
              <Combobox id={`wo-item-${n}`} placeholder="Ex.: Pão brioche" value={r.name} options={items.map((i) => i.name)}
                onChange={(v) => { edit(); setLines(lines.map((l, i) => (i === n ? { ...l, name: v } : l))); }} />
              <input className="input px-2 py-1.5 text-right text-sm" aria-label={`Quantidade ${n + 1}`} inputMode="decimal" disabled={saving}
                placeholder={r.item ? STOCK_UNIT_SHORT[r.item.unit] : ''} value={lines[n].qty}
                onChange={(e) => { edit(); setLines(lines.map((l, i) => (i === n ? { ...l, qty: e.target.value } : l))); }} />
              <span className="text-right text-sm text-zinc-600">{r.cost ? formatBRL(r.cost) : '—'}</span>
              <button type="button" className="w-4 text-zinc-400" aria-label={`Tirar linha ${n + 1}`} disabled={saving || lines.length === 1}
                onClick={() => { edit(); setLines(lines.filter((_, i) => i !== n)); }}>×</button>
            </div>
          ))}
          <button type="button" className="text-sm underline" disabled={saving} onClick={() => { edit(); setLines([...lines, { name: '', qty: '' }]); }}>+ Outro item</button>
        </div>
        <label className="label">
          Observação {reason === 'OUTRO' ? '(obrigatória)' : '(opcional)'}
          <input className="input" maxLength={200} disabled={saving} value={note} placeholder="Ex.: caixa caiu no descarregamento" onChange={(e) => { edit(); setNote(e.target.value); }} />
        </label>
        <p className="rounded-lg bg-zinc-50 px-3 py-2 text-sm">
          Custo total <b>{formatBRL(total)}</b>. Sai do estoque agora e, na DRE, vai para {ACCOUNT_NAMES[WRITE_OFF_ACCOUNT[kind]]}. O caixa não muda: o dinheiro já saiu na compra.
        </p>
        <ErrorBox message={error} />
        <button className="btn-primary w-full" disabled={saving}>{saving ? 'Registrando...' : `Registrar ${WRITE_OFF_LABELS[kind].toLowerCase()}`}</button>
      </form>
    </Aside>
  );
}

interface WriteOffRow {
  id: string;
  kind: WriteOffKind;
  reasonLabel: string;
  note: string | null;
  userName: string | null;
  totalCents: number;
  orderNumber: number | null;
  createdAt: string;
  items: { name: string; unit: string; qtyMilli: number; costCents: number }[];
}

/** Relatório de perdas e uso e consumo, separado das vendas. */
export function WriteOffReport({ revision }: { revision: number }) {
  const [from, setFrom] = useState(() => `${today().slice(0, 7)}-01`);
  const [to, setTo] = useState(today);
  const [data, setData] = useState<{
    totals: Record<WriteOffKind, number>;
    byReason: { kind: WriteOffKind; reason: string; label: string; count: number; totalCents: number }[];
    rows: WriteOffRow[];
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
    api<NonNullable<typeof data>>(`/estoque/baixas?from=${from}&to=${to}`, { tenant: true })
      .then((r) => { if (current) setData(r); })
      .catch((e: Error) => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [from, to, revision]);

  return (
    <section className="card space-y-3">
      <h3 className="font-semibold">Perdas e uso e consumo</h3>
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
          <div className="rounded-lg bg-red-50 p-3 text-sm">Perdas (DRE 3.4)<b className="block text-lg">{formatBRL(data.totals.PERDA)}</b></div>
          <div className="rounded-lg bg-amber-50 p-3 text-sm">Uso e consumo (DRE 8.6)<b className="block text-lg">{formatBRL(data.totals.USO_CONSUMO)}</b></div>
        </div>
        {data.byReason.length > 0 && <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-zinc-500"><th className="font-normal">Motivo</th><th className="text-right font-normal">Vezes</th><th className="text-right font-normal">Custo</th></tr></thead>
          <tbody className="divide-y divide-zinc-100">{data.byReason.map((g) => (
            <tr key={`${g.kind}:${g.reason}`}><td className="py-1">{WRITE_OFF_LABELS[g.kind]} · {g.label}</td><td className="text-right">{g.count}</td><td className="text-right">{formatBRL(g.totalCents)}</td></tr>
          ))}</tbody>
        </table>}
        {data.rows.length === 0 ? <p className="text-sm text-zinc-500">Nenhuma perda ou consumo no período.</p> : (
          <details className="text-sm">
            <summary className="cursor-pointer font-medium">Lançamentos do período ({data.rows.length})</summary>
            <ul className="divide-y divide-zinc-100">{data.rows.map((r) => (
              <li key={r.id} className="flex flex-wrap justify-between gap-2 py-2">
                <span>
                  {WRITE_OFF_LABELS[r.kind]} · {r.reasonLabel}{r.orderNumber ? ` · pedido #${r.orderNumber}` : ''}
                  <span className="block text-xs text-zinc-500">
                    {r.items.length ? r.items.map((i) => `${i.name} ${fmtQty(i.qtyMilli, i.unit)}`).join(', ') : 'Sem itens de estoque na ficha técnica'}
                  </span>
                  <span className="block text-xs text-zinc-500">
                    {new Date(r.createdAt).toLocaleString('pt-BR', { timeZone: storeTz() })}{r.userName ? ` · ${r.userName}` : ''}{r.note ? ` · ${r.note}` : ''}
                  </span>
                </span>
                <b>{formatBRL(r.totalCents)}</b>
              </li>
            ))}</ul>
          </details>
        )}
      </>}
    </section>
  );
}
