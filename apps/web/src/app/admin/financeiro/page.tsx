'use client';

import { useEffect, useMemo, useState } from 'react';
import { formatBRL } from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { ColumnLabel, Kpi } from '@/app/app/gestao/indicadores';
import { api } from '@/lib/api';

interface Invoices {
  count: number;
  amountCents: number;
  paidCents: number;
  openCents: number;
  overdueCents: number;
}
interface Finance {
  orders: number;
  revenueCents: number;
  appsCount: number;
  appsCents: number;
  onlineCount: number;
  onlineCents: number;
  offlineCount: number;
  offlineCents: number;
  splitCents: number;
  invoicedCents: number;
  toInvoiceCents: number;
  commissionCents: number;
}
interface FinanceRow extends Finance {
  tenantId: string;
  name: string;
  status: string;
  asaasConnected: boolean;
  paymentProvider?: string | null;
  sandbox: boolean;
  custom: boolean;
  bps: number;
  fixedCents: number;
  label: string;
  invoices: Invoices;
}
interface FinanceReport {
  from: string;
  to: string;
  by: 'day' | 'month';
  rows: FinanceRow[];
  totals: Finance & { invoices: Invoices };
  series: { key: string; revenueCents: number; splitCents: number; invoiceCents: number; commissionCents: number }[];
}

