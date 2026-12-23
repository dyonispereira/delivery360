'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { formatBRL, parseBRL, simulatePromo, type PromoDiscountType, type SalesChannel } from '@delivery360/shared';
import { CardTable } from '@/components/card-table';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { monthEnd, monthLabel, monthStart, shiftMonth } from './shared';

export interface LossResult {
  from: string;
  to: string;
  totalLossCents: number;
  quantity: number;
  channels: { channel: SalesChannel; label: string; orders: number; quantity: number; lossCents: number }[];
  rows: {
    channel: SalesChannel;
    productId: string | null;
    name: string;
    isCombo: boolean;
    quantity: number;
    soldQuantity: number;
    grossCents: number;
    discountCents: number;
    deductionsCents: number;
    costCents: number;
    lossCents: number;
  }[];
  unknownCost: number;
}

interface SimBase {
  salesTaxBps: number;
  targetMarginBps: number;
  channels: { channel: SalesChannel; label: string; active: boolean; commissionBps: number; paymentFeeBps: number }[];
  products: { id: string; name: string; isCombo: boolean; priceCents: number; channelPrices: Partial<Record<SalesChannel, number>>; costCents: number }[];
}

const APPS: { channel: SalesChannel; label: string }[] = [
  { channel: 'KEETA', label: 'Keeta' },
  { channel: 'IFOOD', label: 'iFood' },
  { channel: 'FOOD99', label: '99Food' },
];
const LABEL: Record<SalesChannel, string> = { LOJA: 'Loja própria', IFOOD: 'iFood', FOOD99: '99Food', KEETA: 'Keeta' };

/** "12,5" -> 1250 pontos-base. */
const toBps = (s: string) => {
  const n = Number(s.replace(',', '.').replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
};
const fromBps = (bps: number) => (bps / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 });
const money = (c: number) => (c / 100).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Promoções nos apps: o que já vendeu com prejuízo no mês e o simulador para a próxima promoção. */
export function Promocoes() {
  return (
    <div className="space-y-3">
      <PrejuizoDoMes />
      <Simulador />
    </div>
  );
}

