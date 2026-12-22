'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ChannelTag } from './channel-tag';
import { DELIVERY_FAIL_LABELS, formatBRL, ORDER_STATUS_LABELS, PAYMENT_METHOD_LABELS, type OrderStatus } from '@delivery360/shared';
import { ErrorBox, Spinner, Toggle } from '@/components/ui';
import { Icon } from '@/components/icons';
import { PageHeader } from '@/components/shell';
import { useCurrentTenant } from '../tenant-context';
import {
  autoPrint,
  minutesSince,
  scheduleText,
  setKitchenPrinter,
  playAlert,
  primaryAction,
  printOrder,
  readPref,
  soundUnlocked,
  unlockSound,
  useBoard,
  writePref,
  type BoardOrder,
} from './board';
import { OrderDetailModal, Stars } from './order-detail';
import { api } from '@/lib/api';
import { SoundSettings } from './sound-settings';
import { storeTz } from '@/lib/timezone';

const COLUMNS: { title: string; statuses: OrderStatus[]; empty: string }[] = [
  { title: 'Novos', statuses: ['PAID'], empty: 'Nenhum pedido esperando. O próximo toca o alerta e aparece aqui.' },
  { title: 'Em preparo', statuses: ['IN_PREPARATION'], empty: 'Nada no fogo agora.' },
  { title: 'Prontos', statuses: ['READY'], empty: 'Nada esperando saída.' },
  { title: 'Na rua', statuses: ['OUT_FOR_DELIVERY'], empty: 'Nenhuma entrega na rua.' },
];

