'use client';

import { useCallback, useEffect, useState } from 'react';
import { formatBRL } from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { ErrorBox, Spinner } from '@/components/ui';
import { api, apiBlobUrl } from '@/lib/api';
import { ColumnLabel, Kpi, Toggle } from '@/app/app/gestao/indicadores';
import { br, monthEnd, monthLabel, monthStart, shiftMonth, todayStr } from '@/app/app/gestao/shared';

interface Kpis {
  spendCents: number;
  impressions: number;
  reach: number;
  clicks: number;
  orders: number;
  revenueCents: number;
  newCustomers: number;
  ctrPct: number | null;
  conversionPct: number | null;
  costPerOrderCents: number | null;
  costPerClickCents: number | null;
  ticketCents: number | null;
  roas: number | null;
}
interface Point {
  key: string;
  label: string;
  from: string;
  to: string;
  spendCents: number;
  orders: number;
  revenueCents: number;
  roas: number | null;
}
export interface TrafficReport {
  from: string;
  to: string;
  whatsappReplies: number;
  total: Kpis;
  campaigns: (Kpis & { id: string; name: string; platformLabel: string; whatsappReplies: number; utmCampaign: string; couponCode: string | null })[];
  byDay: Point[];
  byWeek: Point[];
  byMonth: Point[];
  hasCampaigns: boolean;
  lastMetricDay: string | null;
}

type Grain = 'day' | 'week' | 'month';
const GRAINS: { key: Grain; label: string }[] = [
  { key: 'day', label: 'Dia' },
  { key: 'week', label: 'Semana' },
  { key: 'month', label: 'Mês' },
];

const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const PRESETS: { key: string; label: string; range: () => [string, string] }[] = [
  { key: 'mes', label: 'Este mês', range: () => [monthStart(), todayStr()] },
  { key: 'mespassado', label: 'Mês passado', range: () => [shiftMonth(monthStart(), -1), monthEnd(shiftMonth(monthStart(), -1))] },
  { key: '30d', label: '30 dias', range: () => [addDays(todayStr(), -29), todayStr()] },
  { key: '90d', label: '90 dias', range: () => [addDays(todayStr(), -89), todayStr()] },
];

export const roasText = (v: number | null) => (v === null ? '—' : `${v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}x`);
const money = (v: number | null) => (v === null ? '—' : formatBRL(v));
const pct = (v: number | null) => (v === null ? '—' : `${v.toLocaleString('pt-BR')}%`);
const n = (v: number) => v.toLocaleString('pt-BR');

/**
 * Resultado das campanhas de anúncio: o mesmo painel para o dono (/app/trafego) e para a equipe (admin).
 * `path` = base da API (`/trafego` para o dono, `/admin/trafego/<id>` para a equipe).
 */
export function TrafficReportView({ path, tenant }: { path: string; tenant?: boolean }) {
  const [preset, setPreset] = useState('mes');
  const [range, setRange] = useState<[string, string]>(PRESETS[0].range());
  const [data, setData] = useState<TrafficReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pdfMonth, setPdfMonth] = useState(monthStart().slice(0, 7));
  const [opening, setOpening] = useState(false);

  const load = useCallback(() => {
    setData(null);
    setError(null);
    api<TrafficReport>(`${path}/resultados?from=${range[0]}&to=${range[1]}`, { tenant })
      .then(setData)
      .catch((e) => setError(e.message));
  }, [path, range, tenant]);
  useEffect(load, [load]);
  // O PDF acompanha o período da tela quando ele cabe em um mês (ex.: filtro de novembro gera o PDF de novembro).
  useEffect(() => {
    if (range[0].slice(0, 7) === range[1].slice(0, 7)) setPdfMonth(range[0].slice(0, 7));
  }, [range]);

  const custom = (r: [string, string]) => {
    if (!r[0] || !r[1] || r[0] > r[1]) return;
    setPreset('');
    setRange(r);
  };

  const openPdf = async () => {
    const tab = window.open('', '_blank');
    setOpening(true);
    try {
      const url = await apiBlobUrl(`${path}/relatorio.pdf?month=${pdfMonth}`);
      if (tab) tab.location.href = url;
      else window.location.href = url;
    } catch (e) {
      tab?.close();
      setError((e as Error).message);
    } finally {
      setOpening(false);
    }
  };

  const months = Array.from({ length: 12 }, (_, i) => shiftMonth(monthStart(), -i).slice(0, 7));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <nav className="flex flex-wrap gap-1 rounded-lg bg-zinc-100 p-1">
          {PRESETS.map((p) => (
            <button
              key={p.key}
              onClick={() => {
                setPreset(p.key);
                setRange(p.range());
              }}
              className={`rounded-md px-3 py-1.5 text-sm ${preset === p.key ? 'bg-white font-medium shadow-sm' : 'text-zinc-600'}`}
            >
              {p.label}
            </button>
          ))}
        </nav>
        <div className="dates text-sm text-zinc-600 md:items-center">
          <label className="items-center gap-1 md:flex">
            De
            <input type="date" className="input w-auto py-1" value={range[0]} max={range[1]} onChange={(e) => custom([e.target.value, range[1]])} />
          </label>
          <label className="items-center gap-1 md:flex">
            Até
            <input type="date" className="input w-auto py-1" value={range[1]} min={range[0]} onChange={(e) => custom([range[0], e.target.value])} />
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2 md:ml-auto">
          <select className="input w-auto py-1 text-sm" value={pdfMonth} onChange={(e) => setPdfMonth(e.target.value)} aria-label="Mês do relatório">
            {months.map((m) => (
              <option key={m} value={m}>
                {monthLabel(`${m}-01`)}
              </option>
            ))}
          </select>
          <button className="btn-ghost text-sm" onClick={openPdf} disabled={opening}>
            {opening ? 'Gerando...' : `PDF de ${monthLabel(`${pdfMonth}-01`).toLowerCase()}`}
          </button>
        </div>
      </div>
      <ErrorBox message={error} />
      {!data ? !error && <Spinner /> : <Body d={data} />}
    </div>
  );
}

