'use client';

import { useCallback, useEffect, useState } from 'react';
import { formatBRL, PAYMENT_METHOD_LABELS, type CourierSettlementDone, type CourierSettlementRow, type CourierSettlementView, type PaymentMethod, type SettlementPayout } from '@delivery360/shared';
import { Badge, ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { storeTz } from '@/lib/timezone';

const when = (iso: string) => new Date(iso).toLocaleString('pt-BR', { timeZone: storeTz(), day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const isEmpty = (r: CourierSettlementRow) => r.cashCents === 0 && r.feesCents === 0 && r.tipsCents === 0;

/** Acerto do motoboy: o dinheiro que ele tem para devolver, menos o que ganhou, com baixa de uma vez. */
export function CourierSettlements({ hasPdv }: { hasPdv: boolean }) {
  const [view, setView] = useState<CourierSettlementView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  /** Motoboy com a baixa sendo gravada (trava todos os botões). */
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(() => api<CourierSettlementView>('/entregas/acertos', { tenant: true }).then(setView).catch((e) => setError((e as Error).message)), []);
  useEffect(() => {
    void load();
  }, [load]);

  async function settle(r: CourierSettlementRow, cashOpen: boolean, payout?: SettlementPayout) {
    const first = r.courier.name.split(' ')[0];
    const question =
      r.netCents > 0
        ? `Confirmar que ${first} entregou ${formatBRL(r.netCents)} em dinheiro para a loja?`
        : r.netCents < 0
          ? `Confirmar que a loja pagou ${formatBRL(-r.netCents)} para ${first} ${payout === 'PIX' ? 'por Pix' : 'em dinheiro'}?`
          : `Confirmar o acerto com ${first}? Ninguém precisa entregar dinheiro.`;
    if (!window.confirm(question)) return;
    setError(null);
    setMsg(null);
    setSaving(r.courier.id);
    try {
      const done = await api<CourierSettlementDone>(`/entregas/acertos/${r.courier.id}`, {
        method: 'POST',
        tenant: true,
        body: { cashCents: r.cashCents, netCents: r.netCents, deliveriesCount: r.deliveries.length, cashOpen, payout },
      });
      setMsg(`Acerto com ${done.courierName} gravado.${done.inCashSession && (done.cashCents > 0 || done.payout === 'DINHEIRO') ? ' O caixa aberto já está atualizado.' : ''}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      await load();
      setSaving(null);
    }
  }

  if (!view) return error ? <ErrorBox message={error} /> : <Spinner />;
  const open = view.couriers.filter((r) => !isEmpty(r));
  const clear = view.couriers.filter(isEmpty);

  return (
    <div className="space-y-4">
      <p className="max-w-3xl text-sm text-zinc-600">
        O dinheiro que o motoboy recebeu dos clientes, menos o que ele ganhou em entregas e gorjetas. Ao dar baixa, as entregas saem de Contas a
        pagar{hasPdv ? ' e o dinheiro entra no caixa aberto' : ''}. O troco que ele levou da loja não entra na conta: confira à parte.
      </p>
      {hasPdv && !view.cashOpen && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          O caixa está fechado. Dá para fazer o acerto, mas o dinheiro não entra na conferência do caixa. Pedido por telefone pago em dinheiro só acerta com o caixa aberto.
        </div>
      )}
      <ErrorBox message={error} />
      {msg && <p className="text-sm font-medium text-emerald-700" role="status">{msg}</p>}

      {open.length === 0 && <div className="card text-sm text-zinc-500">Nada a acertar com os motoboys agora.</div>}
      <div className="grid items-start gap-3 md:grid-cols-2">
        {open.map((r) => (
          <SettlementCard key={r.courier.id} row={r} busy={saving !== null} saving={saving === r.courier.id} onSettle={(payout) => void settle(r, view.cashOpen, payout)} />
        ))}
      </div>
      {open.length > 0 && clear.length > 0 && <p className="text-sm text-zinc-500">Sem nada a acertar: {clear.map((r) => r.courier.name).join(', ')}.</p>}

      {view.recent.length > 0 && (
        <section className="card space-y-2">
          <h2 className="font-semibold">Últimos acertos</h2>
          <ul className="divide-y divide-zinc-100 text-sm">
            {view.recent.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
                <div>
                  <b>{s.courierName}</b> · {when(s.createdAt)}
                  {s.userName ? ` · ${s.userName}` : ''}
                  <div className="text-xs text-zinc-500">
                    {s.deliveriesCount} entrega(s) · dinheiro {formatBRL(s.cashCents)} · entregas {formatBRL(s.feesCents)}
                    {s.tipsCents > 0 ? ` · gorjetas ${formatBRL(s.tipsCents)}` : ''}
                    {s.inCashSession || !hasPdv ? '' : ' · fora do caixa'}
                  </div>
                </div>
                <span className="font-medium">
                  {s.netCents > 0 ? `Devolveu ${formatBRL(s.netCents)}` : s.netCents < 0 ? `Recebeu ${formatBRL(-s.netCents)} ${s.payout === 'PIX' ? 'por Pix' : 'em dinheiro'}` : 'Sem diferença'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function SettlementCard({ row: r, busy, saving, onSettle }: { row: CourierSettlementRow; busy: boolean; saving: boolean; onSettle: (payout?: SettlementPayout) => void }) {
  const [details, setDetails] = useState(false);
  const line = (label: string, value: string, className = '') => (
    <div className={`flex justify-between gap-3 ${className}`}>
      <span>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
  return (
    <article className="card space-y-3">
      <header className="flex items-center justify-between gap-2">
        <b>{r.courier.name}</b>
        {!r.courier.active && <Badge>Inativo</Badge>}
      </header>
      <div className="space-y-1 text-sm">
        {line('Recebeu em dinheiro', formatBRL(r.cashCents))}
        {line(`Ganhou em ${r.deliveries.length} entrega(s)`, `− ${formatBRL(r.feesCents)}`)}
        {r.tipsCents > 0 && line(`Gorjetas (${r.tipsCount})`, `− ${formatBRL(r.tipsCents)}`)}
        {line(r.netCents >= 0 ? 'Precisa devolver' : 'A loja paga', formatBRL(Math.abs(r.netCents)), 'border-t border-zinc-200 pt-2 text-base font-semibold')}
        {r.cardCents > 0 && <p className="text-xs text-zinc-500">Na maquininha: {formatBRL(r.cardCents)}. Não é dinheiro na mão dele, então não entra no acerto.</p>}
        {r.netCents < 0 && r.courier.pixKey && <p className="text-xs text-zinc-500">Pix do motoboy: {r.courier.pixKey}</p>}
      </div>
      {r.deliveries.length > 0 && (
        <button type="button" className="text-xs font-medium text-[var(--brand)] underline" aria-expanded={details} onClick={() => setDetails(!details)}>
          {details ? 'Esconder pedidos' : 'Ver pedidos'}
        </button>
      )}
      {details && (
        <ul className="divide-y divide-zinc-100 text-xs text-zinc-600">
          <li className="pb-1.5 text-zinc-500">Conta as entregas feitas desde {when(r.since)}. As de antes seguem em Contas a pagar.</li>
          {r.deliveries.map((d) => (
            <li key={d.orderId} className="flex justify-between gap-3 py-1.5">
              <span>
                #{d.number} · {d.customerName.split(' ')[0]} · {when(d.deliveredAt)}
                <br />
                {PAYMENT_METHOD_LABELS[d.paymentMethod as PaymentMethod]}
                {d.viaPhone ? ' · telefone' : ''}
              </span>
              <span className="text-right tabular-nums">
                {d.cashCents > 0 ? formatBRL(d.cashCents) : 'sem dinheiro'}
                <br />
                {d.feeCents > 0 ? `− ${formatBRL(d.feeCents)}` : 'entrega já paga ou sem valor'}
              </span>
            </li>
          ))}
        </ul>
      )}
      {r.netCents < 0 ? (
        <div className="grid grid-cols-2 gap-2">
          <button className="btn-primary" disabled={busy} onClick={() => onSettle('PIX')}>{saving ? 'Gravando...' : 'Paguei por Pix'}</button>
          <button className="btn-ghost" disabled={busy} onClick={() => onSettle('DINHEIRO')}>Paguei em dinheiro</button>
        </div>
      ) : (
        <button className="btn-primary w-full" disabled={busy} onClick={() => onSettle()}>
          {saving ? 'Gravando...' : r.netCents > 0 ? `Recebi ${formatBRL(r.netCents)}: dar baixa` : 'Dar baixa'}
        </button>
      )}
    </article>
  );
}