function PrejuizoDoMes() {
  const [month, setMonth] = useState(monthStart());
  const [data, setData] = useState<LossResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setData(null);
    setError(null);
    api<LossResult>(`/gestao/prejuizo?from=${month}&to=${monthEnd(month)}`, { tenant: true })
      .then(setData)
      .catch((e) => setError(e.message));
  }, [month]);

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">Vendas com prejuízo</h2>
        <div className="ml-auto flex items-center gap-2">
          <button className="btn-ghost px-3 py-1" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="Mês anterior">‹</button>
          <span className="min-w-40 text-center font-medium">{monthLabel(month)}</span>
          <button className="btn-ghost px-3 py-1" onClick={() => setMonth(shiftMonth(month, 1))} aria-label="Próximo mês">›</button>
        </div>
      </div>
      <ErrorBox message={error} />
      {!data ? (
        !error && <Spinner />
      ) : data.quantity === 0 ? (
        <div className="card border-emerald-200 bg-emerald-50 py-6 text-center text-sm text-emerald-900">
          Nenhum produto vendido abaixo do custo neste mês. Boa!
        </div>
      ) : (
        <>
          <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-900">
            <p className="text-sm">Atenção: produtos vendidos abaixo do custo em {monthLabel(month).toLowerCase()}</p>
            <p className="text-2xl font-bold">{formatBRL(-data.totalLossCents)} perdidos</p>
            <p className="text-sm">
              {data.quantity} {data.quantity === 1 ? 'unidade vendida' : 'unidades vendidas'} com prejuízo. Normalmente é promoção do app com desconto
              maior que a margem: reveja a promoção ou o preço no app (use o simulador abaixo).
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            {data.channels.map((c) => (
              <div key={c.channel} className="card space-y-1">
                <p className="text-sm text-zinc-500">{c.label}</p>
                <p className="text-xl font-bold text-red-600">− {formatBRL(-c.lossCents)}</p>
                <p className="text-xs text-zinc-500">
                  {c.quantity} un. em {c.orders} {c.orders === 1 ? 'pedido' : 'pedidos'}
                </p>
              </div>
            ))}
          </div>
          <div className="overflow-x-auto rounded-xl border border-zinc-200 bg-white">
            <CardTable className="w-full min-w-[760px] text-sm">
              <thead className="bg-zinc-50 text-left text-xs text-zinc-500">
                <tr>
                  <th className="px-3 py-2">Produto</th>
                  <th className="px-3 py-2">Canal</th>
                  <th className="px-3 py-2 text-right">Com prejuízo</th>
                  <th className="px-3 py-2 text-right">Preço cheio</th>
                  <th className="px-3 py-2 text-right">Desconto</th>
                  <th className="px-3 py-2 text-right">Comissão, taxas e imposto</th>
                  <th className="px-3 py-2 text-right">Custo (ficha)</th>
                  <th className="px-3 py-2 text-right">Perda</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {data.rows.map((r) => (
                  <tr key={`${r.channel}-${r.productId ?? r.name}`}>
                    <td className="px-3 py-2 font-medium">
                      {r.name}
                      {r.isCombo && <span className="ml-2 rounded bg-zinc-100 px-1.5 text-xs text-zinc-600">combo</span>}
                    </td>
                    <td className="px-3 py-2">{LABEL[r.channel]}</td>
                    <td className="px-3 py-2 text-right">
                      {r.quantity} <span className="text-xs text-zinc-500">de {r.soldQuantity}</span>
                    </td>
                    <td className="px-3 py-2 text-right">{formatBRL(r.grossCents)}</td>
                    <td className="px-3 py-2 text-right">{formatBRL(r.discountCents)}</td>
                    <td className="px-3 py-2 text-right">{formatBRL(r.deductionsCents)}</td>
                    <td className="px-3 py-2 text-right">{formatBRL(r.costCents)}</td>
                    <td className="px-3 py-2 text-right font-semibold text-red-600">{formatBRL(r.lossCents)}</td>
                  </tr>
                ))}
              </tbody>
            </CardTable>
          </div>
        </>
      )}
      {data && data.unknownCost > 0 && (
        <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {data.unknownCost} {data.unknownCost === 1 ? 'unidade vendida' : 'unidades vendidas'} sem ficha técnica ficaram de fora (sem custo não dá para saber se
          houve prejuízo). <Link href="/app/cardapio" className="underline">Cadastrar a ficha no cardápio</Link>
        </p>
      )}
      <p className="text-xs text-zinc-500">
        Conta por item: preço cheio − desconto (a parte que o app banca volta no repasse) − comissão, taxa e imposto − custo da ficha técnica gravado na venda.
        Entram todos os pedidos do mês, menos os cancelados.
      </p>
    </section>
  );
}

