'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { STATION_LABELS, ticketLate, usesPrinter, type OrderStatus, type ProductionMode, type ProductionStation, type StationOutput, waitLabel } from '@delivery360/shared';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { Icon } from '@/components/icons';
import { useCurrentTenant } from '../tenant-context';
import { SoundSettings } from '../pedidos/sound-settings';
import { minutesSince, playAlert, primaryAction, readPref, soundUnlocked, unlockSound, useBoard, writePref, type BoardOrder, type OrderStationPart } from '../pedidos/board';
import { ChannelTag } from '../pedidos/channel-tag';
import { printCancelNotice, printStationTicket, stationLines, type StationPrinter } from './station-ticket';

const KITCHEN: OrderStatus[] = ['PAID', 'IN_PREPARATION', 'READY'];

interface Production {
  productionMode: ProductionMode;
  kitchenOutput: StationOutput;
  barOutput: StationOutput;
  kitchenPrinterModel: string | null;
  kitchenWidthMm: number;
  barPrinterModel: string | null;
  barWidthMm: number;
}

type View = ProductionStation | 'ALL';

/** Partes do pedido por estação. Pedido sem divisão (antigo ou ainda não liberado) = tudo na cozinha. */
function partsOf(o: BoardOrder): OrderStationPart[] {
  return o.stations?.length
    ? o.stations
    : [{ station: 'KITCHEN', startedAt: null, readyAt: null, printedAt: o.printedAt, printCount: 0, printError: null, cancelNoticeAt: null }];
}

function readView(): View {
  try {
    const v = localStorage.getItem('d360.kds.view');
    return v === 'KITCHEN' || v === 'BAR' || v === 'ALL' ? v : 'ALL';
  } catch {
    return 'ALL';
  }
}

