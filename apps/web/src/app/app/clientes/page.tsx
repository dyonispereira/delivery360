'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  CANCEL_CAUSE_LABELS,
  COURIER_FEEDBACK_LABELS,
  formatBRL,
  SCORE_BAND_LABELS,
  SCORE_WEIGHT_LABELS,
  type CourierFeedbackTag,
  type CustomerScoreWeights,
  type CustomerWalletDetail,
  type CustomerWalletRow,
  type ScoreBand,
} from '@delivery360/shared';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { storeTz } from '@/lib/timezone';
import { useCurrentTenant } from '../tenant-context';

const BAND_TONE: Record<ScoreBand, 'green' | 'zinc' | 'amber' | 'red'> = { OTIMO: 'green', BOM: 'zinc', ATENCAO: 'amber', RISCO: 'red' };
const BAND_BG: Record<ScoreBand, string> = { OTIMO: 'bg-emerald-500', BOM: 'bg-sky-500', ATENCAO: 'bg-amber-500', RISCO: 'bg-red-500' };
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
const phoneBR = (p: string) => (p.length === 11 ? `(${p.slice(0, 2)}) ${p.slice(2, 7)}-${p.slice(7)}` : p.length === 10 ? `(${p.slice(0, 2)}) ${p.slice(2, 6)}-${p.slice(6)}` : p);

/**
 * Carteira de clientes: quem compra, quanto e com que frequência, cancelamentos (do cliente e da loja,
 * separados), o que o motoboy contou e o fiado. O score de 0 a 100 mostra de onde veio cada ponto.
 */