function Simulador() {
  const [base, setBase] = useState<SimBase | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [productId, setProductId] = useState('');
  const [channel, setChannel] = useState<SalesChannel>('KEETA');
  const [price, setPrice] = useState('');
  const [cost, setCost] = useState('');
  const [commission, setCommission] = useState('');
  const [fee, setFee] = useState('');
  const [tax, setTax] = useState('');
  const [type, setType] = useState<PromoDiscountType>('PERCENT');
  const [discount, setDiscount] = useState('30');
  const [appShare, setAppShare] = useState('0');
  const [orders, setOrders] = useState('100');

  useEffect(() => {
    api<SimBase>('/gestao/simulador-promocao', { tenant: true })
      .then((b) => {
        setBase(b);
        setTax(fromBps(b.salesTaxBps));
        const first = b.channels.find((c) => c.active)?.channel ?? 'KEETA';
        setChannel(first);
        if (b.products[0]) setProductId(b.products[0].id);
      })
      .catch((e) => setError(e.message));
  }, []);

  // Ao trocar produto ou canal, preenche preço, custo e taxas cadastrados (o dono pode mudar à vontade).
  useEffect(() => {
    if (!base) return;
    const p = base.products.find((x) => x.id === productId);
    const c = base.channels.find((x) => x.channel === channel);
    if (p) {
      setPrice(money(p.channelPrices[channel] ?? p.priceCents));
      setCost(money(p.costCents));
    }
    setCommission(fromBps(c?.commissionBps ?? 0));
    setFee(fromBps(c?.paymentFeeBps ?? 0));
  }, [base, productId, channel]);

  const sim = useMemo(() => {
    const priceCents = parseBRL(price);
    const costCents = parseBRL(cost);
    if (priceCents === null || costCents === null || priceCents === 0) return null;
    return simulatePromo({
      priceCents,
      costCents,
      commissionBps: toBps(commission),
      paymentFeeBps: toBps(fee),
      salesTaxBps: toBps(tax),
      discountType: type,
      discountValue: type === 'PERCENT' ? toBps(discount) : (parseBRL(discount) ?? 0),
      appShareBps: toBps(appShare),
      targetMarginBps: base?.targetMarginBps,
    });
  }, [price, cost, commission, fee, tax, type, discount, appShare, base]);

  if (!base) return error ? <ErrorBox message={error} /> : <Spinner />;
  const product = base.products.find((p) => p.id === productId);
  const n = Math.max(0, Math.round(Number(orders) || 0));
  const tone = !sim ? '' : sim.status === 'prejuizo' ? 'border-red-200 bg-red-50 text-red-900' : sim.status === 'apertado' ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-emerald-200 bg-emerald-50 text-emerald-900';

  return (
    <section className="space-y-3">
      <div>
        <h2 className="text-lg font-semibold">Simulador de promoção</h2>
        <p className="text-sm text-zinc-500">Antes de aceitar uma promoção do app, veja se cada pedido vai dar lucro ou prejuízo.</p>
      </div>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="card space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="label">Produto ou combo</span>
              <select className="input" value={productId} onChange={(e) => setProductId(e.target.value)}>
                {base.products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.isCombo ? `Combo · ${p.name}` : p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="label">App</span>
              <select className="input" value={channel} onChange={(e) => setChannel(e.target.value as SalesChannel)}>
                {APPS.map((a) => (
                  <option key={a.channel} value={a.channel}>{a.label}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="label">Preço no app (R$)</span>
              <input className="input" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
            </label>
            <label className="block">
              <span className="label">Custo pela ficha técnica (R$)</span>
              <input className="input" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} />
              {product && product.costCents === 0 && <span className="text-xs text-amber-700">Sem ficha técnica: informe o custo.</span>}
            </label>
            <label className="block">
              <span className="label">Comissão do app (%)</span>
              <input className="input" inputMode="decimal" value={commission} onChange={(e) => setCommission(e.target.value)} />
            </label>
            <label className="block">
              <span className="label">Taxa de pagamento no app (%)</span>
              <input className="input" inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} />
            </label>
            <label className="block">
              <span className="label">Imposto sobre a venda (%)</span>
              <input className="input" inputMode="decimal" value={tax} onChange={(e) => setTax(e.target.value)} />
            </label>
            <label className="block">
              <span className="label">Pedidos esperados na promoção</span>
              <input className="input" inputMode="numeric" value={orders} onChange={(e) => setOrders(e.target.value)} />
            </label>
          </div>
          <div className="rounded-lg bg-zinc-50 p-3">
            <p className="mb-2 text-sm font-medium">A promoção</p>
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="block">
                <span className="label">Tipo de desconto</span>
                <select className="input" value={type} onChange={(e) => setType(e.target.value as PromoDiscountType)}>
                  <option value="PERCENT">Porcentagem (%)</option>
                  <option value="FIXED">Valor (R$)</option>
                </select>
              </label>
              <label className="block">
                <span className="label">{type === 'PERCENT' ? 'Desconto (%)' : 'Desconto (R$)'}</span>
                <input className="input" inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} />
              </label>
              <label className="block">
                <span className="label">Quanto o app banca (%)</span>
                <input className="input" inputMode="decimal" value={appShare} onChange={(e) => setAppShare(e.target.value)} />
              </label>
            </div>
            <p className="mt-2 text-xs text-zinc-500">"Quanto o app banca": 0% se o desconto sai todo do seu bolso; 50% se o app divide com você.</p>
          </div>
        </div>

        {sim && (
          <div className="space-y-3">
            <div className={`rounded-xl border p-4 ${tone}`}>
              <p className="text-sm">{sim.status === 'prejuizo' ? 'Com essa promoção, cada pedido dá PREJUÍZO de' : 'Com essa promoção, cada pedido deixa'}</p>
              <p className="text-3xl font-bold">{formatBRL(Math.abs(sim.profitCents))}</p>
              <p className="text-sm">
                {sim.status === 'prejuizo'
                  ? `Em ${n} pedidos: ${formatBRL(-sim.profitCents * n)} de prejuízo.`
                  : sim.status === 'apertado'
                    ? `Lucro apertado (${sim.resultPct?.toLocaleString('pt-BR')}% do que o cliente paga). Em ${n} pedidos: ${formatBRL(sim.profitCents * n)}.`
                    : `Em ${n} pedidos: ${formatBRL(sim.profitCents * n)} de lucro.`}
              </p>
              <p className="mt-1 text-xs">Sem a promoção, cada pedido deixaria {formatBRL(sim.profitWithoutPromoCents)}.</p>
            </div>
            <div className="card divide-y divide-zinc-100 text-sm">
              <Line label="Preço no app" value={formatBRL(sim.customerPaysCents + sim.discountCents)} />
              <Line label="Desconto da promoção" value={`− ${formatBRL(sim.discountCents)}`} />
              <Line label="Cliente paga" value={formatBRL(sim.customerPaysCents)} strong />
              {sim.appPaysCents > 0 && <Line label="App devolve no repasse (parte dele no desconto)" value={`+ ${formatBRL(sim.appPaysCents)}`} />}
              <Line label="Comissão do app" value={`− ${formatBRL(sim.commissionCents)}`} />
              {sim.feeCents > 0 && <Line label="Taxa de pagamento" value={`− ${formatBRL(sim.feeCents)}`} />}
              {sim.taxCents > 0 && <Line label="Imposto" value={`− ${formatBRL(sim.taxCents)}`} />}
              <Line label="Custo da ficha técnica" value={`− ${formatBRL(parseBRL(cost) ?? 0)}`} />
              <Line label={sim.profitCents < 0 ? 'Prejuízo por pedido' : 'Sobra por pedido'} value={formatBRL(sim.profitCents)} strong tone={sim.profitCents < 0 ? 'text-red-600' : 'text-emerald-700'} />
            </div>
            <div className="card space-y-2 text-sm">
              <p className="font-medium">O que fazer</p>
              <p>
                Preço mínimo no app com essa promoção: <b>{sim.minPriceCents === null ? 'não existe (a promoção é grande demais)' : formatBRL(sim.minPriceCents)}</b>
              </p>
              {sim.targetPriceCents !== null && base.targetMarginBps > 0 && (
                <p>
                  Para manter sua meta de {fromBps(base.targetMarginBps)}%: preço de <b>{formatBRL(sim.targetPriceCents)}</b>
                </p>
              )}
              <p>
                Maior desconto que você aguenta nesse preço sem prejuízo: <b>{fromBps(sim.maxDiscountBps)}%</b>
                {sim.maxDiscountBps === 0 && ' (o produto já não dá lucro nesse app, nem sem promoção)'}
              </p>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

function Line({ label, value, strong, tone = '' }: { label: string; value: string; strong?: boolean; tone?: string }) {
  return (
    <div className={`flex items-center justify-between py-1.5 ${strong ? 'font-semibold' : ''}`}>
      <span>{label}</span>
      <span className={tone}>{value}</span>
    </div>
  );
}
