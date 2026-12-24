'use client';

import { Icon } from '@/components/icons';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  CANCEL_CAUSE_LABELS,
  COURIER_FEEDBACK_LABELS,
  dayPart,
  DEFAULT_LAPSED_DAYS,
  formatBRL,
  hourLabel,
  LAPSED_DAY_OPTIONS,
  SCORE_BAND_LABELS,
  SCORE_WEIGHT_LABELS,
  type CourierFeedbackTag,
  type CustomerInsightsSummary,
  type CustomerScoreWeights,
  type CustomerWalletDetail,
  type CustomerWalletRow,
  type ScoreBand,
} from '@delivery360/shared';
import { Popup } from '@/components/popup';
import { CardTable } from '@/components/card-table';
import { ColumnLabel } from '../gestao/indicadores';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { storeTz } from '@/lib/timezone';
import { useCurrentTenant } from '../tenant-context';
import { OrderDetailModal } from '../pedidos/order-detail';

const BAND_TONE: Record<ScoreBand, 'green' | 'zinc' | 'amber' | 'red'> = { OTIMO: 'green', BOM: 'zinc', ATENCAO: 'amber', RISCO: 'red' };
const BAND_BG: Record<ScoreBand, string> = { OTIMO: 'bg-emerald-500', BOM: 'bg-orange-400', ATENCAO: 'bg-amber-400', RISCO: 'bg-red-500' };
const STATUS: Record<string, string> = {
  AWAITING_PAYMENT: 'Aguardando pagamento',
  PAID: 'Novo',
  IN_PREPARATION: 'Em preparo',
  READY: 'Pronto',
  OUT_FOR_DELIVERY: 'Saiu para entrega',
  COMPLETED: 'Concluído',
  CANCELLED: 'Cancelado',
};
const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('pt-BR', { timeZone: storeTz() }) : '—');
const daysAgo = (iso: string) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));
const phoneBR = (p: string) => (p.length === 11 ? `(${p.slice(0, 2)}) ${p.slice(2, 7)}-${p.slice(7)}` : p.length === 10 ? `(${p.slice(0, 2)}) ${p.slice(2, 6)}-${p.slice(6)}` : p);

/**
 * Carteira de clientes: quem compra, quanto e com que frequência, cancelamentos (do cliente e da loja,
 * separados), o que o motoboy contou e o fiado. O score de 0 a 100 mostra de onde veio cada ponto.
 */