export default function ClientesPage() {
  const tenant = useCurrentTenant();
  const [rows, setRows] = useState<CustomerWalletRow[] | null>(null);
  const [search, setSearch] = useState('');
  const [band, setBand] = useState<ScoreBand | ''>('');
  const [selected, setSelected] = useState<string | null>(null);
  const [showWeights, setShowWeights] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('busca', search.trim());
      if (band) qs.set('faixa', band);
      setRows(await api<CustomerWalletRow[]>(`/cardapio/carteira?${qs}`, { tenant: true }));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [search, band]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 250);
    return () => clearTimeout(t);
  }, [load]);

  if (tenant.role === 'STAFF' || tenant.role === 'WAITER') {
    return (
      <div className="card max-w-lg space-y-2">
        <ErrorBox message="A carteira de clientes é só do dono e do gerente." />
        <Link href="/app" className="text-sm text-[var(--brand)] underline">Voltar ao início</Link>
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
        <button type="button" className="btn-ghost text-sm" onClick={() => setShowWeights((v) => !v)}>
          {showWeights ? 'Fechar pesos' : 'Pesos do score'}
        </button>
      </div>
      {showWeights && <WeightsForm onSaved={() => void load()} />}

      <div className="flex flex-wrap gap-2">
        <input className="input max-w-xs" placeholder="Buscar por nome ou telefone" value={search} onChange={(e) => setSearch(e.target.value)} />
        <div className="flex flex-wrap gap-1 rounded-xl bg-zinc-100 p-1 text-sm" role="radiogroup" aria-label="Faixa do score">
          {(['', 'OTIMO', 'BOM', 'ATENCAO', 'RISCO'] as const).map((b) => (
            <button
              key={b || 'todos'}
              type="button"
              role="radio"
              aria-checked={band === b}
              onClick={() => setBand(b)}
              className={`rounded-lg px-3 py-1 font-medium ${band === b ? 'bg-white shadow-sm' : 'text-zinc-600'}`}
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
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
          <div className="card overflow-x-auto p-0">
            {rows.length === 0 ? (
              <p className="p-6 text-center text-sm text-zinc-500">Nenhum cliente encontrado.</p>
            ) : (
              <table className="w-full text-sm">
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
                  {rows.map((r) => (
                    <tr key={r.id} className={`cursor-pointer hover:bg-zinc-50 ${selected === r.id ? 'bg-orange-50' : ''}`} onClick={() => setSelected(r.id)}>
                      <td className="min-w-40 px-3 py-2">
                        <b>{r.name}</b>
                        <span className="block whitespace-nowrap text-xs text-zinc-500">{phoneBR(r.phone)}</span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">
                        <ScoreBadge score={r.score} band={r.band} />
                      </td>
                      <td className="px-3 py-2 text-right">{r.completedOrders}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right">
                        {formatBRL(r.spentCents)}
                        {r.completedOrders > 0 && <span className="block text-xs text-zinc-500">média {formatBRL(r.avgTicketCents)}</span>}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2">{date(r.lastOrderAt)}</td>
                      <td className="space-x-1 px-3 py-2">
                        {r.customerCancels > 0 && <Badge tone="red">{r.customerCancels} cancel.</Badge>}
                        {r.complaints > 0 && <Badge tone="amber">{r.complaints} reclam.</Badge>}
                        {r.fiadoOverdueCents > 0 ? <Badge tone="red">fiado vencido</Badge> : r.fiadoOpenCents > 0 ? <Badge>fiado {formatBRL(r.fiadoOpenCents)}</Badge> : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          {selected ? <CustomerDetail key={selected} id={selected} /> : <div className="card flex items-center justify-center text-sm text-zinc-500">Toque num cliente para ver o score e o histórico.</div>}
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

function CustomerDetail({ id }: { id: string }) {
  const [d, setD] = useState<CustomerWalletDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<CustomerWalletDetail>(`/cardapio/carteira/${id}`, { tenant: true })
      .then(setD)
      .catch((e) => setError((e as Error).message));
  }, [id]);
  if (!d) return error ? <ErrorBox message={error} /> : <Spinner />;
  return (
    <div className="card space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">{d.name}</h2>
          <p className="text-sm text-zinc-500">
            {phoneBR(d.phone)} · cliente desde {date(d.createdAt)}
          </p>
        </div>
        <div className="text-right">
          <p className="text-3xl font-bold">{d.score}</p>
          <Badge tone={BAND_TONE[d.band]}>{SCORE_BAND_LABELS[d.band]}</Badge>
        </div>
      </div>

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
          {d.fiadoOverdueCents > 0 ? ` (${formatBRL(d.fiadoOverdueCents)} vencido)` : ''}. Receba em PDV &gt; Fiado.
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

      <div>
        <p className="mb-1 text-sm font-semibold">Últimos pedidos</p>
        <ul className="divide-y divide-zinc-100 text-sm">
          {d.orders.map((o) => (
            <li key={o.id} className="flex items-center justify-between gap-2 py-1.5">
              <span>
                #{o.number} · {date(o.createdAt)} · {o.origin}
                {o.status === 'CANCELLED' && (
                  <span className="block text-xs text-red-700">
                    Cancelado{o.cancelCause ? ` · ${CANCEL_CAUSE_LABELS[o.cancelCause]}` : ''}
                    {o.cancelNote ? ` · ${o.cancelNote}` : ''}
                  </span>
                )}
              </span>
              <span className="text-right">
                {formatBRL(o.totalCents)}
                <span className="block text-xs text-zinc-500">{STATUS[o.status] ?? o.status}</span>
              </span>
            </li>
          ))}
        </ul>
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
    <div className="card space-y-3">
      <p className="text-sm text-zinc-600">Quanto cada coisa soma ou tira do score (0 a 100). Cancelamento por motivo da loja nunca tira ponto do cliente.</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {(Object.keys(SCORE_WEIGHT_LABELS) as (keyof CustomerScoreWeights)[]).map((k) => (
          <label key={k} className="block">
            <span className="label">{SCORE_WEIGHT_LABELS[k]}</span>
            <input className="input" type="number" min={0} max={100} value={w[k]} onChange={(e) => setW({ ...w, [k]: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })} />
          </label>
        ))}
      </div>
      <ErrorBox message={error} />
      {msg && <p className="text-sm text-emerald-700">{msg}</p>}
      <button type="button" className="btn-primary" disabled={saving} onClick={() => void save()}>
        {saving ? 'Salvando...' : 'Salvar pesos'}
      </button>
    </div>
  );
}