/** Datas em Brasília (AAAA-MM-DD). */
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
function shiftMonth(day: string, n: number) {
  const d = new Date(`${day.slice(0, 7)}-01T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 10);
}
const lastDayOf = (firstDay: string) => {
  const d = new Date(`${shiftMonth(firstDay, 1)}T00:00:00Z`);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
};
const PRESETS = [
  { key: 'mes', label: 'Este mês', range: () => [`${today().slice(0, 8)}01`, today()] },
  { key: 'passado', label: 'Mês passado', range: () => [shiftMonth(today(), -1), lastDayOf(shiftMonth(today(), -1))] },
  { key: '3m', label: 'Últimos 3 meses', range: () => [shiftMonth(today(), -2), today()] },
  { key: 'ano', label: 'Este ano', range: () => [`${today().slice(0, 4)}-01-01`, today()] },
] as const;

const COLORS = { split: '#f2581d', invoice: '#ffb81c' };
const br = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;
const bucketLabel = (key: string, by: 'day' | 'month') => (by === 'day' ? br(key) : `${key.slice(5, 7)}/${key.slice(2, 4)}`);
const pct = (part: number, whole: number) => (whole ? `${((part / whole) * 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%` : '0%');

/** Colunas empilhadas: comissão do split (verde) + da fatura (laranja). */
function CommissionColumns({ data }: { data: FinanceReport }) {
  const max = Math.max(...data.series.map((s) => s.commissionCents), 1);
  return (
    <div>
      <div className="flex h-44 items-end gap-0.5">
        {data.series.map((s, i) => (
          <div
            key={s.key}
            className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
            title={`${bucketLabel(s.key, data.by)}: comissão ${formatBRL(s.commissionCents)} (split ${formatBRL(s.splitCents)} · fatura ${formatBRL(s.invoiceCents)}) sobre ${formatBRL(s.revenueCents)} vendidos`}
          >
            <div className="flex w-full flex-col justify-end overflow-hidden rounded-t" style={{ height: `${(s.commissionCents / max) * 100}%`, minHeight: s.commissionCents ? 2 : 0 }}>
              <div style={{ background: COLORS.invoice, flexGrow: s.invoiceCents }} />
              <div style={{ background: COLORS.split, flexGrow: s.splitCents }} />
            </div>
            <ColumnLabel i={i} total={data.series.length}>{bucketLabel(s.key, data.by)}</ColumnLabel>
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-4 text-xs text-zinc-600">
        <span className="flex items-center gap-1"><i className="h-2.5 w-2.5 rounded-sm" style={{ background: COLORS.split }} /> Split (já recebido)</span>
        <span className="flex items-center gap-1"><i className="h-2.5 w-2.5 rounded-sm" style={{ background: COLORS.invoice }} /> Fatura mensal</span>
      </div>
    </div>
  );
}

/** Faturamento por restaurante: barra dividida em Asaas, fora do Asaas e apps. */
function RevenueBars({ rows }: { rows: FinanceRow[] }) {
  const sorted = [...rows].filter((r) => r.revenueCents > 0).sort((a, b) => b.revenueCents - a.revenueCents);
  const max = Math.max(...sorted.map((r) => r.revenueCents), 1);
  if (!sorted.length) return <p className="text-sm text-zinc-500">Nenhuma venda no período.</p>;
  return (
    <div className="space-y-2.5">
      {sorted.map((r) => (
        <div key={r.tenantId} className="grid grid-cols-[minmax(0,10rem)_1fr_auto] items-center gap-3 text-sm">
          <span className="truncate" title={r.name}>{r.name}</span>
          <div className="flex h-3 overflow-hidden rounded-full bg-zinc-100" style={{ width: `${(r.revenueCents / max) * 100}%` }} title={`Asaas ${formatBRL(r.onlineCents)} · fora do Asaas ${formatBRL(r.offlineCents)} · apps ${formatBRL(r.appsCents)}`}>
            <div style={{ background: '#f2581d', flexGrow: r.onlineCents }} />
            <div style={{ background: '#ffb81c', flexGrow: r.offlineCents }} />
            <div style={{ background: '#c9bdb3', flexGrow: r.appsCents }} />
          </div>
          <span className="w-28 text-right tabular-nums">{formatBRL(r.revenueCents)}</span>
        </div>
      ))}
      <div className="flex flex-wrap gap-4 pt-1 text-xs text-zinc-600">
        <span className="flex items-center gap-1"><i className="h-2.5 w-2.5 rounded-sm bg-[#f2581d]" /> Pago no site (Asaas)</span>
        <span className="flex items-center gap-1"><i className="h-2.5 w-2.5 rounded-sm bg-[#ffb81c]" /> Fora do Asaas (balcão, dinheiro, maquininha, salão)</span>
        <span className="flex items-center gap-1"><i className="h-2.5 w-2.5 rounded-sm bg-[#c9bdb3]" /> iFood, 99Food, Keeta (sem comissão)</span>
      </div>
    </div>
  );
}

/** Planilha (CSV, separador ;) para abrir no Excel. */
function downloadCsv(d: FinanceReport) {
  const money = (c: number) => (c / 100).toFixed(2).replace('.', ',');
  const head = ['Restaurante', 'Taxa', 'Pedidos', 'Faturamento', 'Pago no site (Asaas)', 'Fora do Asaas', 'Apps', 'Comissão split', 'Comissão faturada', 'Comissão a faturar', 'Comissão total', 'Faturas pagas', 'Faturas em aberto', 'Faturas atrasadas'];
  const lines = d.rows.map((r) =>
    [r.name, r.label, r.orders, money(r.revenueCents), money(r.onlineCents), money(r.offlineCents), money(r.appsCents), money(r.splitCents), money(r.invoicedCents), money(r.toInvoiceCents), money(r.commissionCents), money(r.invoices.paidCents), money(r.invoices.openCents), money(r.invoices.overdueCents)]
      // Nome que começa com = + - @ viraria fórmula no Excel: o apóstrofo deixa como texto.
      .map((v) => `"${String(v).replace(/^(?=[=+\-@\t\r])(?!-?[\d.,]+$)/, "'").replace(/"/g, '""')}"`)
      .join(';'),
  );
  const blob = new Blob([`﻿${[head.join(';'), ...lines].join('\n')}`], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `financeiro-restora360-${d.from}-a-${d.to}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** Admin (super admin): financeiro da plataforma. Quanto cada restaurante vendeu e quanto a Restora360 ganha. */
export default function PlatformFinancePage() {
  const [preset, setPreset] = useState<string>('mes');
  const [from, setFrom] = useState(`${today().slice(0, 8)}01`);
  const [to, setTo] = useState(today());
  const [data, setData] = useState<FinanceReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    api<FinanceReport>(`/admin/commission/report?from=${from}&to=${to}`).then(setData).catch((e) => setError(e.message));
  }, [from, to]);

  const rows = useMemo(() => (data ? [...data.rows].sort((a, b) => b.commissionCents - a.commissionCents || b.revenueCents - a.revenueCents) : []), [data]);

  if (!data) return error ? <ErrorBox message={error} /> : <Spinner />;
  const t = data.totals;
  const base = t.onlineCents + t.offlineCents;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-3">
        <div className="mr-auto">
          <h1 className="text-xl font-semibold">Financeiro da plataforma</h1>
          <p className="text-sm text-zinc-500">Quanto cada restaurante vendeu e quanto a Restora360 ganha: o split do Asaas (já recebido) e a fatura mensal das vendas sem split.</p>
        </div>
        <button className="btn-ghost" onClick={() => downloadCsv(data)}>Baixar planilha</button>
      </div>

      <div className="card flex flex-wrap items-end gap-2">
        {PRESETS.map((p) => (
          <button
            key={p.key}
            className={preset === p.key ? 'btn-dark' : 'btn-ghost'}
            onClick={() => {
              const [f, tt] = p.range();
              setPreset(p.key);
              setFrom(f);
              setTo(tt);
            }}
          >
            {p.label}
          </button>
        ))}
        <div className="dates md:ml-auto">
          <label className="label">
            De
            <input type="date" className="input" value={from} onChange={(e) => { setPreset(''); setFrom(e.target.value); }} />
          </label>
          <label className="label">
            Até
            <input type="date" className="input" value={to} onChange={(e) => { setPreset(''); setTo(e.target.value); }} />
          </label>
        </div>
      </div>

      <ErrorBox message={error} />

      <div className="kpis sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Faturamento dos restaurantes" value={formatBRL(t.revenueCents)} hint={`${t.orders.toLocaleString('pt-BR')} pedidos · ${formatBRL(t.appsCents)} de apps`} />
        <Kpi label="Comissão da Restora360" value={formatBRL(t.commissionCents)} hint={`${pct(t.commissionCents, base)} sobre ${formatBRL(base)} (sem apps)`} tone="text-emerald-700" />
        <Kpi label="Já recebido no split" value={formatBRL(t.splitCents)} hint={`${t.onlineCount.toLocaleString('pt-BR')} vendas pagas no site`} />
        <Kpi label="Fatura mensal" value={formatBRL(t.invoicedCents + t.toInvoiceCents)} hint={`${formatBRL(t.invoicedCents)} faturado · ${formatBRL(t.toInvoiceCents)} a faturar`} />
      </div>

      <div className="kpis sm:grid-cols-3">
        <Kpi label="Faturas pagas" value={formatBRL(t.invoices.paidCents)} hint={`${t.invoices.count} fatura(s) dos meses do período`} />
        <Kpi label="Faturas em aberto" value={formatBRL(t.invoices.openCents)} />
        <Kpi label="Faturas atrasadas" value={formatBRL(t.invoices.overdueCents)} tone={t.invoices.overdueCents ? 'text-red-600' : ''} />
      </div>

      <section className="card space-y-3">
        <h2 className="font-semibold">Comissão por {data.by === 'day' ? 'dia' : 'mês'}</h2>
        <CommissionColumns data={data} />
      </section>

      <section className="card space-y-3">
        <h2 className="font-semibold">Faturamento por restaurante</h2>
        <RevenueBars rows={data.rows} />
      </section>

      <section className="card space-y-3 p-0">
        <h2 className="px-4 pt-4 font-semibold">Detalhe por restaurante</h2>
        <div className="overflow-x-auto">
          <CardTable className="w-full text-sm">
            <thead className="text-left text-xs text-zinc-500">
              <tr>
                <th className="px-4 py-2">Restaurante</th>
                <th className="px-4 py-2 text-right">Faturamento</th>
                <th className="px-4 py-2 text-right">Pago no site</th>
                <th className="px-4 py-2 text-right">Fora do Asaas</th>
                <th className="px-4 py-2 text-right">Split</th>
                <th className="px-4 py-2 text-right">Fatura</th>
                <th className="px-4 py-2 text-right">Comissão</th>
                <th className="px-4 py-2 text-right">Faturas</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {rows.map((r) => (
                <tr key={r.tenantId} className="align-top">
                  <td className="px-4 py-3">
                    <div className="font-medium">{r.name}</div>
                    <div className="mt-1 flex flex-wrap gap-1 text-xs text-zinc-500">
                      {r.asaasConnected ? <Badge tone="green">{r.paymentProvider === 'mercadopago' ? 'Mercado Pago' : 'Asaas'}{r.sandbox ? ' (sandbox)' : ''}</Badge> : <Badge tone="amber">Sem conta</Badge>}
                      <span>{r.label}{r.custom ? ' (própria)' : ''}</span>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {formatBRL(r.revenueCents)}
                    <div className="text-xs text-zinc-500">{r.orders} pedidos{r.appsCents ? ` · apps ${formatBRL(r.appsCents)}` : ''}</div>
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">{formatBRL(r.onlineCents)}<div className="text-xs text-zinc-500">{r.onlineCount}</div></td>
                  <td className="px-4 py-3 text-right tabular-nums">{formatBRL(r.offlineCents)}<div className="text-xs text-zinc-500">{r.offlineCount}</div></td>
                  <td className="px-4 py-3 text-right tabular-nums text-emerald-700">{formatBRL(r.splitCents)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">
                    {formatBRL(r.invoicedCents + r.toInvoiceCents)}
                    {r.toInvoiceCents > 0 && <div className="text-xs text-zinc-500">{formatBRL(r.toInvoiceCents)} a faturar</div>}
                  </td>
                  <td className="px-4 py-3 text-right font-semibold tabular-nums">{formatBRL(r.commissionCents)}</td>
                  <td className="px-4 py-3 text-right text-xs tabular-nums">
                    {r.invoices.count === 0 ? (
                      <span className="text-zinc-400">nenhuma</span>
                    ) : (
                      <>
                        {r.invoices.paidCents > 0 && <div className="text-emerald-700">pago {formatBRL(r.invoices.paidCents)}</div>}
                        {r.invoices.openCents - r.invoices.overdueCents > 0 && <div>aberto {formatBRL(r.invoices.openCents - r.invoices.overdueCents)}</div>}
                        {r.invoices.overdueCents > 0 && <div className="text-red-600">atrasado {formatBRL(r.invoices.overdueCents)}</div>}
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot className="font-semibold">
              <tr>
                <td className="px-4 py-3">Total</td>
                <td className="px-4 py-3 text-right tabular-nums">{formatBRL(t.revenueCents)}</td>
                <td className="px-4 py-3 text-right tabular-nums">{formatBRL(t.onlineCents)}</td>
                <td className="px-4 py-3 text-right tabular-nums">{formatBRL(t.offlineCents)}</td>
                <td className="px-4 py-3 text-right tabular-nums">{formatBRL(t.splitCents)}</td>
                <td className="px-4 py-3 text-right tabular-nums">{formatBRL(t.invoicedCents + t.toInvoiceCents)}</td>
                <td className="px-4 py-3 text-right tabular-nums">{formatBRL(t.commissionCents)}</td>
                <td className="px-4 py-3 text-right tabular-nums">{formatBRL(t.invoices.amountCents)}</td>
              </tr>
            </tfoot>
          </CardTable>
        </div>
        <p className="px-4 pb-4 text-xs text-zinc-500">
          Split = comissão que o Asaas separou na hora da venda no site. Fatura = comissão das vendas pagas no site em que o split não saiu, cobrada no fechamento do mês em Comissão. Balcão, salão, totem, dinheiro e maquininha não pagam comissão. &quot;A faturar&quot; usa a taxa de hoje até o mês ser fechado.
        </p>
      </section>
    </div>
  );
}