function Body({ d }: { d: TrafficReport }) {
  const t = d.total;
  if (!d.hasCampaigns)
    return (
      <div className="card max-w-xl space-y-1 text-sm">
        <p className="font-medium">Ainda não há campanhas de anúncio para esta loja.</p>
        <p className="text-zinc-600">Quando a equipe Restora360 começar a rodar os anúncios, o resultado aparece aqui: quanto foi investido, quantos pedidos vieram e quanto eles faturaram.</p>
      </div>
    );
  return (
    <>
      <section className="kpis sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Investimento nos anúncios" value={formatBRL(t.spendCents)} hint={d.lastMetricDay ? `Números até ${br(d.lastMetricDay)}` : 'Sem números lançados no período'} />
        <Kpi label="Pedidos das campanhas" value={n(t.orders)} hint={`${n(t.newCustomers)} cliente(s) novo(s)`} />
        <Kpi label="Faturamento das campanhas" value={formatBRL(t.revenueCents)} hint={t.ticketCents ? `Ticket médio ${formatBRL(t.ticketCents)}` : undefined} tone="text-emerald-700" />
        <Kpi label="Retorno (ROAS)" value={roasText(t.roas)} hint={t.roas ? `Cada R$ 1 investido virou ${formatBRL(Math.round(t.roas * 100))} em vendas` : 'Faturamento ÷ investimento'} />
        <Kpi label="Custo por pedido" value={money(t.costPerOrderCents)} />
        <Kpi label="Respostas do bot no WhatsApp" value={n(d.whatsappReplies)} hint="Links do cardápio enviados com identificação da campanha" />
        <Kpi label="Investimento por resposta do bot" value={money(d.whatsappReplies && t.spendCents ? Math.round(t.spendCents / d.whatsappReplies) : null)} />
        <Kpi label="Alcance diário somado" value={n(t.reach)} hint={`${n(t.impressions)} exibições do anúncio`} />
        <Kpi label="Cliques no anúncio" value={n(t.clicks)} hint={`Taxa de clique ${pct(t.ctrPct)} · custo por clique ${money(t.costPerClickCents)}`} />
        <Kpi label="Cliques que viraram pedido" value={pct(t.conversionPct)} />
      </section>
      <Chart d={d} />
      <Ranking campaigns={d.campaigns} />
      <Campaigns d={d} />
      <p className="text-xs text-zinc-500">
        Os anúncios são feitos pela equipe Restora360. Contam para a campanha os pedidos atribuídos pelo link rastreado do cardápio (até 30 dias depois do clique) ou pelo cupom da
        campanha, excluindo pedidos cancelados ou aguardando pagamento. Faturamento = o que o cliente pagou. Cliente novo = primeiro pedido na loja.
      </p>
    </>
  );
}

function Chart({ d }: { d: TrafficReport }) {
  const [grain, setGrain] = useState<Grain>(d.byDay.length > 45 ? 'week' : 'day');
  const rows = grain === 'day' ? d.byDay : grain === 'week' ? d.byWeek : d.byMonth;
  const max = Math.max(1, ...rows.flatMap((r) => [r.spendCents, r.revenueCents]));
  return (
    <section className="card space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Investimento x faturamento das campanhas</h3>
        <Toggle options={GRAINS} value={grain} onChange={setGrain} />
      </div>
      <div className="flex h-44 items-end gap-1">
        {rows.map((r, i) => (
          <div
            key={r.key}
            className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
            title={`${br(r.from)} a ${br(r.to)}: investido ${formatBRL(r.spendCents)}, ${r.orders} pedido(s), faturou ${formatBRL(r.revenueCents)} (ROAS ${roasText(r.roas)})`}
          >
            <div className="flex h-full w-full items-end justify-center gap-px">
              <div className="w-1/2 max-w-6 rounded-t bg-amber-400" style={{ height: `${(r.spendCents / max) * 100}%`, minHeight: r.spendCents ? 2 : 0 }} />
              <div className="w-1/2 max-w-6 rounded-t bg-orange-500" style={{ height: `${(r.revenueCents / max) * 100}%`, minHeight: r.revenueCents ? 2 : 0 }} />
            </div>
            <ColumnLabel i={i} total={rows.length}>{r.label}</ColumnLabel>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-4 text-xs text-zinc-600">
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-amber-400" /> Investimento</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-orange-500" /> Faturamento das campanhas</span>
      </div>
      {grain !== 'day' && (
        <div className="overflow-x-auto">
          <CardTable className="w-full text-sm">
            <thead className="text-left text-xs text-zinc-500">
              <tr>
                <th className="py-1 font-normal">Período</th>
                <th className="py-1 text-right font-normal">Investido</th>
                <th className="py-1 text-right font-normal">Pedidos</th>
                <th className="py-1 text-right font-normal">Faturamento</th>
                <th className="py-1 text-right font-normal">ROAS</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className="border-t border-zinc-100">
                  <td className="py-1">{r.label}</td>
                  <td className="py-1 text-right">{formatBRL(r.spendCents)}</td>
                  <td className="py-1 text-right">{r.orders}</td>
                  <td className="py-1 text-right font-medium">{formatBRL(r.revenueCents)}</td>
                  <td className="py-1 text-right">{roasText(r.roas)}</td>
                </tr>
              ))}
            </tbody>
          </CardTable>
        </div>
      )}
    </section>
  );
}