/** Tela da cozinha (KDS): letra grande, poucos botões, pensada para tablet ou TV na parede. */
export default function CozinhaPage() {
  const tenant = useCurrentTenant();
  const [now, setNow] = useState(() => Date.now());
  const [, force] = useState(0);
  const [prod, setProd] = useState<Production | null>(null);
  const [view, setView] = useState<View>('ALL');
  const [printHere, setPrintHere] = useState<Record<ProductionStation, boolean>>({ KITCHEN: false, BAR: false });
  const [actionError, setActionError] = useState<string | null>(null);
  const inflight = useRef(new Set<string>());

  useEffect(() => {
    setView(readView());
    setPrintHere({ KITCHEN: readPref('kds.print.KITCHEN', false), BAR: readPref('kds.print.BAR', false) });
    const loadProd = () => api<Production>('/cardapio/producao', { tenant: true }).then(setProd).catch(() => undefined);
    void loadProd();
    const t = setInterval(() => setNow(Date.now()), 15_000);
    const p = setInterval(loadProd, 60_000);
    return () => {
      clearInterval(t);
      clearInterval(p);
    };
  }, []);

  const split = prod?.productionMode === 'SPLIT';
  const output = (st: ProductionStation) => (st === 'KITCHEN' ? prod?.kitchenOutput : prod?.barOutput);
  const printer = useCallback(
    (st: ProductionStation): StationPrinter =>
      st === 'KITCHEN' ? { widthMm: prod?.kitchenWidthMm ?? 80, model: prod?.kitchenPrinterModel ?? null } : { widthMm: prod?.barWidthMm ?? 80, model: prod?.barPrinterModel ?? null },
    [prod],
  );
  // Estações para as quais esta tela imprime (só no modo separado e se a estação usa impressora).
  const printing = split ? (['KITCHEN', 'BAR'] as ProductionStation[]).filter((st) => printHere[st] && usesPrinter(output(st))) : [];

  const { orders, error, move, reload } = useBoard(
    5000,
    () => {
      if (readPref('sound', true)) playAlert();
    },
    printing.length ? `?impressora=${printing.join(',')}` : '',
  );

  /** Imprime a comanda da estação. Automática: só se esta tela for a primeira; reimpressão: sempre (marcada). */
  const print = useCallback(
    async (o: BoardOrder, st: ProductionStation, reprint: boolean) => {
      const key = `${o.id}:${st}`;
      if (inflight.current.has(key)) return;
      inflight.current.add(key);
      try {
        const r = await api<{ print: boolean; printCount: number }>(`/cardapio/orders/${o.id}/estacoes/${st}/imprimir`, { method: 'POST', tenant: true, body: { reprint } });
        if (r.print) await printStationTicket(o, st, tenant.name, printer(st), r.printCount);
      } catch (e) {
        setActionError((e as Error).message);
      } finally {
        inflight.current.delete(key);
      }
    },
    [printer, tenant.name],
  );

  // Impressão automática das estações desta tela, e aviso de cancelamento para quem já tinha a comanda.
  useEffect(() => {
    if (!orders || !printing.length) return;
    for (const o of orders) {
      if (o.held) continue;
      for (const part of o.stations ?? []) {
        if (!printing.includes(part.station)) continue;
        if (KITCHEN.includes(o.status) && !part.printedAt) void print(o, part.station, false);
        if (o.status === 'CANCELLED' && part.printedAt && !part.cancelNoticeAt) {
          const key = `${o.id}:${part.station}:cancel`;
          if (inflight.current.has(key)) continue;
          inflight.current.add(key);
          void api<{ print: boolean }>(`/cardapio/orders/${o.id}/estacoes/${part.station}/aviso-cancelado`, { method: 'POST', tenant: true })
            .then((r) => (r.print ? printCancelNotice(o, part.station, tenant.name, printer(part.station)) : undefined))
            .catch(() => undefined)
            .finally(() => inflight.current.delete(key));
        }
      }
    }
  }, [orders, printing.join(','), print, printer, tenant.name]); // eslint-disable-line react-hooks/exhaustive-deps

  async function stationAction(o: BoardOrder, st: ProductionStation, action: 'iniciar' | 'pronto' | 'desfazer-pronto' | 'falha-impressao') {
    setActionError(null);
    try {
      await api(`/cardapio/orders/${o.id}/estacoes/${st}/${action}`, { method: 'POST', tenant: true, body: {} });
    } catch (e) {
      setActionError((e as Error).message);
    }
    await reload();
  }

  if (!tenant.activeModules.includes('cardapio')) {
    return <ErrorBox message={`O módulo Cardápio e pedidos não está contratado para ${tenant.name}.`} />;
  }
  if (!orders) return error ? <ErrorBox message={error} /> : <Spinner />;

  // Agendados só entram na cozinha perto da hora (o painel mostra antes, em "Agendados").
  const live = orders.filter((o) => KITCHEN.includes(o.status) && !o.held);
  const station: ProductionStation | null = split && view !== 'ALL' ? view : null;
  const list = station ? live.filter((o) => partsOf(o).some((p) => p.station === station && !p.readyAt) && o.status !== 'READY') : live;
  const doneHere = station ? live.filter((o) => partsOf(o).some((p) => p.station === station && p.readyAt) && o.status !== 'READY') : [];
  // Comanda que devia ter saído numa impressora e não saiu (tela da impressora desligada ou falha avisada).
  const late = split
    ? live.flatMap((o) =>
        (o.stations ?? [])
          .filter((p) => usesPrinter(output(p.station)) && (p.printError || ticketLate(o.releaseAt ?? o.statusHistory.find((h) => h.status === 'PAID')?.createdAt ?? o.createdAt, p.printedAt, now)))
          .map((p) => ({ o, p })),
      )
    : [];

  const chooseView = (v: View) => {
    setView(v);
    try {
      localStorage.setItem('d360.kds.view', v);
    } catch {
      /* sem storage */
    }
  };

  return (
    <div className="on-dark -mx-3 -my-3 min-h-screen bg-[#17110e] p-4 text-white md:-mx-5 md:-my-4 md:p-4">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="text-3xl font-bold">{station ? STATION_LABELS[station] : split ? 'Todas as estações' : 'Cozinha'}</h1>
        <span className="text-lg text-zinc-300"><b className="num text-2xl text-white">{list.length}</b> na fila</span>
        {split && (
          <div className="flex gap-1 rounded-lg bg-zinc-800 p-1" role="tablist" aria-label="Estação">
            {(['KITCHEN', 'BAR', 'ALL'] as View[]).map((v) => (
              <button
                key={v}
                role="tab"
                aria-selected={view === v}
                className={`rounded-md px-3 py-1.5 text-sm font-semibold ${view === v ? 'bg-white text-zinc-900' : 'text-zinc-300'}`}
                onClick={() => chooseView(v)}
              >
                {v === 'ALL' ? 'Todas' : STATION_LABELS[v]}
              </button>
            ))}
          </div>
        )}
        <div className="ml-auto flex flex-wrap gap-2">
          {split &&
            (['KITCHEN', 'BAR'] as ProductionStation[])
              .filter((st) => usesPrinter(output(st)))
              .map((st) => (
                <label key={st} className="flex items-center gap-2 inline-flex min-h-11 items-center gap-2 rounded-lg border border-white/25 px-4 py-2 text-sm font-medium hover:bg-white/10">
                  <input
                    type="checkbox"
                    checked={printHere[st]}
                    onChange={(e) => {
                      writePref(`kds.print.${st}`, e.target.checked);
                      setPrintHere({ ...printHere, [st]: e.target.checked });
                    }}
                  />
                  Imprimir aqui: {STATION_LABELS[st]}
                </label>
              ))}
          <SoundSettings dark onUnlocked={() => force((n) => n + 1)} />
          {!soundUnlocked() && (
            <button className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-amber-400 px-4 text-sm font-semibold text-zinc-950" onClick={() => void unlockSound().then(() => { playAlert(); force((n) => n + 1); })}>
              <Icon name="bell" /> Ativar som
            </button>
          )}
          <button className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-white/25 px-4 py-2 text-sm font-medium hover:bg-white/10" onClick={() => void document.documentElement.requestFullscreen?.()}>
            Tela cheia
          </button>
          {tenant.role !== 'KITCHEN' && <Link href="/app/pedidos" className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-white/25 px-4 py-2 text-sm font-medium hover:bg-white/10">Painel</Link>}
        </div>
      </div>
      {(error || actionError) && <div className="mb-3 rounded-lg bg-red-900/60 px-3 py-2 text-sm">{actionError ?? error}</div>}

      {late.length > 0 && (
        <div className="mb-3 space-y-2 rounded-lg bg-red-700 px-3 py-2 text-sm" role="alert">
          {late.map(({ o, p }) => (
            <div key={`${o.id}:${p.station}`} className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">
                Comanda {p.station === 'BAR' ? 'do bar' : 'da cozinha'} do pedido #{o.number} não saiu{p.printError ? `: ${p.printError}` : ' (a tela da impressora está ligada?)'}.
              </span>
              <button className="rounded bg-white px-2 py-1 font-semibold text-red-800" onClick={() => void print(o, p.station, true)}>
                Imprimir aqui
              </button>
            </div>
          ))}
        </div>
      )}

      {list.length === 0 ? (
        <p className="py-24 text-center text-2xl text-zinc-300">Fila zerada. O próximo pedido aparece aqui.</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
          {list.map((o) =>
            station ? (
              <StationCard key={o.id} order={o} station={station} now={now} onAction={(a) => void stationAction(o, station, a)} onReprint={() => void print(o, station, true)} printer={usesPrinter(output(station))} />
            ) : (
              <KitchenCard
                key={o.id}
                order={o}
                now={now}
                split={split}
                withCouriers={tenant.activeModules.includes('entregas')}
                onMove={(to) => void move(o.id, to)}
                onStation={(st, a) => void stationAction(o, st, a)}
                onReprint={(st) => void print(o, st, true)}
                printerOf={(st) => usesPrinter(output(st))}
              />
            ),
          )}
        </div>
      )}

      {station && doneHere.length > 0 && (
        <div className="mt-6">
          <h2 className="mb-2 text-sm font-semibold text-zinc-400">Prontos no {STATION_LABELS[station].toLowerCase()}, esperando a outra estação</h2>
          <div className="flex flex-wrap gap-2">
            {doneHere.map((o) => (
              <span key={o.id} className="flex items-center gap-2 rounded-lg bg-zinc-800 px-3 py-2 text-sm">
                ✓ #{o.number}
                <button className="rounded bg-zinc-700 px-2 py-0.5 text-xs" onClick={() => void stationAction(o, station, 'desfazer-pronto')}>
                  Desfazer
                </button>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Who({ o }: { o: BoardOrder }) {
  return (
    <div className="border-b border-dashed border-zinc-300 pb-2 text-base">
      {o.type === 'DINE_IN' ? (
        <><b>{o.tableName}</b>{o.waiterName ? <span className="text-zinc-600">, {o.waiterName}</span> : null}</>
      ) : o.ticket ? (
        <><b>Senha {o.ticket}</b><span className="text-zinc-600">, {o.consumption === 'EAT_IN' ? 'comer aqui' : 'para levar'}</span></>
      ) : (
        <>
          {o.type === 'DELIVERY' || o.type === 'PICKUP' ? (
            <b>{o.type === 'DELIVERY' ? 'Entrega, ' : 'Retirada, '}</b>
          ) : null}
          <span className="text-zinc-600">{o.type === 'COUNTER' ? 'Balcão, ' : ''}{o.customerName.split(' ')[0]}</span>
        </>
      )}
    </div>
  );
}

function Lines({ o, station }: { o: BoardOrder; station: ProductionStation }) {
  return (
    <ul className="space-y-2">
      {stationLines(o, station).map((l, idx) => (
        <li key={`${l.itemId}:${idx}`} className="text-xl font-medium leading-tight">
          <b className="num mr-1 text-2xl">{l.quantity}</b> {l.name}
          {l.fromItem && <div className="pl-6 text-sm font-normal text-zinc-500">do {l.fromItem}</div>}
          {l.options.map((x) => (
            <div key={x} className="pl-6 text-base font-normal text-zinc-600">{x}</div>
          ))}
          {l.notes && <div className="ml-6 mt-1 inline-block rounded bg-amber-100 px-2 py-0.5 text-base font-semibold text-amber-950">{l.notes}</div>}
        </li>
      ))}
    </ul>
  );
}

/** Comanda de uma estação: só os itens dela; "Pronto" fecha só esta parte. */
function StationCard(props: {
  order: BoardOrder;
  station: ProductionStation;
  now: number;
  printer: boolean;
  onAction: (a: 'iniciar' | 'pronto' | 'falha-impressao') => void;
  onReprint: () => void;
}) {
  const { order: o, station } = props;
  const part = partsOf(o).find((p) => p.station === station)!;
  const started = !!part.startedAt || o.status === 'IN_PREPARATION';
  const mins = minutesSince(o, props.now);
  const others = partsOf(o).filter((p) => p.station !== station);
  return (
    <article className="comanda flex flex-col text-zinc-900">
      <header className={`flex items-center justify-between px-4 py-2 ${started ? 'bg-amber-400 text-zinc-950' : 'bg-[var(--brand-solid)] text-white'}`}>
        <span className="num text-4xl leading-none">
          {o.number} <ChannelTag channel={o.channel} code={o.externalCode} phone={!!o.viaPhone} className="align-middle" />
        </span>
        <span className="text-right text-sm font-semibold leading-snug">
          {started ? 'Em preparo' : 'Novo'}
          <br />
          <span className={`whitespace-nowrap text-lg tabular-nums ${mins >= 30 ? 'rounded bg-zinc-950 px-1.5 text-white' : ''}`}>{waitLabel(mins)}</span>
        </span>
      </header>
      <div className="flex-1 space-y-2 px-3.5 py-2.5">
        <Who o={o} />
        <Lines o={o} station={station} />
        {o.notes && <p className="rounded bg-amber-100 px-2 py-1 font-semibold text-amber-950">{o.notes}</p>}
        {others.length > 0 && (
          <p className="text-sm text-zinc-600">
            {others.map((p) => `${STATION_LABELS[p.station]}: ${p.readyAt ? 'pronto' : 'preparando'}`).join(' · ')}
          </p>
        )}
        {props.printer && (
          <div className="flex flex-wrap gap-2 text-xs">
            <button className="rounded border border-zinc-300 px-2 py-1" onClick={props.onReprint}>Reimprimir{part.printCount > 0 ? ` (${part.printCount}ª)` : ''}</button>
            {part.printedAt && (
              <button className="rounded border border-zinc-300 px-2 py-1" onClick={() => props.onAction('falha-impressao')}>
                Não saiu
              </button>
            )}
          </div>
        )}
      </div>
      <button
        className="m-3 min-h-14 rounded-xl transition active:scale-[0.97] bg-[var(--noite)] text-lg font-semibold text-white hover:bg-[var(--noite-2)]"
        onClick={() => props.onAction(started ? 'pronto' : 'iniciar')}
      >
        {started ? `Pronto no ${STATION_LABELS[station].toLowerCase()}` : 'Iniciar preparo'}
      </button>
    </article>
  );
}

function KitchenCard(props: {
  order: BoardOrder;
  now: number;
  split: boolean;
  withCouriers: boolean;
  onMove: (to: OrderStatus) => void;
  onStation: (st: ProductionStation, a: 'pronto' | 'falha-impressao') => void;
  onReprint: (st: ProductionStation) => void;
  printerOf: (st: ProductionStation) => boolean;
}) {
  const { order: o, now, split, withCouriers, onMove } = props;
  const mins = minutesSince(o, now);
  const parts = partsOf(o);
  const multi = split && parts.length > 1;
  // Com duas estações, "Pronto" só sai quando as duas terminarem (cada uma marca a sua).
  const action = multi && o.status === 'IN_PREPARATION' ? null : primaryAction(o, withCouriers);
  const header =
    o.status === 'PAID' ? 'bg-[image:var(--grad-ember)] text-white' : o.status === 'IN_PREPARATION' ? 'bg-amber-300 text-zinc-950' : 'bg-emerald-600 text-white';
  const label = o.status === 'PAID' ? 'Novo' : o.status === 'IN_PREPARATION' ? 'Em preparo' : 'Pronto';

  return (
    <article className="comanda flex flex-col text-zinc-900">
      <header className={`flex items-center justify-between px-4 py-2 ${header}`}>
        <span className="num text-4xl leading-none">
          {o.number} <ChannelTag channel={o.channel} code={o.externalCode} phone={!!o.viaPhone} className="align-middle" />
        </span>
        <span className="text-right text-sm font-semibold leading-snug">
          {label}
          <br />
          <span className={`whitespace-nowrap text-lg tabular-nums ${mins >= 30 ? 'rounded bg-zinc-950 px-1.5 text-white' : ''}`}>{waitLabel(mins)}</span>
        </span>
      </header>
      <div className="flex-1 space-y-2 px-3.5 py-2.5">
        <Who o={o} />
        {split ? (
          parts.map((p) => (
            <div key={p.station} className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
                <span className={p.readyAt || o.status === 'READY' ? 'text-emerald-700' : 'text-amber-700'}>
                  {STATION_LABELS[p.station]} · {p.readyAt || o.status === 'READY' ? 'pronto' : 'preparando'}
                </span>
                {props.printerOf(p.station) && (
                  <button className="rounded border border-zinc-300 px-2 py-1 font-medium" onClick={() => props.onReprint(p.station)}>
                    Reimprimir
                  </button>
                )}
                {multi && !p.readyAt && o.status === 'IN_PREPARATION' && (
                  <button className="rounded bg-[var(--noite)] px-2 py-1 text-white" onClick={() => props.onStation(p.station, 'pronto')}>
                    Pronto
                  </button>
                )}
              </div>
              <Lines o={o} station={p.station} />
            </div>
          ))
        ) : (
          <ul className="space-y-2">
            {o.items.map((i) => (
              <li key={i.id} className="text-xl font-medium leading-tight">
                <b className="num mr-1 text-2xl">{i.quantity}</b> {i.name}
                {i.options.map((x) => (
                  <div key={x.name} className="pl-6 text-base font-normal text-zinc-600">{x.name}</div>
                ))}
                {i.notes && <div className="ml-6 mt-1 inline-block rounded bg-amber-100 px-2 py-0.5 text-base font-semibold text-amber-950">{i.notes}</div>}
              </li>
            ))}
          </ul>
        )}
        {o.notes && <p className="rounded bg-amber-100 px-2 py-1 font-semibold text-amber-950">{o.notes}</p>}
      </div>
      {!action && o.status === 'READY' && <p className="m-3 rounded-lg bg-emerald-50 py-3.5 text-center font-medium text-emerald-800">Aguardando motoboy</p>}
      {!action && multi && o.status === 'IN_PREPARATION' && (
        <p className="m-3 rounded-lg bg-zinc-100 py-3.5 text-center font-medium text-zinc-700">Pronto quando todas as estações terminarem</p>
      )}
      {action && (
        <button className="m-3 min-h-14 rounded-xl transition active:scale-[0.97] bg-[var(--noite)] text-lg font-semibold text-white hover:bg-[var(--noite-2)]" onClick={() => onMove(action.to)}>
          {action.label}
        </button>
      )}
    </article>
  );
}
