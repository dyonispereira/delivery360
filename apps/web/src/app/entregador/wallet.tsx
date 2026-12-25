'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  CASH_TIP_DAYS, CASH_TIP_MAX_CENTS, CASH_TIP_MIN_CENTS, formatBRL, parseBRL,
  type CourierWallet, type WalletBalance, type WalletDayView, type WalletDelivery, type WalletPeriod, type WalletPeriodView, type WalletReceipt, type WalletSettlement,
} from '@delivery360/shared';
import type { ApiError } from '@/lib/api';
import { CloseX, ErrorBox, Spinner } from '@/components/ui';
import { Icon, type IconName } from '@/components/icons';
import { storeTz } from '@/lib/timezone';
import type { CourierClient } from './courier-screen';

const OFFLINE = 'Sem conexão. Tente novamente quando a internet voltar.';
const problem = (e: unknown) => ((e as ApiError).status ? (e as Error).message : OFFLINE);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const minus = (cents: number) => `− ${formatBRL(cents)}`;
const hour = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit' });
const shortDate = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: storeTz(), day: '2-digit', month: '2-digit' });
/** "2026-12-23" → "23/12" (o dia já vem no fuso da loja). */
const dayLabel = (day: string) => day.slice(5).split('-').reverse().join('/');
const weekday = (day: string) => {
  const w = new Date(`${day}T12:00:00Z`).toLocaleDateString('pt-BR', { timeZone: 'UTC', weekday: 'short' }).replace('.', '');
  return w[0].toUpperCase() + w.slice(1);
};

/** Carteira do motoboy: saldo com a loja, ganhos, acertos e a gorjeta em dinheiro que ele anota. */
export function useWallet(client: CourierClient, trigger: string | null) {
  const [data, setData] = useState<CourierWallet | null>(null);
  const [error, setError] = useState<string | null>(null);
  const last = useRef(0);
  const load = useCallback(async () => {
    // Só a consulta mais nova vale: uma resposta atrasada não volta o saldo antigo.
    const turn = ++last.current;
    try {
      const d = await client.call<CourierWallet>('/carteira');
      if (turn !== last.current) return;
      setData(d);
      setError(null);
    } catch (e) {
      if (turn === last.current) setError(problem(e));
    }
  }, [client]);
  // Muda quando entra, sai ou termina uma entrega: não precisa consultar a cada 5 segundos.
  useEffect(() => { if (trigger !== null) void load(); }, [load, trigger]);
  useEffect(() => {
    const resume = () => { if (!document.hidden) void load(); };
    // Acerto feito pela loja ou gorjeta que caiu com o app aberto: aparece em até 30 segundos.
    const timer = setInterval(resume, 30_000);
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('online', resume);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('online', resume);
    };
  }, [load]);
  return { data, error, load };
}