function Ranking({ campaigns }: { campaigns: TrafficReport['campaigns'] }) {
  const ranked = campaigns.filter((c) => c.spendCents > 0).sort((a, b) =>
    b.revenueCents / b.spendCents - a.revenueCents / a.spendCents || b.revenueCents - a.revenueCents,
  );
  const best = ranked.slice(0, Math.min(3, Math.ceil(ranked.length / 2)));
  const worst = ranked.slice(best.length).reverse().slice(0, 3);
  if (!ranked.length) return null;
  return (
    <section className="grid gap-3 md:grid-cols-2">
      {[{ label: 'Maior retorno', rows: best }, { label: 'Menor retorno', rows: worst }].map(({ label, rows }) => (
        <div key={label} className="card space-y-3">
          <h3 className="font-semibold">{label} por ROAS</h3>
          {rows.length ? <ol className="space-y-2">{rows.map((c) => (
            <li key={c.id} className="flex justify-between gap-4 border-t border-zinc-100 pt-2 text-sm">
              <span>{c.name}<span className="block text-xs text-zinc-500">{formatBRL(c.spendCents)} investidos · {n(c.orders)} {c.orders === 1 ? 'pedido' : 'pedidos'} · {formatBRL(c.revenueCents)} faturados</span></span>
              <strong>{roasText(c.roas)}</strong>
            </li>
          ))}</ol> : <p className="text-sm text-zinc-500">É preciso mais de uma campanha com investimento para comparar.</p>}
        </div>
      ))}
    </section>
  );
}

function Campaigns({ d }: { d: TrafficReport }) {
  return (
    <section className="card space-y-2">
      <h3 className="font-semibold">Campanhas</h3>
      {d.campaigns.length === 0 ? (
        <p className="text-sm text-zinc-500">Nenhuma campanha com investimento, respostas do bot ou pedidos no período.</p>
      ) : (
        <div className="overflow-x-auto">
          <CardTable className="w-full min-w-[40rem] text-sm">
            <thead className="text-left text-xs text-zinc-500">
              <tr>
                <th className="py-1 font-normal">Campanha</th>
                <th className="py-1 text-right font-normal">Investido</th>
                <th className="py-1 text-right font-normal">Cliques</th>
                <th className="py-1 text-right font-normal">Respostas do bot</th>
                <th className="py-1 text-right font-normal">Pedidos</th>
                <th className="py-1 text-right font-normal">Faturamento</th>
                <th className="py-1 text-right font-normal">Custo/pedido</th>
                <th className="py-1 text-right font-normal">ROAS</th>
              </tr>
            </thead>
            <tbody>
              {d.campaigns.map((c) => (
                <tr key={c.id} className="border-t border-zinc-100">
                  <td className="py-1.5">
                    <span className="font-medium">{c.name}</span>
                    <span className="block text-xs text-zinc-500">
                      {c.platformLabel}
                      {c.couponCode ? ` · cupom ${c.couponCode}` : ''}
                    </span>
                  </td>
                  <td className="py-1.5 text-right">{formatBRL(c.spendCents)}</td>
                  <td className="py-1.5 text-right">{n(c.clicks)}</td>
                  <td className="py-1.5 text-right">{n(c.whatsappReplies)}</td>
                  <td className="py-1.5 text-right">{c.orders}</td>
                  <td className="py-1.5 text-right font-medium">{formatBRL(c.revenueCents)}</td>
                  <td className="py-1.5 text-right">{money(c.costPerOrderCents)}</td>
                  <td className={`py-1.5 text-right font-semibold ${c.roas !== null && c.roas < 1 ? 'text-red-600' : 'text-emerald-700'}`}>{roasText(c.roas)}</td>
                </tr>
              ))}
            </tbody>
          </CardTable>
        </div>
      )}
    </section>
  );
}