export default function PainelPedidosPage() {
  const tenant = useCurrentTenant();
  const [sound, setSound] = useState(false);
  const [auto, setAuto] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [flash, setFlash] = useState<Set<string>>(new Set());
  const [showDone, setShowDone] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);

  useEffect(() => {
    setSound(readPref('sound', true));
    setAuto(readPref('autoprint', false));
    api<{ kitchenWidthMm?: number; kitchenPrinterModel?: string | null }>('/cardapio/store', { tenant: true })
      .then((st) => setKitchenPrinter(st.kitchenWidthMm, st.kitchenPrinterModel))
      .catch(() => undefined);
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const { orders, error, move } = useBoard(5000, (fresh) => {
    if (sound) playAlert();
    // Agendado imprime na hora de começar, não quando chega.
    if (auto) fresh.filter((o) => !o.held).forEach((o) => void autoPrint(o, tenant.name));
    setFlash((cur) => new Set([...cur, ...fresh.map((o) => o.id)]));
    if (typeof document !== 'undefined') document.title = `(${fresh.length}) Novo pedido!`;
  });

  // Título da aba volta ao normal quando a pessoa olha a tela.
  useEffect(() => {
    const reset = () => (document.title = 'Restora360');
    window.addEventListener('focus', reset);
    return () => window.removeEventListener('focus', reset);
  }, []);

  if (!tenant.activeModules.includes('cardapio')) {
    return <ErrorBox message={`O módulo Cardápio e pedidos não está contratado para ${tenant.name}.`} />;
  }
  if (!orders) return error ? <ErrorBox message={error} /> : <Spinner />;

  const withCouriers = tenant.activeModules.includes('entregas');
  const canCancel = tenant.role === null || tenant.role === 'OWNER' || tenant.role === 'MANAGER';
  const done = orders.filter((o) => o.status === 'COMPLETED' || o.status === 'CANCELLED').reverse();
  const scheduled = orders.filter((o) => o.held).sort((a, b) => (a.scheduledFor ?? '').localeCompare(b.scheduledFor ?? ''));
  const columns = [
    ...(scheduled.length ? [{ title: 'Agendados', list: scheduled, empty: '' }] : []),
    ...COLUMNS.map((c) => ({ title: c.title, empty: c.empty, list: orders.filter((o) => c.statuses.includes(o.status) && !o.held) })),
  ];
  const needsUnlock = sound && !soundUnlocked();

  return (
    <div className="space-y-6">
      <PageHeader title="Pedidos">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
          <label className="flex items-center gap-2">
            <Toggle checked={auto} onChange={(v) => { setAuto(v); writePref('autoprint', v); }} />
            Imprimir sozinho
          </label>
          <label className="flex items-center gap-2">
            <Toggle
              checked={sound}
              onChange={(v) => {
                setSound(v);
                writePref('sound', v);
                if (v) void unlockSound().then(() => playAlert());
              }}
            />
            Tocar alerta
          </label>
          {sound && <SoundSettings />}
          <Link href="/app/cozinha" className="btn-ghost">Tela da cozinha</Link>
        </div>
      </PageHeader>

      {needsUnlock && (
        <button className="flex w-full items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 text-left text-sm text-amber-900" onClick={() => void unlockSound().then(() => playAlert())}>
          <Icon name="bell" className="h-5 w-5 shrink-0" />
          <span><b>O som está desligado neste navegador.</b> Toque aqui para ouvir os pedidos novos.</span>
        </button>
      )}
      <ErrorBox message={error} />

      <div className="-mx-4 overflow-x-auto px-4 md:mx-0 md:px-0">
        <div className={`grid gap-x-4 gap-y-8 ${columns.length === 5 ? 'xl:min-w-[78rem] xl:grid-cols-5' : 'xl:grid-cols-4'} sm:grid-cols-2`}>
          {columns.map((col) => (
            <section key={col.title}>
              {/* O trilho: as comandas ficam penduradas nele. */}
              <h2 className="flex items-baseline justify-between border-b-4 border-zinc-900 pb-2">
                <span className="text-base font-semibold">{col.title}</span>
                <span className={`num text-2xl leading-none ${col.title === 'Novos' && col.list.length ? 'text-[var(--brand)]' : ''}`}>{col.list.length}</span>
              </h2>
              <div className="space-y-3 pt-0.5">
                {col.list.length === 0 && <p className="py-6 text-sm text-zinc-500">{col.empty}</p>}
                {col.list.map((o) => (
                  <OrderCard
                    key={o.id}
                    order={o}
                    now={now}
                    highlight={flash.has(o.id)}
                    canCancel={canCancel}
                    withCouriers={withCouriers}
                    onSeen={() => setFlash((cur) => { const n = new Set(cur); n.delete(o.id); return n; })}
                    onMove={(to, note, cause) => void move(o.id, to, note, cause)}
                    onPrint={() => printOrder(o, tenant.name)}
                    onDetails={() => setDetailId(o.id)}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>

      <section>
        <button className="text-sm text-zinc-600 underline" onClick={() => setShowDone((v) => !v)}>
          {showDone ? 'Esconder' : 'Ver'} finalizados e cancelados das últimas 12 horas ({done.length})
        </button>
        {showDone && (
          <ul className="mt-2 divide-y divide-zinc-200 rounded-xl border border-zinc-200 bg-white text-sm">
            {done.map((o) => (
              <li
                key={o.id}
                className="flex cursor-pointer flex-wrap items-center gap-3 px-4 py-2 hover:bg-zinc-50"
                onClick={() => setDetailId(o.id)}
                title="Ver detalhes da entrega"
              >
                <span className="num text-lg">{o.number}</span>
                <ChannelTag channel={o.channel} code={o.externalCode} phone={!!o.viaPhone} />
                <span className="flex-1">{o.customerName}</span>
                {o.ratingStore && <Stars value={o.ratingStore} size="text-sm" />}
                <span>{formatBRL(o.totalCents)}</span>
                <span className={o.status === 'CANCELLED' ? 'text-red-600' : 'text-emerald-700'}>
                  {(o.type === 'PICKUP' || o.type === 'COUNTER') && o.status === 'COMPLETED' ? 'Retirado' : o.type === 'DINE_IN' && o.status === 'COMPLETED' ? 'Servido' : ORDER_STATUS_LABELS[o.status]}
                </span>
                <span className="underline underline-offset-4">Detalhes</span>
                <button
                  className="text-zinc-500 underline"
                  onClick={(e) => {
                    e.stopPropagation();
                    printOrder(o, tenant.name);
                  }}
                >
                  Imprimir
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {detailId && <OrderDetailModal orderId={detailId} canEdit={canCancel} onClose={() => setDetailId(null)} />}
    </div>
  );
}

function OrderCard({
  order: o,
  now,
  highlight,
  canCancel,
  withCouriers,
  onSeen,
  onMove,
  onPrint,
  onDetails,
}: {
  order: BoardOrder;
  now: number;
  highlight: boolean;
  canCancel: boolean;
  withCouriers: boolean;
  onSeen: () => void;
  onMove: (to: OrderStatus, note?: string, cause?: 'CUSTOMER' | 'STORE') => void;
  onPrint: () => void;
  onDetails: () => void;
}) {
  const action = primaryAction(o, withCouriers);
  const awaitingCourier = withCouriers && o.type === 'DELIVERY' && o.status === 'READY';
  const mins = minutesSince(o, now);
  const late = mins >= 30;
  /** Cancelando: pede o motivo e quem causou (conta no score da carteira de clientes). */
  const [canceling, setCanceling] = useState(false);
  const [cancelNote, setCancelNote] = useState('');

  const where =
    o.type === 'DELIVERY'
      ? `Entrega em ${o.deliveryZoneName}`
      : o.type === 'DINE_IN'
        ? `Salão${o.waiterName ? `, ${o.waiterName}` : ''}`
        : o.type === 'COUNTER'
          ? o.totemId
            ? `Totem, ${o.consumption === 'EAT_IN' ? 'comer aqui' : 'para levar'}`
            : 'Balcão'
          : 'Retirada na loja';

  return (
    <article
      onMouseEnter={highlight ? onSeen : undefined}
      onClick={highlight ? onSeen : undefined}
      className={`comanda px-3.5 pt-3 ${highlight ? 'motion-safe:animate-pulse shadow-[inset_0_0_0_3px_var(--brand)]' : ''}`}
    >
      <header className="mb-2">
        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-2">
            <span className="num text-3xl leading-none">{o.number}</span>
            <ChannelTag channel={o.channel} code={o.externalCode} phone={!!o.viaPhone} />
          </span>
          {!o.held && (
            <span className={`shrink-0 text-sm tabular-nums ${late ? 'rounded bg-red-600 px-1.5 font-semibold text-white' : 'text-zinc-600'}`}>{mins} min</span>
          )}
        </div>
        <p className="mt-1.5 text-sm font-semibold">
          {o.customerName}
          {o.ticket && <span className="ml-2 rounded bg-zinc-900 px-1.5 text-white">Senha {o.ticket}</span>}
        </p>
        <p className="text-sm text-zinc-600">{where}</p>
      </header>

      {o.scheduledFor && (
        <div className={`mt-2 rounded-lg px-2 py-1.5 text-xs ${o.held ? 'bg-sky-50 text-sky-900' : 'bg-sky-700 font-semibold text-white'}`}>
          Agendado: {o.type === 'PICKUP' ? 'retirada' : 'entrega'} {scheduleText(o.scheduledFor)}
          {o.held && o.releaseAt && <> · vai para a cozinha às {new Date(o.releaseAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: storeTz() })}</>}
        </div>
      )}

      {o.deliveryIssue && o.status === 'READY' && (
        <div className="mt-2 rounded-lg bg-red-50 px-2 py-1.5 text-xs text-red-800">
          <b>Não entregue: {DELIVERY_FAIL_LABELS[o.deliveryIssue]}.</b> O motoboy volta com o pedido. Reenvie em Entregas ou cancele.
        </div>
      )}

      <ul className="my-2 space-y-1 border-t border-dashed border-zinc-300 pt-2 text-sm">
        {o.items.map((i) => (
          <li key={i.id}>
            <b className="tabular-nums">{i.quantity}</b> {i.name}
            {i.options.length > 0 && <span className="text-zinc-500">, {i.options.map((x) => x.name).join(', ')}</span>}
            {i.notes && <div className="text-xs font-medium text-amber-700">Obs.: {i.notes}</div>}
          </li>
        ))}
      </ul>
      {o.notes && <p className="mb-2 text-xs font-medium text-amber-700">Obs. do pedido: {o.notes}</p>}

      <div className="flex items-baseline justify-between gap-2 border-t border-dashed border-zinc-300 pt-2 text-xs text-zinc-600">
        <span>
          {o.type === 'DINE_IN' ? 'Conta da mesa' : o.type === 'COUNTER' ? 'Pago no balcão' : PAYMENT_METHOD_LABELS[o.paymentMethod]}
          {o.changeForCents ? ` com troco para ${formatBRL(o.changeForCents)}` : ''}
        </span>
        <b className="text-sm tabular-nums text-zinc-900">{formatBRL(o.totalCents)}</b>
      </div>

      <div className="mt-2.5 space-y-1">
        {action && (
          <button className={`w-full ${o.held ? 'btn-ghost' : o.status === 'PAID' ? 'btn-primary' : 'btn-dark'}`} onClick={() => onMove(action.to)}>
            {o.held ? 'Começar agora' : action.label}
          </button>
        )}
        {awaitingCourier && (
          <Link href="/app/motoboy" className="btn-dark w-full">{o.deliveryIssue ? 'Reenviar com motoboy' : 'Atribuir motoboy'}</Link>
        )}
        {o.status === 'IN_PREPARATION' && o.type === 'DELIVERY' && !withCouriers && (
          <button className="btn-ghost w-full" onClick={() => onMove('READY')} title="Pronto, aguardando o motoboy">
            Pronto
          </button>
        )}
        <div className="-mx-2 flex justify-between text-sm">
          <button className="min-h-10 rounded-md px-2 text-zinc-700 hover:bg-zinc-100" onClick={onDetails}>Detalhes</button>
          <button className="min-h-10 rounded-md px-2 text-zinc-700 hover:bg-zinc-100" onClick={onPrint} title={o.printedAt ? 'Já impresso; imprimir de novo' : 'Imprimir comanda'}>
            {o.printedAt ? 'Reimprimir' : 'Imprimir'}
          </button>
          {canCancel && (
            <button className="min-h-10 rounded-md px-2 text-red-700 hover:bg-red-50" onClick={() => setCanceling((v) => !v)} aria-expanded={canceling}>
              Cancelar
            </button>
          )}
        </div>
      </div>
      {canceling && (
        <div className="mb-2 mt-1 space-y-2 rounded-lg bg-red-50 p-2.5 text-sm">
          <p className="font-semibold text-red-800">Cancelar o pedido #{o.number}?</p>
          {o.paymentMethod === 'PIX' && <p className="text-xs text-red-700">O PIX já foi pago: a devolução ao cliente ainda é feita por fora.</p>}
          <input className="input py-1.5" placeholder="Motivo (ex.: cliente desistiu, acabou o produto)" maxLength={200} value={cancelNote} onChange={(e) => setCancelNote(e.target.value)} />
          <p className="text-xs text-zinc-600">De quem foi o motivo? Só o do cliente pesa no score da carteira de clientes.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-ghost flex-1 py-1.5 text-red-700" onClick={() => onMove('CANCELLED', cancelNote.trim() || undefined, 'CUSTOMER')}>
              Do cliente
            </button>
            <button type="button" className="btn-ghost flex-1 py-1.5 text-red-700" onClick={() => onMove('CANCELLED', cancelNote.trim() || undefined, 'STORE')}>
              Da loja
            </button>
            <button type="button" className="px-2 text-xs text-zinc-500 underline" onClick={() => setCanceling(false)}>
              Voltar
            </button>
          </div>
        </div>
      )}
    </article>
  );
}