export function WalletTab({ client, wallet, storeWhatsapp }: { client: CourierClient; wallet: ReturnType<typeof useWallet>; storeWhatsapp: string | null }) {
  const { data, error, load } = wallet;
  const [period, setPeriod] = useState<WalletPeriod>('semana');
  const [day, setDay] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [tipping, setTipping] = useState(false);
  const [all, setAll] = useState(false);
  // Ao abrir a carteira, busca o saldo do momento (a loja pode ter feito o acerto agora).
  useEffect(() => { void load(); }, [load]);

  if (!data) return error ? <div className="space-y-3"><ErrorBox message={error} /><Retry onClick={() => void load()} /></div> : <Spinner />;
  const settlements = all ? data.settlements : data.settlements.slice(0, 3);

  return (
    <div className="space-y-3">
      <ErrorBox message={error} />
      <Balance balance={data.balance} last={data.settlements[0] ?? null} />
      <Earnings view={data.periods[period]} period={period} today={data.today} onPeriod={setPeriod} onDay={setDay} />
      {data.tippable.length > 0 && (
        <button type="button" className="btn-ghost min-h-12 w-full rounded-2xl border border-zinc-200 text-base" onClick={() => setTipping(true)}>
          <Icon name="plus" className="h-5 w-5" /> Anotar gorjeta em dinheiro
        </button>
      )}
      <section className="card rounded-2xl p-4">
        <h2 className="text-base font-bold">Acertos com a loja</h2>
        {data.settlements.length === 0 && <p className="mt-1 text-sm text-zinc-500">Nenhum acerto feito ainda. Quando a loja fizer, o comprovante aparece aqui.</p>}
        {settlements.map((s) => (
          <button key={s.id} type="button" className="flex min-h-14 w-full items-center gap-3 py-1.5 text-left active:bg-zinc-50" onClick={() => setReceipt(s.id)}>
            <Dot name="check" green />
            <span className="min-w-0 flex-1">
              <b className="block text-sm">{weekday(localDate(s.createdAt))}, {shortDate(s.createdAt)} às {hour(s.createdAt)}</b>
              <span className="block text-xs text-zinc-500">{plural(s.deliveries, 'entrega', 'entregas')} · {outcome(s)}</span>
            </span>
            <Icon name="chevronRight" className="h-5 w-5 shrink-0 text-zinc-400" />
          </button>
        ))}
        {data.settlements.length > 3 && (
          <button type="button" className="btn-ghost mt-2 min-h-11 w-full" onClick={() => setAll((v) => !v)}>{all ? 'Mostrar menos' : 'Ver todos'}</button>
        )}
      </section>

      {day && <DayScreen client={client} day={day} today={data.today} onClose={() => setDay(null)} onChanged={() => void load()} />}
      {receipt && <ReceiptScreen client={client} id={receipt} storeWhatsapp={storeWhatsapp} onClose={() => setReceipt(null)} />}
      {tipping && <CashTipDialog client={client} options={data.tippable} onClose={() => setTipping(false)} onDone={() => { setTipping(false); void load(); }} />}
    </div>
  );
}

const localDate = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: storeTz() });
const outcome = (s: Pick<WalletSettlement, 'netCents' | 'payout'>) =>
  s.netCents > 0 ? `você entregou ${formatBRL(s.netCents)}` : s.netCents < 0 ? `você recebeu ${formatBRL(-s.netCents)} ${s.payout === 'PIX' ? 'no Pix' : 'em dinheiro'}` : 'sem diferença';