export default function ClientesPage() {
  const tenant = useCurrentTenant();
  const [rows, setRows] = useState<CustomerWalletRow[] | null>(null);
  const [shown, setShown] = useState(50);
  const [search, setSearch] = useState('');
  const [band, setBand] = useState<ScoreBand | ''>('');
  const [selected, setSelected] = useState<string | null>(null);
  const [showWeights, setShowWeights] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [days, setDays] = useState<number>(DEFAULT_LAPSED_DAYS);
  /** Filtros vindos do resumão: só os sumidos e/ou quem pede um item. */
  const [onlyLapsed, setOnlyLapsed] = useState(false);
  const [product, setProduct] = useState<{ id: string; name: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('busca', search.trim());
      if (band) qs.set('faixa', band);
      if (onlyLapsed) qs.set('sumidos', String(days));
      if (product) qs.set('produto', product.id);
      setRows(await api<CustomerWalletRow[]>(`/cardapio/carteira?${qs}`, { tenant: true }));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [search, band, onlyLapsed, days, product]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  if (tenant.role === 'STAFF' || tenant.role === 'WAITER') {
    return (
      <div className="card max-w-lg space-y-2">
        <ErrorBox message="A carteira de clientes é só do dono e do gerente." />
        <Link href="/app" className="text-sm text-zinc-900 underline underline-offset-4">Voltar ao início</Link>
      </div>
    );
  }

  const counts = (rows ?? []).reduce<Record<ScoreBand, number>>((acc, r) => ({ ...acc, [r.band]: acc[r.band] + 1 }), { OTIMO: 0, BOM: 0, ATENCAO: 0, RISCO: 0 });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Carteira de clientes</h1>
          <p className="text-sm text-zinc-500">Quem compra, quanto gasta e o score de 0 a 100 (cancelamentos, motoboy e fiado).</p>
        </div>
        <button type="button" className="btn-ghost text-sm" onClick={() => setShowWeights(true)}>
          Pesos do score
        </button>
      </div>
      {showWeights && (
        <Popup title="Pesos do score" onClose={() => setShowWeights(false)}>
          <WeightsForm onSaved={() => void load()} />
        </Popup>
      )}

      <Summary
        days={days}
        setDays={setDays}
        onLapsed={() => setOnlyLapsed(true)}
        onProduct={(p) => setProduct(p)}
      />

      {(onlyLapsed || product) && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-zinc-500">Mostrando:</span>
          {onlyLapsed && (
            <button type="button" className="rounded-full bg-amber-100 px-3 py-1 font-medium text-amber-900" onClick={() => setOnlyLapsed(false)}>
              Sem pedir há mais de {days} dias <Icon name="x" className="h-3.5 w-3.5" />
            </button>
          )}
          {product && (
            <button type="button" className="rounded-full bg-orange-100 px-3 py-1 font-medium text-orange-900" onClick={() => setProduct(null)}>
              Quem pede {product.name} <Icon name="x" className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <input className="input md:max-w-xs" placeholder="Buscar por nome ou telefone" value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="flex flex-wrap gap-1 rounded-xl bg-zinc-100 p-1 text-sm max-md:w-full" role="radiogroup" aria-label="Faixa do score">
          {(['', 'OTIMO', 'BOM', 'ATENCAO', 'RISCO'] as const).map((b) => (
            <button
              key={b || 'todos'}
              type="button"
              role="radio"
              aria-checked={band === b}
              onClick={() => setBand(b)}
              className={`min-h-9 rounded-lg px-3 py-1 font-medium ${band === b ? 'bg-white shadow-sm' : 'text-zinc-600'}`}
            >
              {b ? `${SCORE_BAND_LABELS[b]}${!band ? ` (${counts[b]})` : ''}` : 'Todos'}
            </button>
          ))}
        </div>
      </div>
      <ErrorBox message={error} />

      {!rows ? (
        <Spinner />
      ) : (
        <div>
          <div className="card overflow-x-auto p-0">
            {rows.length === 0 ? (
              <p className="p-6 text-center text-sm text-zinc-500">Nenhum cliente encontrado.</p>
            ) : (
              <CardTable cols={2} className="w-full text-sm">
                <thead className="bg-zinc-50 text-left text-xs text-zinc-500">
                  <tr>
                    <th className="px-3 py-2">Cliente</th>
                    <th className="px-3 py-2">Score</th>
                    <th className="px-3 py-2 text-right">Pedidos</th>
                    <th className="px-3 py-2 text-right">Gastou</th>
                    <th className="px-3 py-2">Último</th>
                    <th className="px-3 py-2">Alertas</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {rows.slice(0, shown).map((r) => (
                    <tr key={r.id} className={`cursor-pointer hover:bg-zinc-50 ${selected === r.id ? 'bg-zinc-100' : ''}`} onClick={() => setSelected(r.id)}>
                      <td className="min-w-40 px-3 py-2">
                        <b>{r.name}</b>
                        <span className="block whitespace-nowrap text-xs text-zinc-500">{phoneBR(r.phone)}</span>
                        {r.favoriteItem && <span className="block text-xs text-zinc-600">Mais pede: {r.favoriteItem}</span>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <ScoreBadge score={r.score} band={r.band} />
                      </td>
                      <td className="px-3 py-2 text-right">{r.completedOrders}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right">
                        {formatBRL(r.spentCents)}
                        {r.completedOrders > 0 && <span className="block text-xs text-zinc-500">média {formatBRL(r.avgTicketCents)}</span>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        {date(r.lastOrderAt)}
                        {r.lastOrderAt && <span className="block text-xs text-zinc-500">há {daysAgo(r.lastOrderAt)} dia(s)</span>}
                      </td>
                      <td className="space-x-1 px-3 py-2">
                        {r.customerCancels > 0 && <Badge tone="red">{r.customerCancels} cancel.</Badge>}
                        {r.complaints > 0 && <Badge tone="amber">{r.complaints} reclam.</Badge>}
                        {r.fiadoOverdueCents > 0 ? <Badge tone="red">fiado vencido</Badge> : r.fiadoOpenCents > 0 ? <Badge>fiado {formatBRL(r.fiadoOpenCents)}</Badge> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </CardTable>
            )}
            {rows.length > shown && (
              <button type="button" className="min-h-12 w-full border-t border-zinc-200 text-sm font-semibold hover:bg-zinc-50" onClick={() => setShown((n) => n + 50)}>
                Mostrar mais ({shown} de {rows.length})
              </button>
            )}
          </div>
          {selected && <CustomerDetail key={selected} id={selected} name={rows.find((r) => r.id === selected)?.name ?? 'Cliente'} onClose={() => setSelected(null)} />}
        </div>
      )}
    </div>
  );
}

function ScoreBadge({ score, band }: { score: number; band: ScoreBand }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className="relative h-2 w-14 overflow-hidden rounded-full bg-zinc-200">
        <span className={`absolute inset-y-0 left-0 ${BAND_BG[band]}`} style={{ width: `${score}%` }} />
      </span>
      <b>{score}</b>
      <Badge tone={BAND_TONE[band]}>{SCORE_BAND_LABELS[band]}</Badge>
    </span>
  );
}

function CustomerDetail({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  const [d, setD] = useState<CustomerWalletDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [allOrders, setAllOrders] = useState(false);
  const [orderId, setOrderId] = useState<string | null>(null);
  useEffect(() => {
    api<CustomerWalletDetail>(`/cardapio/carteira/${id}`, { tenant: true })
      .then(setD)
      .catch((e) => setError((e as Error).message));
  }, [id]);
  if (!d) return <Popup size="xl" title={name} onClose={onClose}>{error ? <ErrorBox message={error} /> : <Spinner />}</Popup>;
  return (
    <Popup size="xl" title={d.name} subtitle={`${phoneBR(d.phone)} · cliente desde ${date(d.createdAt)}`} onClose={onClose}>
    <div className="grid gap-x-8 gap-y-4 lg:grid-cols-2">
    <div className="min-w-0 space-y-4">
      <p className="flex items-center gap-3">
        <span className="text-3xl font-bold">{d.score}</span>
        <span className="text-sm text-zinc-600">de 100 no score</span>
        <Badge tone={BAND_TONE[d.band]}>{SCORE_BAND_LABELS[d.band]}</Badge>
      </p>

      <div className="grid grid-cols-3 gap-2 text-center text-sm">
        <div className="rounded-xl bg-zinc-50 p-2">
          <p className="text-xs text-zinc-500">Gastou</p>
          <b>{formatBRL(d.spentCents)}</b>
        </div>
        <div className="rounded-xl bg-zinc-50 p-2">
          <p className="text-xs text-zinc-500">Ticket médio</p>
          <b>{formatBRL(d.avgTicketCents)}</b>
        </div>
        <div className="rounded-xl bg-zinc-50 p-2">
          <p className="text-xs text-zinc-500">Cancelamentos</p>
          <b>
            {d.customerCancels} cliente · {d.storeCancels} loja
          </b>
        </div>
      </div>

      <div className="rounded-xl border border-orange-200 bg-orange-50/50 p-3">
        <p className="mb-1 text-sm font-semibold">O que mais pede{d.peakHour !== null ? <span className="font-normal text-zinc-600"> · costuma pedir das {hourLabel(d.peakHour)}</span> : null}</p>
        {d.topItems.length === 0 ? (
          <p className="text-sm text-zinc-500">Ainda sem pedido concluído.</p>
        ) : (
          <ul className="space-y-0.5 text-sm">
            {d.topItems.map((t) => (
              <li key={t.key}>
                {t.name}
                <span className="block text-xs text-zinc-600">
                  {t.quantity} un · {t.orders} pedido(s) · último em {date(t.lastAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {d.rebuy && <p className="mt-2 text-sm text-orange-900">{d.rebuy.text}</p>}
        {d.rebuy &&
          (d.rebuyMessage ? (
            <a
              className="btn-primary mt-2 inline-block text-sm"
              target="_blank"
              rel="noreferrer"
              href={`https://wa.me/55${d.phone}?text=${encodeURIComponent(d.rebuyMessage)}`}
            >
              Oferecer {d.rebuy.item} no WhatsApp
            </a>
          ) : (
            <p className="mt-1 text-xs text-zinc-500">Este cliente não autorizou receber ofertas no WhatsApp, então a oferta não aparece aqui.</p>
          ))}
      </div>

      <div>
        <p className="mb-1 text-sm font-semibold">De onde vem o score</p>
        <ul className="space-y-1 text-sm">
          {d.factors.map((f, i) => (
            <li key={i} className="flex justify-between gap-2">
              <span>{f.label}</span>
              <b className={f.points > 0 ? 'text-emerald-700' : f.points < 0 ? 'text-red-700' : 'text-zinc-400'}>{f.points > 0 ? `+${f.points}` : f.points}</b>
            </li>
          ))}
        </ul>
      </div>

      {d.fiadoOpenCents > 0 && (
        <p className={`rounded-lg px-3 py-2 text-sm ${d.fiadoOverdueCents > 0 ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-900'}`}>
          Fiado em aberto: {formatBRL(d.fiadoOpenCents)}
          {d.fiadoOverdueCents > 0 ? ` (${formatBRL(d.fiadoOverdueCents)} vencido)` : ''}. Receba em Balcão &gt; Fiado.
        </p>
      )}

      {d.feedbacks.length > 0 && (
        <div>
          <p className="mb-1 text-sm font-semibold">O que o motoboy contou</p>
          <ul className="divide-y divide-zinc-100 text-sm">
            {d.feedbacks.map((f, i) => (
              <li key={i} className="py-1.5">
                Pedido #{f.orderNumber} · {date(f.createdAt)} · {f.courierName}
                <span className="block text-xs text-zinc-600">
                  {f.tags.map((t) => COURIER_FEEDBACK_LABELS[t as CourierFeedbackTag] ?? t).join(', ')}
                  {f.note ? ` · "${f.note}"` : ''}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

    </div>
      <div className="min-w-0">
        <p className="mb-1 text-sm font-semibold">Histórico de pedidos ({d.ordersTotal})</p>
        {d.orders.length === 0 ? (
          <p className="text-sm text-zinc-500">Nenhum pedido ainda.</p>
        ) : (
          <ul className="divide-y divide-zinc-100 text-sm">
            {(allOrders ? d.orders : d.orders.slice(0, 8)).map((o) => (
              <li key={o.id}>
                <button type="button" className="flex w-full items-start justify-between gap-2 py-1.5 text-left hover:bg-zinc-50" onClick={() => setOrderId(o.id)}>
                  <span className="min-w-0">
                    #{o.number} · {date(o.createdAt)} · {o.origin}
                    {o.items.length > 0 && <span className="block truncate text-xs text-zinc-600">{o.items.map((i) => `${i.quantity}x ${i.name}`).join(', ')}</span>}
                    {o.status === 'CANCELLED' && (
                      <span className="block text-xs text-red-700">
                        Cancelado{o.cancelCause ? ` · ${CANCEL_CAUSE_LABELS[o.cancelCause]}` : ''}
                        {o.cancelNote ? ` · ${o.cancelNote}` : ''}
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 text-right">
                    {formatBRL(o.totalCents)}
                    <span className="block text-xs text-zinc-500">{STATUS[o.status] ?? o.status}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {!allOrders && d.orders.length > 8 && (
          <button type="button" className="btn-ghost mt-1 w-full text-sm" onClick={() => setAllOrders(true)}>
            Ver todos ({d.orders.length})
          </button>
        )}
        {allOrders && d.ordersTotal > d.orders.length && <p className="mt-1 text-xs text-zinc-500">Mostrando os {d.orders.length} mais recentes.</p>}
      </div>
    </div>
      {orderId && <OrderDetailModal orderId={orderId} canEdit={false} onClose={() => setOrderId(null)} />}
    </Popup>
  );
}

/** Resumão no topo: sumidos há mais de X dias, itens mais pedidos e horário de pico. */
function Summary({ days, setDays, onLapsed, onProduct }: { days: number; setDays: (n: number) => void; onLapsed: () => void; onProduct: (p: { id: string; name: string }) => void }) {
  const [s, setS] = useState<CustomerInsightsSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<CustomerInsightsSummary>(`/cardapio/carteira/resumo?dias=${days}`, { tenant: true })
      .then((r) => {
        setS(r);
        setError(null);
      })
      .catch((e) => setError((e as Error).message));
  }, [days]);
  if (!s) return error ? <ErrorBox message={error} /> : <Spinner />;
  const max = Math.max(1, ...s.hours);
  // Mostra só das 6h às 5h do dia seguinte, sem as pontas vazias.
  const order = [...Array.from({ length: 18 }, (_, i) => i + 6), ...Array.from({ length: 6 }, (_, i) => i)];
  const used = order.filter((h) => s.hours[h] > 0);
  const from = used.length ? order.indexOf(used[0]) : 0;
  const to = used.length ? order.indexOf(used[used.length - 1]) : order.length - 1;
  const shown = order.slice(from, to + 1);
  return (
    <div className="card space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Resumão</h2>
        <label className="flex items-center gap-2 text-sm text-zinc-600">
          Sem pedir há mais de
          <select className="input w-auto py-1" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {LAPSED_DAY_OPTIONS.map((n) => (
              <option key={n} value={n}>
                {n} dias
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
        <div className="rounded-xl bg-zinc-50 p-3">
          <p className="text-xs text-zinc-500">Clientes que já compraram</p>
          <p className="text-2xl font-bold">{s.customers}</p>
        </div>
        <div className="rounded-xl bg-emerald-50 p-3">
          <p className="text-xs text-emerald-800">Pediram nos últimos {s.lapsedDays} dias</p>
          <p className="text-2xl font-bold text-emerald-800">{s.active}</p>
        </div>
        <button type="button" className="rounded-xl bg-amber-50 p-3 hover:ring-2 hover:ring-amber-300" onClick={onLapsed} title="Ver a lista">
          <p className="text-xs text-amber-900">Sem pedir há mais de {s.lapsedDays} dias</p>
          <p className="text-2xl font-bold text-amber-900">{s.lapsed}</p>
          <p className="text-xs text-amber-800 underline">ver quem são</p>
        </button>
        <div className="rounded-xl bg-zinc-50 p-3">
          <p className="text-xs text-zinc-500">Desses, aceitam ofertas</p>
          <p className="text-2xl font-bold">{s.lapsedWithConsent}</p>
          <p className="text-xs text-zinc-500">autorizaram no WhatsApp</p>
        </div>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <div>
          <p className="mb-1 text-sm font-semibold">Itens mais pedidos <span className="font-normal text-zinc-500">· últimos {s.windowDays} dias</span></p>
          {s.topItems.length === 0 ? (
            <p className="text-sm text-zinc-500">Sem pedidos concluídos no período.</p>
          ) : (
            <ol className="space-y-1 text-sm">
              {s.topItems.map((t, i) => (
                <li key={t.key} className="flex items-center justify-between gap-2">
                  <span className="min-w-0 truncate">
                    {i + 1}. {t.productId ? (
                      <button type="button" className="text-left text-zinc-900 underline underline-offset-4" onClick={() => onProduct({ id: t.productId!, name: t.name })} title="Ver quem pede">
                        {t.name}
                      </button>
                    ) : (
                      t.name
                    )}
                  </span>
                  <span className="shrink-0 text-xs text-zinc-600">
                    <b className="text-sm text-zinc-900">{t.quantity}</b> un · {t.customers} cliente(s)
                  </span>
                </li>
              ))}
            </ol>
          )}
          {s.topItems.length > 0 && <p className="mt-1 text-xs text-zinc-500">Toque no item para ver quem pede: dá para mandar a promoção certa para cada um.</p>}
        </div>
        <div>
          <p className="mb-1 text-sm font-semibold">
            Horário que mais sai pedido
            {s.peakHour !== null && (
              <span className="font-normal text-zinc-600">
                {' '}
                · {hourLabel(s.peakHour)} ({dayPart(s.peakHour)})
              </span>
            )}
          </p>
          {s.orders === 0 ? (
            <p className="text-sm text-zinc-500">Sem pedidos concluídos no período.</p>
          ) : (
            <div className="flex h-32 items-end gap-0.5" role="img" aria-label="Pedidos por hora">
              {shown.map((h, i) => (
                <div key={h} className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1" title={`${hourLabel(h)}: ${s.hours[h]} pedido(s)`}>
                  <span className="text-[0.625rem] text-zinc-500 sm:text-xs">{s.hours[h] || ''}</span>
                  <div className={`w-full rounded-t ${h === s.peakHour ? 'bg-orange-500' : 'bg-orange-200'}`} style={{ height: `${(s.hours[h] / max) * 80}px` }} />
                  <ColumnLabel i={i} total={shown.length}>{`${h}h`}</ColumnLabel>
                </div>
              ))}
            </div>
          )}
          <p className="mt-1 text-xs text-zinc-500">{s.orders} pedidos concluídos nos últimos {s.windowDays} dias, no horário da loja.</p>
        </div>
      </div>
    </div>
  );
}

function WeightsForm({ onSaved }: { onSaved: () => void }) {
  const [w, setW] = useState<CustomerScoreWeights | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<CustomerScoreWeights>('/cardapio/carteira/pesos', { tenant: true })
      .then(setW)
      .catch((e) => setError((e as Error).message));
  }, []);
  if (!w) return error ? <ErrorBox message={error} /> : <Spinner />;
  async function save() {
    setSaving(true);
    setError(null);
    setMsg(null);
    try {
      setW(await api<CustomerScoreWeights>('/cardapio/carteira/pesos', { method: 'PUT', tenant: true, body: w }));
      setMsg('Pesos salvos. O score de todos os clientes foi recalculado.');
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-zinc-600">Quanto cada coisa soma ou tira do score (0 a 100). Cancelamento por motivo da loja nunca tira ponto do cliente.</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {(Object.keys(SCORE_WEIGHT_LABELS) as (keyof CustomerScoreWeights)[]).map((k) => (
          <label key={k} className="block">
            <span className="label">{SCORE_WEIGHT_LABELS[k]}</span>
            <input className="input" type="number" min={0} max={100} value={w[k]} onChange={(e) => setW({ ...w, [k]: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} />
          </label>
        ))}
      </div>
      <div className="popup-foot">
        <ErrorBox message={error} />
        {msg && <p className="text-sm text-emerald-700">{msg}</p>}
        <button type="button" className="btn-primary" disabled={saving} onClick={() => void save()}>
          {saving ? 'Salvando...' : 'Salvar pesos'}
        </button>
      </div>
    </div>
  );
}
