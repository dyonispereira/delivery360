'use client';

import { useMemo, useState } from 'react';
import { diagnose, formatBRL, type IfoodTotals } from '@delivery360/shared';
import { ErrorBox } from '@/components/ui';
import { api, apiBlobUrl } from '@/lib/api';

interface SheetResult {
  totals: Omit<IfoodTotals, 'monthlyFeeCents'>;
  columns: Record<string, string>;
  cancelled: number;
}

const MONEY: { key: keyof IfoodTotals; label: string; hint?: string }[] = [
  { key: 'grossCents', label: 'Vendas no iFood (valor dos itens)' },
  { key: 'commissionCents', label: 'Comissão do iFood' },
  { key: 'paymentFeeCents', label: 'Taxa do pagamento online' },
  { key: 'storePromoCents', label: 'Promoções pagas pela loja' },
  { key: 'monthlyFeeCents', label: 'Mensalidade do iFood (por mês)', hint: 'Plano Básico/Entrega: confira no Portal do Parceiro' },
];

const reais = (c: number) => (c / 100).toFixed(2).replace('.', ',');
const cents = (v: string) => {
  const n = Number(v.replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
};
const pct = (bps: number) => `${(bps / 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

/** Portal de vendas: diagnóstico de lucro grátis com a planilha do iFood do restaurante. Nada fica gravado. */
export function DiagnosticoTab() {
  const [restaurant, setRestaurant] = useState('');
  const [orders, setOrders] = useState('');
  const [days, setDays] = useState('30');
  const [money, setMoney] = useState<Record<string, string>>({});
  const [migrate, setMigrate] = useState(30);
  const [sheet, setSheet] = useState<SheetResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);

  const totals: IfoodTotals = {
    orders: Math.max(0, Math.round(Number(orders) || 0)),
    days: Math.min(366, Math.max(1, Math.round(Number(days) || 30))),
    grossCents: cents(money.grossCents ?? ''),
    commissionCents: cents(money.commissionCents ?? ''),
    paymentFeeCents: cents(money.paymentFeeCents ?? ''),
    storePromoCents: cents(money.storePromoCents ?? ''),
    monthlyFeeCents: cents(money.monthlyFeeCents ?? ''),
  };
  const d = useMemo(() => diagnose(totals, { migrateBps: migrate * 100 }), [JSON.stringify(totals), migrate]); // eslint-disable-line react-hooks/exhaustive-deps
  const ready = totals.orders > 0 && totals.grossCents > 0 && restaurant.trim().length >= 2;

  const readFile = async (file: File) => {
    setError(null);
    if (file.size > 3_500_000) return setError('Arquivo grande demais (máximo 3,5 MB). Exporte só o último mês.');
    setReading(true);
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
      const r = await api<SheetResult>('/sales/diagnostico/planilha', { method: 'POST', body: { fileName: file.name, dataBase64: btoa(bin) } });
      setSheet(r);
      setOrders(String(r.totals.orders));
      setDays(String(r.totals.days));
      setMoney((m) => ({
        ...m,
        grossCents: reais(r.totals.grossCents),
        commissionCents: reais(r.totals.commissionCents),
        paymentFeeCents: reais(r.totals.paymentFeeCents),
        storePromoCents: reais(r.totals.storePromoCents),
      }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReading(false);
    }
  };

  const downloadPdf = async () => {
    setSaving(true);
    setError(null);
    try {
      const url = await apiBlobUrl('/sales/diagnostico/pdf', { restaurant: restaurant.trim(), totals, migrateBps: migrate * 100 });
      const a = document.createElement('a');
      a.href = url;
      a.download = `diagnostico-${restaurant.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-')}.pdf`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_380px]" data-testid="diagnostico">
      <section className="card space-y-4">
        <div>
          <h2 className="text-lg font-semibold">Diagnóstico de lucro grátis</h2>
          <p className="text-sm text-zinc-600">
            Peça ao dono a planilha de pedidos do Portal do Parceiro iFood (último mês) e suba aqui. Confira os totais e gere o PDF para deixar com ele. Nada fica gravado.
          </p>
        </div>
        <label className="label" htmlFor="diag-rest">Restaurante</label>
        <input id="diag-rest" className="input" value={restaurant} onChange={(e) => setRestaurant(e.target.value)} placeholder="Ex.: Lanche do Zé" />

        <div className="rounded-lg border border-dashed border-zinc-300 p-4">
          <label className="label" htmlFor="diag-file">Planilha do iFood (.xlsx ou .csv)</label>
          <input id="diag-file" type="file" accept=".xlsx,.csv" disabled={reading} onChange={(e) => e.target.files?.[0] && readFile(e.target.files[0])} className="text-sm" />
          {reading && <p className="mt-2 text-sm text-zinc-500">Lendo a planilha…</p>}
          {sheet && (
            <p className="mt-2 text-xs text-zinc-500">
              Li {sheet.totals.orders} pedidos em {sheet.totals.days} dia(s){sheet.cancelled ? ` (${sheet.cancelled} cancelados fora)` : ''}. Colunas usadas:{' '}
              {Object.values(sheet.columns).join(', ')}.
            </p>
          )}
          <p className="mt-1 text-xs text-zinc-500">Sem planilha? Preencha os totais abaixo com o dono.</p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="diag-orders">Pedidos no período</label>
            <input id="diag-orders" className="input" inputMode="numeric" value={orders} onChange={(e) => setOrders(e.target.value.replace(/\D/g, ''))} />
          </div>
          <div>
            <label className="label" htmlFor="diag-days">Dias do período</label>
            <input id="diag-days" className="input" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} />
          </div>
          {MONEY.map((m) => (
            <div key={m.key}>
              <label className="label" htmlFor={`diag-${m.key}`}>{m.label} (R$)</label>
              <input id={`diag-${m.key}`} className="input" inputMode="decimal" placeholder="0,00" value={money[m.key] ?? ''} onChange={(e) => setMoney({ ...money, [m.key]: e.target.value })} />
              {m.hint && <p className="mt-0.5 text-xs text-zinc-400">{m.hint}</p>}
            </div>
          ))}
        </div>
        <div>
          <label className="label" htmlFor="diag-migrate">Pedidos que podem vir pelo canal próprio: {migrate}%</label>
          <input id="diag-migrate" type="range" min={5} max={100} step={5} value={migrate} onChange={(e) => setMigrate(Number(e.target.value))} className="w-full" />
        </div>
        <ErrorBox message={error} />
      </section>

      <aside className="space-y-4">
        <div className="card space-y-2">
          <h3 className="font-semibold">Resultado (mês de 30 dias)</h3>
          {totals.grossCents > 0 && totals.orders > 0 ? (
            <>
              <p className="text-sm text-zinc-600">{d.ordersMonth} pedidos · {formatBRL(d.grossMonthCents)} em vendas · ticket {formatBRL(d.ticketCents)}</p>
              <div className="rounded-lg bg-red-50 p-3">
                <p className="text-xs text-red-700">Fica com o iFood</p>
                <p className="text-2xl font-bold text-red-700">{formatBRL(d.ifoodMonthCents)}</p>
                <p className="text-xs text-red-700">{pct(d.ifoodShareBps)} da venda · {formatBRL(d.ifoodPerOrderCents)} por pedido</p>
              </div>
              <div className="rounded-lg bg-emerald-50 p-3" data-testid="diag-extra">
                <p className="text-xs text-emerald-800">Sobra a mais com {migrate}% no canal próprio</p>
                <p className="text-2xl font-bold text-emerald-800">{formatBRL(d.extraMonthCents)}/mês</p>
                <p className="text-xs text-emerald-800">{formatBRL(d.extraYearCents)} por ano, já pagando a Restora360 ({formatBRL(d.restoraCents)}/mês)</p>
              </div>
              <ul className="list-disc space-y-1 pl-5 text-sm text-zinc-700">
                {d.findings.map((f) => <li key={f}>{f}</li>)}
              </ul>
            </>
          ) : (
            <p className="text-sm text-zinc-500">Suba a planilha ou preencha pedidos e vendas para ver a conta.</p>
          )}
          <button className="btn-primary w-full" disabled={!ready || saving} onClick={downloadPdf}>
            {saving ? 'Gerando…' : 'Baixar PDF do diagnóstico'}
          </button>
          {!restaurant.trim() && <p className="text-xs text-zinc-400">Preencha o nome do restaurante para gerar o PDF.</p>}
        </div>
        <p className="px-1 text-xs text-zinc-500">É uma estimativa para a conversa: não inclui custo dos produtos, entrega e despesas fixas, e não promete resultado.</p>
      </aside>
    </div>
  );
}