function Dot({ name, green }: { name: IconName; green?: boolean }) {
  return (
    <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${green ? 'bg-emerald-100 text-emerald-700' : 'bg-zinc-100 text-zinc-700'}`}>
      <Icon name={name} className="h-5 w-5" />
    </span>
  );
}

function Balance({ balance: b, last }: { balance: WalletBalance; last: WalletSettlement | null }) {
  const owes = b.netCents > 0;
  const even = b.netCents === 0;
  const row = (icon: IconName, title: string, hint: string, value: string, tone = '') => (
    <div className="flex items-center gap-3 px-4 py-2.5">
      <Dot name={icon} />
      <span className="min-w-0 flex-1">
        <b className="block text-sm">{title}</b>
        <span className="block text-xs text-zinc-500">{hint}</span>
      </span>
      <b className={`whitespace-nowrap text-sm tabular-nums ${tone}`}>{value}</b>
    </div>
  );
  // Quem deve muda a ordem: primeiro o que soma, depois o que desconta.
  const cash = b.cashCents > 0 && row('money', 'Dinheiro dos clientes', `com você, de ${plural(b.cashOrders, 'pedido', 'pedidos')}`, owes ? formatBRL(b.cashCents) : minus(b.cashCents), owes ? '' : 'text-orange-700');
  const fees = b.deliveries > 0 && row('bike', plural(b.deliveries, 'entrega', 'entregas'), owes ? 'fica com você' : b.bonusCents > 0 ? `inclui ${formatBRL(b.bonusCents)} de acréscimo` : 'valor das entregas', owes ? minus(b.feesCents) : formatBRL(b.feesCents));
  const tips = b.tipsCents > 0 && row('gift', plural(b.tipsCount, 'gorjeta no Pix', 'gorjetas no Pix'), owes ? 'fica com você' : 'o cliente pagou, a loja repassa', owes ? minus(b.tipsCents) : formatBRL(b.tipsCents));
  return (
    <>
      <section className={`rounded-2xl border px-4 py-4 ${owes ? 'border-orange-200 bg-orange-50' : even ? 'border-zinc-200 bg-white' : 'border-emerald-200 bg-emerald-50'}`}>
        <h2 className={`text-sm font-semibold ${owes ? 'text-orange-800' : even ? 'text-zinc-700' : 'text-emerald-800'}`}>
          {owes ? 'Você tem a entregar à loja' : even ? 'Saldo com a loja' : 'Você tem a receber da loja'}
        </h2>
        <p className={`num text-4xl leading-tight ${owes ? 'text-orange-700' : even ? 'text-zinc-900' : 'text-emerald-700'}`}>{formatBRL(Math.abs(b.netCents))}</p>
        <p className="text-xs text-zinc-600">
          {owes ? 'Você recebeu mais em dinheiro do que ganhou.' : even ? (b.cashCents > 0 ? 'O que você recebeu e o que ganhou deram igual.' : 'Nada a acertar agora.') : last ? `Desde o último acerto, em ${shortDate(last.createdAt)}` : `Desde ${shortDate(b.since)}`}
        </p>
      </section>
      {(cash || fees || tips) && (
        <section className="card divide-y divide-zinc-100 rounded-2xl p-0">
          {owes ? <>{cash}{fees}{tips}</> : <>{fees}{tips}{cash}</>}
          {b.cardCents > 0 && <p className="px-4 py-2.5 text-xs text-zinc-500">Na maquininha passaram {formatBRL(b.cardCents)}. Esse valor já é da loja e não entra na conta.</p>}
        </section>
      )}
    </>
  );
}

const PERIOD_LABEL: Record<WalletPeriod, string> = { dia: 'Hoje', semana: 'Semana', mes: 'Mês' };

function Earnings({ view: v, period, today, onPeriod, onDay }: { view: WalletPeriodView; period: WalletPeriod; today: string; onPeriod: (p: WalletPeriod) => void; onDay: (day: string) => void }) {
  const max = Math.max(1, ...v.days.map((d) => d.totalCents));
  const line = (label: string, cents: number) => (
    <div className="flex justify-between gap-3 text-sm text-zinc-700"><span>{label}</span><b className="whitespace-nowrap tabular-nums text-zinc-900">{formatBRL(cents)}</b></div>
  );
  const worked = v.days.filter((d) => d.deliveries > 0).reverse();
  return (
    <section className="card space-y-3 rounded-2xl p-4">
      <div role="tablist" aria-label="Período dos ganhos" className="grid grid-cols-3 rounded-xl bg-zinc-100 p-1">
        {(Object.keys(PERIOD_LABEL) as WalletPeriod[]).map((p) => (
          <button key={p} type="button" role="tab" aria-selected={p === period} onClick={() => onPeriod(p)} className={`min-h-11 rounded-lg text-sm transition ${p === period ? 'bg-white font-bold shadow-sm' : 'text-zinc-600'}`}>
            {PERIOD_LABEL[p]}
          </button>
        ))}
      </div>
      <div className="flex items-end justify-between gap-3">
        <div>
          <p className="text-xs text-zinc-500">{period === 'dia' ? 'Você ganhou hoje' : `Você ganhou de ${dayLabel(v.from)} a ${dayLabel(v.to)}`}</p>
          <p className="num text-3xl leading-tight">{formatBRL(v.totalCents)}</p>
        </div>
        <span className="pb-1 text-xs text-zinc-500">{plural(v.deliveries, 'entrega', 'entregas')}</span>
      </div>
      {period === 'semana' && (
        <div className="grid h-28 grid-cols-7 items-end gap-2">
          {v.days.map((d) => (
            <button key={d.day} type="button" disabled={!d.deliveries} onClick={() => onDay(d.day)} aria-label={`${weekday(d.day)}, ${dayLabel(d.day)}: ${formatBRL(d.totalCents)}. Ver entregas`} className="flex h-full flex-col justify-end text-center">
              {d.totalCents > 0 && <span className="text-xs font-bold tabular-nums">{Math.round(d.totalCents / 100)}</span>}
              <span className={`block w-full rounded-t-md rounded-b-sm ${d.totalCents === 0 ? 'bg-zinc-200' : d.day === today ? 'bg-orange-600' : 'bg-orange-300'}`} style={{ height: `${Math.max(3, Math.round((d.totalCents / max) * 64))}px` }} />
              <span className={`mt-1 text-xs ${d.day === today ? 'font-bold text-zinc-900' : 'text-zinc-500'}`}>{weekday(d.day)}</span>
            </button>
          ))}
        </div>
      )}
      <div className="space-y-1.5">
        {line('Entregas', v.feesCents)}
        {v.tipsPixCents > 0 && line(`Gorjetas no Pix (${v.tipsPixCount})`, v.tipsPixCents)}
        {v.tipsCashCents > 0 && line(`Gorjetas em dinheiro (${v.tipsCashCount})`, v.tipsCashCents)}
      </div>
      {v.outsideCents > 0 && (
        <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {formatBRL(v.outsideCents)} são de entregas de antes do acerto pelo app e não entram no saldo. Combine o pagamento com a loja.
        </p>
      )}
      {period === 'dia' && v.deliveries > 0 && <button type="button" className="btn-ghost min-h-11 w-full" onClick={() => onDay(today)}>Ver as entregas de hoje</button>}
      {period === 'mes' && worked.length > 0 && (
        <ul className="divide-y divide-zinc-100 border-t border-zinc-100">
          {worked.map((d) => (
            <li key={d.day}>
              <button type="button" className="flex min-h-12 w-full items-center gap-3 text-left text-sm active:bg-zinc-50" onClick={() => onDay(d.day)}>
                <span className="flex-1"><b>{weekday(d.day)}, {dayLabel(d.day)}</b> <span className="text-xs text-zinc-500">· {plural(d.deliveries, 'entrega', 'entregas')}</span></span>
                <b className="tabular-nums">{formatBRL(d.totalCents)}</b>
                <Icon name="chevronRight" className="h-4 w-4 text-zinc-400" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Tela cheia por cima da carteira. O botão voltar do celular fecha a tela, sem sair do app. */
function FullScreen({ title, hint, onClose, children }: { title: string; hint: string; onClose: () => void; children: ReactNode }) {
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => {
    // Uma tela que fechou sozinha (chegou pedido novo) deixa a marca no histórico: aproveita em vez de empilhar.
    if (!window.history.state?.carteira) window.history.pushState({ ...window.history.state, carteira: true }, '');
    const back = () => close.current();
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);
  return (
    <div role="dialog" aria-modal="true" aria-label={title} className="fixed inset-0 z-30 overflow-y-auto overscroll-contain bg-[var(--page)]">
      <header className="on-dark sticky top-0 z-10 bg-[image:var(--grad-night)] text-white">
        <div className="mx-auto flex max-w-md items-center gap-2 px-2 py-3">
          <button type="button" aria-label="Voltar" autoFocus className="flex h-11 w-11 items-center justify-center rounded-xl active:bg-white/10" onClick={() => window.history.back()}>
            <Icon name="chevronLeft" className="h-6 w-6" />
          </button>
          <div>
            <h2 className="text-lg font-bold leading-tight">{title}</h2>
            <p className="text-xs text-[var(--noite-text)]">{hint}</p>
          </div>
        </div>
      </header>
      <div className="mx-auto max-w-md space-y-3 px-4 pt-4 pb-[max(2rem,env(safe-area-inset-bottom))]">{children}</div>
    </div>
  );
}

function useFetch<T>(client: CourierClient, path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => client.call<T>(path).then((d) => { setData(d); setError(null); }).catch((e) => setError(problem(e))), [client, path]);
  useEffect(() => { void load(); }, [load]);
  return { data, error, load };
}

function Retry({ onClick }: { onClick: () => void }) {
  return <button type="button" className="btn-ghost min-h-12 w-full" onClick={onClick}>Tentar de novo</button>;
}

function DeliveryRow({ number, zone, value, children }: { number: number; zone: string | null; value: string; children: ReactNode }) {
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <div className="min-w-0 flex-1">
        <b className="block truncate text-sm">#{number}{zone ? ` · ${zone}` : ''}</b>
        <div className="text-xs text-zinc-500">{children}</div>
      </div>
      <b className="whitespace-nowrap text-sm tabular-nums">{value}</b>
    </li>
  );
}
const Gain = ({ children }: { children: ReactNode }) => <span className="font-semibold text-emerald-700"> · {children}</span>;

function DayScreen({ client, day, today, onClose, onChanged }: { client: CourierClient; day: string; today: string; onClose: () => void; onChanged: () => void }) {
  const { data, error, load } = useFetch<WalletDayView>(client, `/carteira/dias/${day}`);
  const [removing, setRemoving] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  async function removeTip(d: WalletDelivery) {
    setRemoving(d.orderId);
    setFailed(null);
    try {
      await client.call(`/carteira/gorjetas/${d.orderId}`, { method: 'DELETE' });
      await load();
      onChanged();
    } catch (e) {
      setFailed(problem(e));
    } finally {
      setRemoving(null);
    }
  }
  return (
    <FullScreen title={`${day === today ? 'Hoje' : weekday(day)}, ${dayLabel(day)}`} hint={data ? plural(data.deliveries, 'entrega', 'entregas') : error ? 'Sem carregar' : 'Carregando'} onClose={onClose}>
      <ErrorBox message={error ?? failed} />
      {!data ? (error ? <Retry onClick={() => void load()} /> : <Spinner />) : (
        <>
          <section className="card flex items-end justify-between gap-3 rounded-2xl p-4">
            <div>
              <p className="text-xs text-zinc-500">Você ganhou</p>
              <p className="num text-3xl leading-tight">{formatBRL(data.totalCents)}</p>
            </div>
            {data.openCents > 0 ? (
              <span className="rounded-lg bg-amber-100 px-2.5 py-1 text-xs font-bold text-amber-900">{formatBRL(data.openCents)} a receber</span>
            ) : data.outsideCents === 0 && data.deliveries > 0 ? (
              <span className="rounded-lg bg-emerald-100 px-2.5 py-1 text-xs font-bold text-emerald-800">A loja já acertou</span>
            ) : null}
          </section>
          <ul className="card divide-y divide-zinc-100 rounded-2xl p-0">
            {data.items.map((d) => (
              <DeliveryRow key={d.orderId} number={d.number} zone={d.zone} value={formatBRL(d.feeCents + d.tipPixCents + d.tipCashCents)}>
                {hour(d.at)}
                {d.paidInCash && ' · cliente pagou em dinheiro'}
                {d.byStore && ' · finalizada pela loja'}
                {d.bonusCents > 0 && <Gain>acréscimo {formatBRL(d.bonusCents)}</Gain>}
                {d.tipPixCents > 0 && <Gain>gorjeta no Pix {formatBRL(d.tipPixCents)}</Gain>}
                {d.tipCashCents > 0 && (
                  <>
                    <Gain>gorjeta em dinheiro {formatBRL(d.tipCashCents)}</Gain>
                    <button type="button" className="-my-2 ml-1 min-h-10 px-1 font-semibold text-zinc-600 underline" disabled={removing !== null} onClick={() => (asking === d.orderId ? void removeTip(d) : setAsking(d.orderId))}>
                      {removing === d.orderId ? 'Tirando...' : asking === d.orderId ? 'Toque de novo para tirar' : 'Tirar'}
                    </button>
                  </>
                )}
              </DeliveryRow>
            ))}
            {data.items.length === 0 && <li className="p-6 text-center text-sm text-zinc-500">Nenhuma entrega neste dia.</li>}
          </ul>
          {data.tipsCashCents > 0 && <p className="px-1 text-xs text-zinc-600">A gorjeta em dinheiro já está com você e fica fora do acerto.</p>}
          {data.outsideCents > 0 && <p className="px-1 text-xs text-zinc-600">{formatBRL(data.outsideCents)} são de antes do acerto pelo app. Combine o pagamento com a loja.</p>}
        </>
      )}
    </FullScreen>
  );
}

function ReceiptScreen({ client, id, storeWhatsapp, onClose }: { client: CourierClient; id: string; storeWhatsapp: string | null; onClose: () => void }) {
  const { data: r, error, load } = useFetch<WalletReceipt>(client, `/carteira/acertos/${id}`);
  const line = (label: string, value: string) => (
    <div className="flex justify-between gap-3 text-sm text-zinc-700"><span>{label}</span><b className="whitespace-nowrap tabular-nums text-zinc-900">{value}</b></div>
  );
  const cashOrders = r?.items.filter((i) => i.cashCents > 0).length ?? 0;
  const result = !r ? '' : r.netCents > 0 ? 'Você entregou à loja' : r.netCents < 0 ? `Você recebeu da loja ${r.payout === 'PIX' ? 'no Pix' : 'em dinheiro'}` : 'Ficou sem diferença';
  return (
    <FullScreen title={r ? `Acerto de ${shortDate(r.createdAt)}` : 'Acerto'} hint={r ? `às ${hour(r.createdAt)}${r.userName ? `, com ${r.userName}` : ''}` : error ? 'Sem carregar' : 'Carregando'} onClose={onClose}>
      <ErrorBox message={error} />
      {!r ? (error ? <Retry onClick={() => void load()} /> : <Spinner />) : (
        <>
          <section className="card flex flex-col items-center rounded-2xl p-5 text-center">
            <span className="mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-600 text-white"><Icon name="check" className="h-7 w-7" strokeWidth={2.6} /></span>
            <h3 className="text-base font-bold">Acerto concluído</h3>
            <p className="text-sm text-zinc-600">{result}</p>
            <p className="num text-3xl leading-tight">{formatBRL(Math.abs(r.netCents))}</p>
          </section>
          <section className="card space-y-1.5 rounded-2xl p-4">
            {r.netCents > 0 ? (
              <>
                {line(`Dinheiro dos clientes (${cashOrders})`, formatBRL(r.cashCents))}
                {line(plural(r.deliveries, 'entrega', 'entregas'), minus(r.feesCents))}
                {r.tipsCents > 0 && line('Gorjetas no Pix', minus(r.tipsCents))}
              </>
            ) : (
              <>
                {line(plural(r.deliveries, 'entrega', 'entregas'), formatBRL(r.feesCents))}
                {r.tipsCents > 0 && line('Gorjetas no Pix', formatBRL(r.tipsCents))}
                {r.cashCents > 0 && line(`Dinheiro dos clientes (${cashOrders})`, minus(r.cashCents))}
              </>
            )}
            <div className="flex justify-between gap-3 border-t border-zinc-200 pt-2 text-sm font-bold"><span>{result}</span><span className="whitespace-nowrap tabular-nums">{formatBRL(Math.abs(r.netCents))}</span></div>
          </section>
          {(r.items.length > 0 || r.otherTips.length > 0) && (
            <section className="card rounded-2xl p-0">
              <h3 className="px-4 pt-3 text-sm font-bold">Entregas deste acerto</h3>
              <ul className="divide-y divide-zinc-100">
                {r.items.map((i) => (
                  <DeliveryRow key={i.orderId} number={i.number} zone={i.zone} value={formatBRL(i.feeCents + i.tipCents)}>
                    {i.at ? `${shortDate(i.at)} às ${hour(i.at)}` : ''}
                    {i.cashCents > 0 && ` · recebeu ${formatBRL(i.cashCents)} em dinheiro`}
                    {i.tipCents > 0 && <Gain>gorjeta no Pix {formatBRL(i.tipCents)}</Gain>}
                  </DeliveryRow>
                ))}
                {r.otherTips.map((t) => (
                  <DeliveryRow key={t.number} number={t.number} zone={null} value={formatBRL(t.amountCents)}>gorjeta no Pix de uma entrega já acertada</DeliveryRow>
                ))}
              </ul>
            </section>
          )}
          {storeWhatsapp && (
            <a className="btn-ghost min-h-12 w-full rounded-2xl" target="_blank" rel="noreferrer" href={`https://wa.me/${storeWhatsapp.replace(/\D/g, '')}`}>
              <Icon name="chat" className="h-5 w-5" /> Falar com o restaurante
            </a>
          )}
        </>
      )}
    </FullScreen>
  );
}

function CashTipDialog({ client, options, onClose, onDone }: { client: CourierClient; options: CourierWallet['tippable']; onClose: () => void; onDone: () => void }) {
  const [orderId, setOrderId] = useState(options[0].orderId);
  const [value, setValue] = useState(() => asText(options[0].tipCashCents));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = options.find((o) => o.orderId === orderId);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const amountCents = parseBRL(value);
    if (amountCents === null || amountCents < CASH_TIP_MIN_CENTS || amountCents > CASH_TIP_MAX_CENTS) {
      return setError(`Informe um valor entre ${formatBRL(CASH_TIP_MIN_CENTS)} e ${formatBRL(CASH_TIP_MAX_CENTS)}.`);
    }
    setSaving(true);
    setError(null);
    try {
      await client.call('/carteira/gorjetas', { method: 'POST', body: { orderId, amountCents } });
      onDone();
    } catch (err) {
      setError(problem(err));
      setSaving(false);
    }
  }
  return (
    <div className="veil fixed inset-0 z-30 flex items-end justify-center sm:items-center">
      <form role="dialog" aria-modal="true" aria-label="Gorjeta em dinheiro" onSubmit={submit} className="max-h-[92dvh] w-full max-w-md space-y-3 overflow-y-auto rounded-t-[28px] bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:rounded-[28px]">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold">Gorjeta em dinheiro</h2>
          <CloseX onClick={onClose} />
        </div>
        <p className="text-sm text-zinc-600">Só para o seu controle. Esse dinheiro já é seu e não entra no acerto.</p>
        <div>
          <label className="label" htmlFor="gorjeta-valor">Valor (R$)</label>
          <input id="gorjeta-valor" className="input num rounded-2xl py-3 text-2xl" inputMode="decimal" autoComplete="off" placeholder="0,00" value={value} onChange={(e) => setValue(e.target.value.replace(/[^\d,.]/g, '').slice(0, 7))} />
          <div className="mt-2 grid grid-cols-4 gap-2">
            {[2, 5, 10, 20].map((n) => (
              <button key={n} type="button" className="btn-ghost min-h-11 border border-zinc-200 px-1 whitespace-nowrap" onClick={() => setValue(`${n},00`)}>R$ {n}</button>
            ))}
          </div>
        </div>
        <div>
          <label className="label" htmlFor="gorjeta-entrega">Entrega</label>
          <select
            id="gorjeta-entrega"
            className="input min-h-12 rounded-2xl"
            value={orderId}
            onChange={(e) => {
              setOrderId(e.target.value);
              const tip = options.find((o) => o.orderId === e.target.value)?.tipCashCents;
              // O valor já anotado em uma entrega não passa para a outra; o que ele digitou fica.
              if (tip) setValue(asText(tip));
              else if (value === asText(chosen?.tipCashCents ?? 0)) setValue('');
            }}
          >
            {options.map((o) => (
              <option key={o.orderId} value={o.orderId}>#{o.number}{o.zone ? ` · ${o.zone}` : ''} · {shortDate(o.at)} às {hour(o.at)}{o.tipCashCents ? ` · ${formatBRL(o.tipCashCents)}` : ''}</option>
            ))}
          </select>
          <p className="mt-1 text-xs text-zinc-500">{chosen?.tipCashCents ? 'Esta entrega já tem gorjeta anotada. O novo valor substitui o anterior.' : `Aparecem as entregas dos últimos ${CASH_TIP_DAYS} dias.`}</p>
        </div>
        <ErrorBox message={error} />
        <button className="btn-primary min-h-14 w-full rounded-2xl text-base" disabled={saving || !value}>{saving ? 'Salvando...' : 'Anotar gorjeta'}</button>
      </form>
    </div>
  );
}
const asText = (cents: number) => (cents ? (cents / 100).toFixed(2).replace('.', ',') : '');
