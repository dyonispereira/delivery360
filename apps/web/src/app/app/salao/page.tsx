'use client';

import { Icon } from '@/components/icons';
import { PageHeader } from '@/components/shell';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  elapsedLabel,
  formatBRL,
  isStaleTab,
  matchesFilter,
  needsAction,
  ORDER_STATUS_LABELS,
  parseBRL,
  salaoSummary,
  sortTables,
  splitBill,
  TAB_PAYMENT_METHODS,
  tableRemainingCents,
  tableSignals,
  tableState,
  type SalaoFilter,
  type SalaoSignal,
  type SalaoSort,
  type SalaoTableState,
  type PaymentMethod,
  type PublicProduct,
  type ReadyRound,
  type SalaoTable,
  type TabDetail,
  type TabRound,
} from '@delivery360/shared';
import { ErrorBox, Spinner, CloseX, Notice } from '@/components/ui';
import { api } from '@/lib/api';
import { useRequestKey } from '@/lib/request-key';
import { useSession } from '@/lib/session-context';
import { useCurrentTenant } from '../tenant-context';
import { playAlert, soundUnlocked, unlockSound } from '../pedidos/board';
import { SoundSettings } from '../pedidos/sound-settings';
import { lineOptions, lineUnit, MenuPicker, type CartLine } from './menu-picker';
import { TablesSetup } from './tables-setup';
import { storeTz } from '@/lib/timezone';

type Menu = { categories: { id: string; name: string; products: PublicProduct[] }[]; topProductIds: string[] };
type Scope = 'mine' | 'all';
const SCOPE_KEY = 'salao.scope';
/** Prato pronto há mais que isso fica vermelho no painel. */
const LATE_MIN = 5;

type View = { kind: 'tables' } | { kind: 'table'; table: SalaoTable } | { kind: 'add'; table: SalaoTable } | { kind: 'close'; table: SalaoTable } | { kind: 'setup' };

const openedLabel = (iso: string) => {
  const since = elapsedLabel(iso, Date.now());
  return since === 'agora' ? 'Aberta agora' : `Aberta há ${since}`;
};

/**
 * Salão (garçom): escolhe a mesa, lança os itens e manda para a cozinha; acompanha o que ficou pronto
 * e fecha a conta. Pensada para o celular do garçom, com botões grandes.
 */
export default function SalaoPage() {
  const tenant = useCurrentTenant();
  // Cadastro de mesas e taxa: dono, gerente e a nossa equipe (sem papel no restaurante).
  const canManage = tenant.role === 'OWNER' || tenant.role === 'MANAGER' || tenant.role === null;
  const me = useSession().user?.id ?? null;
  // Com muitos garçons, cada um abre em "Minhas mesas": só vê e só é avisado das mesas dele.
  const [scope, setScopeState] = useState<Scope>(() => {
    try {
      const saved = localStorage.getItem(SCOPE_KEY);
      if (saved === 'mine' || saved === 'all') return saved;
    } catch {
      /* sem storage */
    }
    return tenant.role === 'WAITER' ? 'mine' : 'all';
  });
  const setScope = (s: Scope) => {
    setScopeState(s);
    try {
      localStorage.setItem(SCOPE_KEY, s);
    } catch {
      /* sem storage */
    }
  };
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  /** Mesa sem responsável (conta antiga) conta como de todos. */
  const isMine = useCallback((waiterId: string | null | undefined) => !waiterId || waiterId === me, [me]);
  const [ready, setReady] = useState<ReadyRound[]>([]);
  const seenReady = useRef<Set<string> | null>(null);
  const [, force] = useState(0);
  const [view, setView] = useState<View>({ kind: 'tables' });
  const [tables, setTables] = useState<SalaoTable[] | null>(null);
  const [feeBps, setFeeBps] = useState(0);
  const [cashClosed, setCashClosed] = useState(false);
  const [storeClosed, setStoreClosed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  // Relógio único da tela: todos os cartões mostram o tempo de espera pelo mesmo "agora".
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  const loadTables = useCallback(async () => {
    try {
      const [res, readyNow] = await Promise.all([
        api<{ tables: SalaoTable[]; serviceFeeBps: number; cashClosed: boolean; storeClosed: boolean }>('/cardapio/salao/tables', { tenant: true }),
        api<ReadyRound[]>('/cardapio/salao/ready', { tenant: true }),
      ]);
      // Alerta: prato novo pronto na cozinha (som + vibração). Na primeira leitura não avisa.
      // Em "Minhas mesas" só avisa dos pratos das mesas do garçom.
      const fresh = seenReady.current ? readyNow.filter((r) => !seenReady.current!.has(r.id) && (scopeRef.current === 'all' || isMine(r.tabWaiterId))) : [];
      seenReady.current = new Set(readyNow.map((r) => r.id));
      if (fresh.length) {
        playAlert();
        try {
          navigator.vibrate?.([200, 100, 200]);
        } catch {
          /* sem vibração */
        }
        setToast(fresh.length === 1 ? `Pronto para servir: ${fresh[0].tableName ?? 'mesa'} (#${fresh[0].number})` : `${fresh.length} pedidos prontos para servir`);
      }
      setReady(readyNow);
      setTables(res.tables);
      setNow(Date.now());
      setFeeBps(res.serviceFeeBps);
      setCashClosed(res.cashClosed);
      setStoreClosed(res.storeClosed);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [isMine]);

  useEffect(() => {
    void loadTables();
    const t = setInterval(loadTables, 6_000);
    return () => clearInterval(t);
  }, [loadTables]);

  if (!tenant.activeModules.includes('salao')) {
    return <ErrorBox message={`O módulo Salão e garçom não está contratado para ${tenant.name}.`} />;
  }

  const back = () => {
    setView({ kind: 'tables' });
    void loadTables();
  };

  return (
    <div className={view.kind === 'tables' ? 'pb-10' : view.kind === 'add' ? 'pb-28' : view.kind === 'close' ? 'max-w-5xl pb-6' : 'max-w-3xl pb-28'}>
      {toast && <Notice onClose={() => setToast(null)}>{toast}</Notice>}
      {storeClosed && view.kind !== 'close' && (
        <div className="mb-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
          <b>A loja está fechada.</b> Não dá para abrir mesa nova. As mesas já abertas continuam.{' '}
          {tenant.role === 'WAITER' || tenant.role === 'CASHIER' ? 'Peça ao gerente para abrir a loja.' : <Link href="/app/cardapio?aba=loja" className="underline">Abrir a loja ou ajustar o horário</Link>}
        </div>
      )}
      {cashClosed && view.kind !== 'close' && (
        <div className="mb-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900">
          <b>O caixa de hoje não está aberto.</b> As mesas não recebem pedido novo até abrir o caixa.{' '}
          {tenant.role === 'WAITER' ? 'Peça ao caixa ou ao gerente.' : <Link href="/app/pdv?aba=caixa" className="underline">Ir para o caixa</Link>}
        </div>
      )}
      {view.kind === 'tables' && (
        <TablesGrid
          scope={scope}
          onScope={setScope}
          isMine={isMine}
          ready={ready}
          soundOn={soundUnlocked()}
          onSound={() => void unlockSound().then(() => { playAlert(); force((n) => n + 1); })}
          onServed={async (id) => {
            try {
              await api(`/cardapio/salao/orders/${id}/served`, { method: 'POST', tenant: true });
            } catch (e) {
              setError((e as Error).message);
            }
            await loadTables();
          }}
          tables={tables}
          error={error}
          canManage={canManage}
          now={now}
          onOpen={(table) => setView(table.tab ? { kind: 'table', table } : { kind: 'add', table })}
          onAdd={(table) => setView({ kind: 'add', table })}
          onCloseTab={(table) => setView(table.tab ? { kind: 'close', table } : { kind: 'add', table })}
          onSetup={() => setView({ kind: 'setup' })}
        />
      )}
      {view.kind === 'setup' && (
        <TablesSetup
          feeBps={feeBps}
          onBack={back}
          onChanged={() => void loadTables()}
        />
      )}
      {view.kind === 'table' && (
        <TableView table={view.table} me={me} onBack={back} onAdd={() => setView({ kind: 'add', table: view.table })} onClose={() => setView({ kind: 'close', table: view.table })} />
      )}
      {view.kind === 'add' && (
        <AddItems
          table={view.table}
          onBack={() => (view.table.tab ? setView({ kind: 'table', table: view.table }) : back())}
          onSent={(number) => {
            setToast(`Pedido #${number} enviado para a cozinha`);
            void loadTables().then(() => undefined);
            setView({ kind: 'table', table: { ...view.table, tab: view.table.tab ?? { id: '', openedAt: new Date().toISOString(), people: null, subtotalCents: 0, totalCents: 0, paidCents: 0, rounds: 1, readyCount: 0, kitchenCount: 1, readySince: null, lastPaymentAt: null, waiterId: me, waiterName: null } } });
          }}
        />
      )}
      {view.kind === 'close' && (
        <CloseTab
          table={view.table}
          feeBps={feeBps}
          onBack={() => setView({ kind: 'table', table: view.table })}
          onClosed={(total) => {
            setToast(`${view.table.name} liberada · ${formatBRL(total)} recebido`);
            back();
          }}
        />
      )}
    </div>
  );
}

// ---------- Mesas ----------

/** Os filtros são também a legenda: a quantidade vem na cor da mesa. */
const FILTERS: { key: SalaoFilter; label: string; tone: string }[] = [
  { key: 'all', label: 'Todas', tone: 'bg-zinc-200 text-zinc-900' },
  { key: 'free', label: 'Livres', tone: 'mesa-free' },
  { key: 'busy', label: 'Em atendimento', tone: 'mesa-busy' },
  { key: 'action', label: 'Precisam de ação', tone: 'mesa-ready' },
];
const SORT_KEY = 'salao.sort';
const TONE: Record<SalaoTableState, string> = { free: 'mesa-free', busy: 'mesa-busy', ready: 'mesa-ready', paid: 'mesa-paid' };
const STATE_LABEL: Record<SalaoTableState, string> = { free: 'livre', busy: 'em atendimento', ready: 'pronto para servir', paid: 'conta zerada, falta liberar' };
const STATE_TITLE: Record<SalaoTableState, string> = { free: 'Livre', busy: 'Em atendimento', ready: 'Pronto para servir', paid: 'Paga' };
/** Foco do teclado por dentro e na tinta da mesa: a borda laranja padrão some no cartão colorido. */
const FOCUS = 'focus-visible:outline-current focus-visible:-outline-offset-4';
const GRID = 'grid grid-cols-2 gap-x-2.5 gap-y-3 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))]';
/** Mesa livre só precisa do nome: cabem mais por linha. */
const GRID_FREE = 'grid grid-cols-3 gap-x-2.5 gap-y-3 sm:grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))]';

/**
 * Tela inicial do salão: cada cartão é a mesa vista de cima, e a cor dela diz a situação.
 * Verde = livre; amarela = em atendimento; laranja = prato pronto; azul = paga, falta liberar.
 * Quem pede ação leva também uma faixa com ícone, texto e tempo, para não depender só da cor.
 */
function TablesGrid({
  scope,
  onScope,
  isMine,
  ready,
  soundOn,
  onSound,
  onServed,
  tables,
  error,
  canManage,
  now,
  onOpen,
  onAdd,
  onCloseTab,
  onSetup,
}: {
  scope: Scope;
  onScope: (s: Scope) => void;
  isMine: (waiterId: string | null | undefined) => boolean;
  tables: SalaoTable[] | null;
  error: string | null;
  canManage: boolean;
  ready: ReadyRound[];
  soundOn: boolean;
  onSound: () => void;
  onServed: (orderId: string) => Promise<void>;
  now: number;
  onOpen: (t: SalaoTable) => void;
  onAdd: (t: SalaoTable) => void;
  onCloseTab: (t: SalaoTable) => void;
  onSetup: () => void;
}) {
  const [filter, setFilter] = useState<SalaoFilter>('all');
  const [waiter, setWaiter] = useState<string>('');
  const [sort, setSortState] = useState<SalaoSort>(() => {
    try {
      return localStorage.getItem(SORT_KEY) === 'number' ? 'number' : 'priority';
    } catch {
      return 'priority';
    }
  });
  const setSort = (v: SalaoSort) => {
    setSortState(v);
    try {
      localStorage.setItem(SORT_KEY, v);
    } catch {
      /* sem storage */
    }
  };

  const all = tables ?? [];
  const summary = salaoSummary(all, now);
  const mineBusy = all.filter((t) => t.tab && isMine(t.tab.waiterId));
  const waiters = [...new Map(all.filter((t) => t.tab?.waiterId).map((t) => [t.tab!.waiterId!, t.tab!.waiterName ?? 'Sem nome'])).entries()];
  // Base da tela: "Minhas" = as mesas do garçom + as livres (para abrir mesa nova); garçom escolhido = só as dele.
  const base = all.filter((t) => {
    if (scope === 'mine') return !t.tab || isMine(t.tab.waiterId);
    if (waiter) return !t.tab || t.tab.waiterId === waiter;
    return true;
  });
  const counts = salaoSummary(base, now).counts;
  const shown = sortTables(
    base.filter((t) => matchesFilter(t, filter, now)),
    sort,
    now,
  );
  // Por prioridade, a tela separa o que fazer agora, quem está sendo atendido e as mesas livres.
  const groups = (
    sort === 'priority'
      ? [
          { title: 'Precisam de ação', list: shown.filter((t) => needsAction(t, now)) },
          { title: 'Em atendimento', list: shown.filter((t) => t.tab && !needsAction(t, now)) },
          { title: 'Livres', list: shown.filter((t) => !t.tab) },
        ]
      : [{ title: '', list: shown }]
  ).filter((g) => g.list.length > 0);
  const shownReady = scope === 'all' ? ready : ready.filter((r) => isMine(r.tabWaiterId));


  return (
    <>
      <div className="mb-3">
        <PageHeader
          title="Salão"
          note={tables && tables.length > 0 ? `${summary.busy} de ${summary.active} mesas ocupadas, ${formatBRL(summary.toReceiveCents)} a receber.${shownReady.length === 0 ? ' Nenhum prato esperando.' : ''}` : 'Toque na mesa para abrir o atendimento.'}
        >
          <SoundSettings />
          {canManage && (
            <button className="btn-ghost" onClick={onSetup}>
              Mesas e taxa de serviço
            </button>
          )}
        </PageHeader>
      </div>
      {!soundOn && (
        <button className="mb-4 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm font-semibold text-zinc-800 transition hover:border-orange-300" onClick={onSound}>
          <Icon name="bell" className="h-4 w-4" /> Ativar o som dos avisos de prato pronto
        </button>
      )}
      <div className={shownReady.length > 0 ? 'gap-4 xl:grid xl:grid-cols-[minmax(0,1fr)_18rem]' : ''}>
      {shownReady.length > 0 && (
        <div className="xl:order-2">
          <ReadyPanel ready={shownReady} showWaiter={scope === 'all'} onServed={onServed} />
        </div>
      )}
      <div className="min-w-0">
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="grid w-full grid-cols-4 gap-1.5 md:flex md:w-auto md:gap-0.5" role="tablist" aria-label="Filtrar mesas">
          {FILTERS.map((f) => (
            <button
              key={f.key}
              role="tab"
              aria-selected={filter === f.key}
              className={`flex min-h-11 flex-col items-center gap-1 rounded-xl border p-1.5 text-center text-xs font-medium leading-tight transition active:scale-[0.97] md:flex-row md:gap-1.5 md:pr-2.5 md:text-sm ${filter === f.key ? 'border-zinc-900 bg-white text-zinc-900 shadow-soft' : 'border-transparent text-zinc-700 hover:bg-zinc-100'}`}
              onClick={() => setFilter(f.key)}
            >
              <span className={`num grid h-8 min-w-8 place-items-center rounded-lg px-1.5 text-base max-md:w-full ${f.tone}`}>{counts[f.key]}</span>
              {f.label}
            </button>
          ))}
        </div>
        <div className="grid w-full grid-cols-2 items-center gap-2 text-sm max-md:[&>select]:w-full md:ml-auto md:flex md:w-auto md:flex-wrap">
          <select className="input w-auto" aria-label="De quem são as mesas" value={scope} onChange={(e) => onScope(e.target.value as Scope)}>
            <option value="mine">Minhas mesas ({mineBusy.length})</option>
            <option value="all">Todos os garçons ({summary.busy})</option>
          </select>
          {scope === 'all' && waiters.length > 1 && (
            <select className="input w-auto" aria-label="Garçom" value={waiter} onChange={(e) => setWaiter(e.target.value)}>
              <option value="">Qualquer garçom</option>
              {waiters.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}
          <select className="input w-auto" aria-label="Ordem das mesas" value={sort} onChange={(e) => setSort(e.target.value as SalaoSort)}>
            <option value="priority">Por prioridade</option>
            <option value="number">Por número</option>
          </select>
        </div>
      </div>
      <ErrorBox message={error} />
      {!tables ? (
        <Spinner />
      ) : tables.length === 0 ? (
        <div className="card text-center">
          <p className="mb-1 text-lg font-semibold">Nenhuma mesa cadastrada</p>
          <p className="mb-4 text-sm text-zinc-500">{canManage ? 'Crie as mesas do salão para o garçom começar a lançar pedidos.' : 'Peça ao dono ou gerente para cadastrar as mesas.'}</p>
          {canManage && (
            <button className="btn-primary" onClick={onSetup}>
              Cadastrar mesas
            </button>
          )}
        </div>
      ) : shown.length === 0 ? (
        <p className="rounded-xl border border-zinc-200 bg-white px-3 py-6 text-center text-sm text-zinc-500">Nenhuma mesa neste filtro.</p>
      ) : (
        <div className="space-y-5">
          {groups.map((g) => (
            <section key={g.title}>
              {g.title && (filter === 'all' || groups.length > 1) && <h2 className="mb-2 text-sm font-semibold text-zinc-700">{g.title}</h2>}
              <div className={g.list.every((t) => !t.tab) ? GRID_FREE : GRID}>
                {g.list.map((t) => (
                  <TableCard key={t.id} t={t} now={now} showWaiter={scope === 'all'} onOpen={onOpen} onAdd={onAdd} onCloseTab={onCloseTab} />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
      </div>
      </div>
    </>
  );
}

/** Lugares da mesa vistos de cima: cheio = tem gente. Sem lugares nem pessoas informados fica vazio (nada inventado). */
function Chairs({ t, side }: { t: SalaoTable; side: 'top' | 'bottom' }) {
  const people = t.tab?.people ?? 0;
  const seats = Math.max(t.capacity ?? 0, people);
  // Mesa grande desenha até 12 lugares: os ocupados acompanham a proporção, para não parecer cheia antes da hora.
  const total = Math.min(12, seats);
  const taken = seats > total ? Math.max(people ? 1 : 0, Math.floor((people / seats) * total)) : people;
  const chairs = Array.from({ length: total }, (_, i) => i).filter((i) => (i % 2 === 0) === (side === 'top'));
  return (
    <span className={`flex h-2 justify-evenly gap-1 px-4 ${side === 'top' ? 'items-end' : 'items-start'}`} aria-hidden="true">
      {chairs.map((i) => (
        <span key={i} className={`h-1.5 w-full max-w-7 ${side === 'top' ? 'rounded-t-md' : 'rounded-b-md'} ${i < taken ? 'bg-(--color-zinc-800)' : 'bg-zinc-300'}`} />
      ))}
    </span>
  );
}

const STRIP_LABEL: Record<SalaoSignal['kind'], string> = { READY: 'Prato pronto', PAID: 'Paga', STALE: 'Esquecida', KITCHEN: 'Na cozinha' };

/** Faixa do que a mesa precisa agora, com o tempo de espera. */
function SignalStrip({ sg, now, paidCents }: { sg: SalaoSignal; now: number; paidCents: number }) {
  return (
    <p className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold leading-tight ${sg.kind === 'STALE' ? 'bg-[var(--noite)] text-white' : 'bg-black/20'}`}>
      <Icon name={sg.kind === 'READY' ? 'bell' : sg.kind === 'PAID' ? 'check' : 'clock'} className="h-4 w-4 shrink-0" />
      <span className="min-w-0 flex-1">{sg.kind === 'PAID' && !paidCents ? 'Sem consumo' : STRIP_LABEL[sg.kind]}</span>
      {sg.since && <span className="shrink-0 tabular-nums">{elapsedLabel(sg.since, now)}</span>}
    </p>
  );
}

function TableCard({
  t,
  now,
  showWaiter,
  onOpen,
  onAdd,
  onCloseTab,
}: {
  t: SalaoTable;
  now: number;
  showWaiter: boolean;
  onOpen: (t: SalaoTable) => void;
  onAdd: (t: SalaoTable) => void;
  onCloseTab: (t: SalaoTable) => void;
}) {
  const tab = t.tab;
  const state = tableState(tab && { ready: tab.readyCount > 0, paidCents: tab.paidCents, totalCents: tab.totalCents });
  const box = `flex flex-1 flex-col overflow-hidden rounded-2xl ${TONE[state]}`;

  // Mesa livre: o cartão inteiro abre a mesa.
  if (!tab) {
    return (
      <article className="flex flex-col">
        <Chairs t={t} side="top" />
        <button className={`${box} ${FOCUS} items-start p-3 text-left transition hover:brightness-95 active:scale-[0.97]`} onClick={() => onAdd(t)} aria-label={`Abrir ${t.name}, livre${t.capacity ? `, ${t.capacity} lugares` : ''}`}>
          <span className="num block text-xl leading-tight [overflow-wrap:anywhere]">{t.name}</span>
          <span className="text-sm">Livre{t.capacity ? `, ${t.capacity} lugares` : ''}</span>
          <span className="mt-auto flex items-center gap-1 pt-2 text-sm font-semibold">
            <Icon name="plus" className="h-4 w-4" /> Abrir
          </span>
        </button>
        <Chairs t={t} side="bottom" />
      </article>
    );
  }

  const signals = tableSignals(t, now);
  const strips = signals.filter((s) => s.kind !== 'KITCHEN');
  const paid = signals.some((s) => s.kind === 'PAID');
  const stale = signals.some((s) => s.kind === 'STALE');
  return (
    <article className="flex flex-col" aria-label={`${t.name}, ${STATE_LABEL[state]}`}>
      <Chairs t={t} side="top" />
      <div className={box}>
        {strips.map((sg) => (
          <SignalStrip key={sg.kind} sg={sg} now={now} paidCents={tab.paidCents} />
        ))}
        <button className={`${FOCUS} flex flex-1 flex-col rounded-2xl px-3 pb-2 pt-2.5 text-left transition hover:bg-current/5`} onClick={() => onOpen(t)}>
          <span className="flex w-full flex-wrap items-baseline justify-between gap-x-2">
            <span className="num text-2xl leading-tight [overflow-wrap:anywhere]">{t.name}</span>
            {/* Esquecida já mostra o tempo na faixa. */}
            {!stale && <span className="shrink-0 text-sm font-medium tabular-nums">{elapsedLabel(tab.openedAt, now)}</span>}
          </span>
          <span className="figure mt-1 block text-lg leading-tight">{formatBRL(paid ? tab.paidCents : tableRemainingCents(t))}</span>
          <span className="block text-xs">{tab.paidCents > tab.totalCents ? `pago, ${formatBRL(tab.paidCents - tab.totalCents)} a mais` : paid ? (tab.paidCents > 0 ? 'tudo pago' : 'sem consumo') : tab.paidCents > 0 ? `a receber, ${formatBRL(tab.paidCents)} já pago` : 'a receber'}</span>
          <span className="mt-1.5 block w-full space-y-0.5 text-xs">
            {tab.kitchenCount > 0 && (
              <span className="flex items-center gap-1 font-semibold">
                <Icon name="kitchen" className="h-3.5 w-3.5 shrink-0" /> {tab.kitchenCount === 1 ? 'Na cozinha' : `Na cozinha, ${tab.kitchenCount} rodadas`}
              </span>
            )}
            {tab.people ? <span className="block">{`${tab.people} ${tab.people === 1 ? 'pessoa' : 'pessoas'}`}</span> : null}
            {showWaiter && tab.waiterName ? <span className="block truncate">{tab.waiterName}</span> : null}
          </span>
        </button>
        <div className="px-2 pb-2">
          <button
            className={`${FOCUS} min-h-11 w-full rounded-xl px-3 text-sm font-semibold transition active:scale-[0.97] md:min-h-10 ${paid ? 'mesa-paid-btn hover:brightness-95' : state === 'ready' ? 'bg-black/20 hover:bg-black/30' : 'bg-current/12 hover:bg-current/20'}`}
            onClick={() => onCloseTab(t)}
          >
            {paid ? 'Liberar mesa' : 'Fechar conta'}
          </button>
        </div>
      </div>
      <Chairs t={t} side="bottom" />
    </article>
  );
}

/**
 * Painel "prontos para servir", compacto: uma linha por pedido, o mais antigo no topo, vermelho
 * depois de alguns minutos. Toque na linha para ver os itens. Com muitos pedidos mostra só os primeiros.
 */
function ReadyPanel({ ready, showWaiter, onServed }: { ready: ReadyRound[]; showWaiter: boolean; onServed: (orderId: string) => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const LIMIT = 3;
  const sorted = [...ready].sort((a, b) => a.readyAt.localeCompare(b.readyAt));
  const list = all ? sorted : sorted.slice(0, LIMIT);
  return (
    <section className="mb-3 overflow-hidden rounded-2xl border border-orange-200 bg-white shadow-soft">
      <h2 className="flex items-center justify-between gap-2 bg-[image:var(--grad-ember)] px-3.5 py-2 text-sm font-semibold text-white">
        Prontos para servir
        <span className="num text-xl leading-none">{ready.length}</span>
      </h2>
      <ul className="divide-y divide-zinc-100">
        {list.map((r) => {
          const mins = Math.floor((Date.now() - new Date(r.readyAt).getTime()) / 60000);
          const late = mins >= LATE_MIN;
          const qty = r.items.reduce((n, i) => n + i.quantity, 0);
          const expanded = open === r.id;
          return (
            <li key={r.id}>
              <div className="flex items-center gap-2 px-3 py-2">
                <button className="min-w-0 flex-1 text-left" onClick={() => setOpen(expanded ? null : r.id)} aria-expanded={expanded}>
                  <span className="num text-lg">{r.tableName}</span>
                  <span className="text-sm text-zinc-500">
                    {' '}
                    · {qty} {qty === 1 ? 'item' : 'itens'} ·{' '}
                  </span>
                  <span className={`text-sm ${late ? 'font-bold text-red-600' : 'text-zinc-500'}`}>{elapsedLabel(r.readyAt, Date.now())}</span>
                  {showWaiter && r.tabWaiterName && <span className="block truncate text-xs text-zinc-500">{r.tabWaiterName}</span>}
                </button>
                <button
                  className="btn-dark shrink-0"
                  disabled={busy === r.id}
                  onClick={() => {
                    setBusy(r.id);
                    void onServed(r.id).finally(() => setBusy(null));
                  }}
                >
                  Levei
                </button>
              </div>
              {expanded && (
                <ul className="px-3 pb-2 text-sm">
                  {r.items.map((i) => (
                    <li key={i.id}>
                      <b>{i.quantity}x</b> {i.name}
                      {i.options.length > 0 && <span className="text-zinc-500"> ({i.options.join(', ')})</span>}
                      {i.notes && <span className="font-medium text-amber-700"> · {i.notes}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {sorted.length > LIMIT && (
        <button className="w-full border-t border-zinc-100 py-2 text-sm font-semibold text-[var(--brand)]" onClick={() => setAll(!all)}>
          {all ? 'Mostrar menos' : `Ver mais ${sorted.length - LIMIT}`}
        </button>
      )}
    </section>
  );
}

function Header({ title, subtitle, onBack }: { title: string; subtitle?: string; onBack: () => void }) {
  return (
    <div className="mb-3 flex items-center gap-3">
      <button className="btn-ghost px-2.5" onClick={onBack} aria-label="Voltar">
        <Icon name="chevronLeft" />
      </button>
      <div className="min-w-0">
        <h1 className="truncate text-xl font-bold">{title}</h1>
        {subtitle && <p className="text-sm text-zinc-500">{subtitle}</p>}
      </div>
    </div>
  );
}

// ---------- Mesa aberta ----------

/** Mesmas cores da grade: amarelo = andando, laranja = levar agora. */
const ROUND_TONE: Record<string, string> = {
  PAID: 'bg-amber-100 text-amber-800',
  IN_PREPARATION: 'bg-amber-100 text-amber-800',
  READY: 'mesa-ready',
  COMPLETED: 'bg-zinc-100 text-zinc-600',
  CANCELLED: 'bg-zinc-100 text-zinc-400 line-through',
};
const roundLabel = (s: TabRound['status']) => (s === 'PAID' ? 'Na cozinha' : s === 'COMPLETED' ? 'Servido' : s === 'READY' ? 'Pronto para servir' : ORDER_STATUS_LABELS[s]);

function useTab(tableId: string) {
  const [tab, setTab] = useState<TabDetail | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setTab(await api<TabDetail | null>(`/cardapio/salao/tables/${tableId}/tab`, { tenant: true }));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [tableId]);
  useEffect(() => {
    void load();
    const t = setInterval(load, 8000);
    return () => clearInterval(t);
  }, [load]);
  return { tab, error, reload: load };
}

function TableView({ table, me, onBack, onAdd, onClose }: { table: SalaoTable; me: string | null; onBack: () => void; onAdd: () => void; onClose: () => void }) {
  const { tab, error, reload } = useTab(table.id);
  const [busy, setBusy] = useState<string | null>(null);

  const [assumeError, setAssumeError] = useState<string | null>(null);
  /** Troca de turno ou ajuda: a mesa passa para este garçom, com os avisos de prato pronto. */
  async function assume() {
    setBusy('assume');
    setAssumeError(null);
    try {
      await api(`/cardapio/salao/tabs/${tab!.id}/assume`, { method: 'POST', tenant: true });
    } catch (e) {
      setAssumeError((e as Error).message);
    } finally {
      setBusy(null);
      await reload();
    }
  }

  /** Corrige a quantidade de pessoas (pode passar dos lugares da mesa). */
  async function setPeople(people: number) {
    setBusy('people');
    setAssumeError(null);
    try {
      await api(`/cardapio/salao/tabs/${tab!.id}`, { method: 'PATCH', tenant: true, body: { people } });
    } catch (e) {
      setAssumeError((e as Error).message);
    } finally {
      setBusy(null);
      await reload();
    }
  }

  async function served(id: string) {
    setBusy(id);
    try {
      await api(`/cardapio/salao/orders/${id}/served`, { method: 'POST', tenant: true });
    } finally {
      setBusy(null);
      await reload();
    }
  }

  if (tab === undefined) return <Spinner />;
  if (tab === null)
    return (
      <>
        <Header title={table.name} subtitle="Mesa livre" onBack={onBack} />
        <button className="btn-primary w-full py-4 text-base" onClick={onAdd}>
          Lançar pedido
        </button>
      </>
    );

  const state = tableState({ ready: tab.rounds.some((r) => r.status === 'READY'), paidCents: tab.paidCents, totalCents: tab.totalCents });
  const stale = state !== 'paid' && isStaleTab(tab.openedAt, Date.now());

  return (
    <>
      <section className={`mb-3 overflow-hidden rounded-2xl ${TONE[state]}`} aria-label={`${table.name}, ${STATE_LABEL[state]}`}>
        <div className="flex items-center gap-2 p-2 pr-3.5">
          <button className={`${FOCUS} grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-current/12 transition hover:bg-current/20 active:scale-[0.97]`} onClick={onBack} aria-label="Voltar">
            <Icon name="chevronLeft" />
          </button>
          <h1 className="num min-w-0 flex-1 truncate text-2xl leading-tight">{table.name}</h1>
          <span className="shrink-0 text-right text-sm font-medium leading-tight">
            <span className="block font-semibold">{state === 'paid' && !tab.paidCents ? 'Sem consumo' : STATE_TITLE[state]}</span>
            {openedLabel(tab.openedAt)}
          </span>
        </div>
        {stale && (
          <p className="flex items-center gap-2 bg-[var(--noite)] px-3.5 py-2 text-sm text-white">
            <Icon name="clock" className="h-4 w-4 shrink-0" />
            <span><b>Mesa esquecida?</b> Se não tem mais cliente, confira e feche a conta.</span>
          </p>
        )}
      </section>
      <ErrorBox message={error ?? assumeError} />
      <div className="mb-3 divide-y divide-zinc-200/70 rounded-2xl border border-zinc-200/70 bg-white px-3.5 text-sm">
        <div className="flex items-center gap-2 py-2">
          <span className="mr-auto">
            {tab.people ? (
              <>
                <b>{tab.people}</b> {tab.people === 1 ? 'pessoa' : 'pessoas'}
              </>
            ) : (
              'Quantas pessoas?'
            )}
            {table.capacity ? <span className="block text-xs text-zinc-600">Mesa de {table.capacity} lugares</span> : null}
          </span>
          <PeopleStepper value={tab.people} disabled={busy === 'people'} onChange={(n) => n && void setPeople(n)} />
        </div>
        <div className="flex min-h-12 items-center gap-2 py-2">
          <span className="mr-auto">
            Garçom: <b>{tab.waiterId && tab.waiterId === me ? 'você' : (tab.waiterName ?? 'sem responsável')}</b>
          </span>
          {tab.waiterId !== me && (
            <button className="btn-ghost" disabled={busy === 'assume'} onClick={() => void assume()}>
              Assumir mesa
            </button>
          )}
        </div>
      </div>
      <div className="space-y-3">
        {tab.rounds.map((r) => (
          <article key={r.id} className={`card p-4 ${r.status === 'CANCELLED' ? 'opacity-60' : ''}`}>
            <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
              <b>#{r.number}</b>
              <span className="text-zinc-500">
                {new Date(r.createdAt).toLocaleTimeString('pt-BR', { timeZone: storeTz(), hour: '2-digit', minute: '2-digit' })}
                {r.waiterName ? ` · ${r.waiterName}` : ''}
              </span>
              <span className={`ml-auto rounded-full px-2 py-0.5 text-xs font-semibold ${ROUND_TONE[r.status]}`}>{roundLabel(r.status)}</span>
            </div>
            <ul className="space-y-1 text-sm">
              {r.items.map((i) => (
                <li key={i.id} className="flex justify-between gap-3">
                  <span>
                    <b>{i.quantity}x</b> {i.name}
                    {i.options.length > 0 && <span className="block pl-5 text-zinc-500">{i.options.map((o) => o.name).join(', ')}</span>}
                    {i.notes && <span className="block pl-5 font-medium text-amber-700">{i.notes}</span>}
                  </span>
                  <span className="shrink-0 text-zinc-600">{formatBRL(i.totalCents)}</span>
                </li>
              ))}
            </ul>
            {r.status === 'READY' && (
              <button className="btn-primary mt-2 w-full" disabled={busy === r.id} onClick={() => void served(r.id)}>
                Levei à mesa (servido)
              </button>
            )}
          </article>
        ))}
      </div>
      <div className="fixed inset-x-2.5 bottom-[calc(5.4rem+env(safe-area-inset-bottom))] z-20 rounded-2xl border border-zinc-200 bg-white/95 p-2.5 shadow-lift backdrop-blur md:inset-x-0 md:bottom-0 md:left-[14.5rem] md:rounded-none md:border-x-0 md:border-b-0 md:px-5">
        <div className="flex max-w-3xl items-center gap-3">
          <div className="mr-auto">
            <div className="text-xs text-zinc-500">{tab.paidCents > 0 ? `Total · ${formatBRL(tab.paidCents)} pago` : 'Consumo'}</div>
            <div className="figure text-2xl">{formatBRL(tab.paidCents > 0 ? tab.remainingCents : tab.subtotalCents)}{tab.paidCents > 0 && <span className="ml-1 text-sm font-medium text-zinc-500">falta</span>}</div>
          </div>
          <button className="btn-ghost py-3" onClick={onClose}>
            {tab.paidCents > 0 ? 'Pagamentos' : 'Fechar conta'}
          </button>
          <button className="btn-primary py-3" onClick={onAdd}>
            + Itens
          </button>
        </div>
      </div>
    </>
  );
}

// ---------- Lançar itens ----------

function AddItems({ table, onBack, onSent }: { table: SalaoTable; onBack: () => void; onSent: (number: number) => void }) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [review, setReview] = useState(false);
  const [notes, setNotes] = useState('');
  const [people, setPeople] = useState<number | ''>(table.tab?.people ?? '');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<Menu>('/cardapio/salao/menu', { tenant: true }).then(setMenu, (e) => setError((e as Error).message));
  }, []);

  const count = cart.reduce((s, l) => s + l.quantity, 0);
  const total = cart.reduce((s, l) => s + lineUnit(l) * l.quantity, 0);

  function add(line: Omit<CartLine, 'key'>) {
    setCart((cur) => {
      const same = cur.find((l) => l.product.id === line.product.id && l.notes === line.notes && l.optionIds.join() === line.optionIds.join());
      if (same) return cur.map((l) => (l === same ? { ...l, quantity: Math.min(50, l.quantity + line.quantity) } : l));
      return [...cur, { ...line, key: `${line.product.id}-${Date.now()}-${Math.random()}` }];
    });
  }
  const setQty = (key: string, q: number) => setCart((cur) => (q <= 0 ? cur.filter((l) => l.key !== key) : cur.map((l) => (l.key === key ? { ...l, quantity: Math.min(50, q) } : l))));

  // Mesma rodada mandada de novo (a resposta se perdeu): o servidor devolve a que já existe.
  const requestKey = useRequestKey(JSON.stringify(cart.map((l) => [l.product.id, l.quantity, l.optionIds, l.notes])));
  async function send() {
    setSending(true);
    setError(null);
    try {
      const res = await api<{ number: number }>(`/cardapio/salao/tables/${table.id}/orders`, {
        method: 'POST',
        tenant: true,
        body: {
          items: cart.map((l) => ({ productId: l.product.id, quantity: l.quantity, optionIds: l.optionIds, notes: l.notes || undefined })),
          notes: notes.trim() || undefined,
          people: table.tab ? undefined : people || undefined,
          requestKey,
        },
      });
      onSent(res.number);
    } catch (e) {
      setError((e as Error).message);
      setSending(false);
    }
  }

  return (
    <>
      <Header title={`${table.name}: lançar pedido`} subtitle={table.tab ? `Conta aberta · ${formatBRL(table.tab.subtotalCents)}` : 'Abre a conta da mesa'} onBack={onBack} />
      {!table.tab && (
        <div className="mb-3 flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 px-3 py-2">
          <div className="mr-auto text-sm">
            <b>Quantas pessoas?</b>
            {table.capacity ? <span className="block text-xs text-emerald-800">Mesa de {table.capacity} lugares (pode passar)</span> : null}
          </div>
          <PeopleStepper value={people || null} onChange={(n) => setPeople(n ?? '')} />
        </div>
      )}
      <ErrorBox message={error} />
      {!menu ? (
        !error && <Spinner />
      ) : (
        <MenuPicker categories={menu.categories} topIds={menu.topProductIds} cart={cart} onAdd={add} />
      )}

      {count > 0 && !review && (
        <div className="fixed inset-x-2.5 bottom-[calc(5.4rem+env(safe-area-inset-bottom))] z-20 md:inset-x-0 md:bottom-0 md:left-[14.5rem] md:px-5 md:pb-3">
          <button className="btn-primary flex w-full max-w-3xl justify-between py-3 text-base max-md:py-3.5" onClick={() => setReview(true)}>
            <span>Ver pedido · {count} {count > 1 ? 'itens' : 'item'}</span>
            <span>{formatBRL(total)}</span>
          </button>
        </div>
      )}

      {review && (
        <div className="veil fixed inset-0 z-40 flex items-end justify-center">
          <div className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5" role="dialog" aria-label="Conferir pedido">
            <div className="mb-2 flex items-center justify-between gap-3">
              <h3 className="text-lg font-bold">Conferir e enviar, {table.name}</h3>
              <CloseX onClick={() => setReview(false)} />
            </div>
            <ul className="mb-4 divide-y divide-zinc-100">
              {cart.map((l) => (
                <li key={l.key} className="flex items-center gap-3 py-3">
                  <div className="min-w-0 flex-1 text-sm">
                    <div className="font-medium">{l.product.name}</div>
                    {lineOptions(l).length > 0 && <div className="text-zinc-500">{lineOptions(l).join(', ')}</div>}
                    {l.notes && <div className="font-medium text-amber-700">{l.notes}</div>}
                    <div className="text-zinc-500">{formatBRL(lineUnit(l) * l.quantity)}</div>
                  </div>
                  <div className="flex items-center rounded-xl border border-zinc-200">
                    <button className="px-3 py-2 text-lg" onClick={() => setQty(l.key, l.quantity - 1)} aria-label="Menos">−</button>
                    <span className="w-6 text-center font-bold">{l.quantity}</span>
                    <button className="px-3 py-2 text-lg" onClick={() => setQty(l.key, l.quantity + 1)} aria-label="Mais">+</button>
                  </div>
                </li>
              ))}
            </ul>
            <div className="mb-4">
              <label className="label" htmlFor="round-notes">Observação do pedido</label>
              <input id="round-notes" className="input" placeholder="Ex.: servir junto" value={notes} maxLength={300} onChange={(e) => setNotes(e.target.value)} />
            </div>
            <ErrorBox message={error} />
            <button className="btn-primary mt-2 w-full py-4 text-base" disabled={sending || count === 0} onClick={() => void send()}>
              {sending ? 'Enviando...' : `Enviar para a cozinha · ${formatBRL(total)}`}
            </button>
            <button className="btn-ghost mt-2 w-full" onClick={() => setReview(false)}>
              Continuar escolhendo
            </button>
          </div>
        </div>
      )}
    </>
  );
}

// ---------- Fechar conta ----------

const methodLabel = (m: PaymentMethod) => TAB_PAYMENT_METHODS.find((x) => x.method === m)?.label ?? m;

/**
 * Conta da mesa: cada pagamento (cartão 1, cartão 2, Pix, dinheiro) dá baixa no que falta.
 * A mesa só é liberada quando a conta está quitada.
 */
function CloseTab({ table, onBack, onClosed }: { table: SalaoTable; feeBps: number; onBack: () => void; onClosed: (total: number) => void }) {
  const { tab, error: loadError, reload } = useTab(table.id);
  // Garçom não apaga pagamento nem fecha como "Recebimento externo": isso fica com o caixa, o gerente e o dono.
  const isWaiter = useCurrentTenant().role === 'WAITER';
  const [current, setCurrent] = useState<TabDetail | null>(null);
  const [method, setMethod] = useState<PaymentMethod | null>(null);
  const [amount, setAmount] = useState('');
  const [label, setLabel] = useState('');
  const [split, setSplit] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const t = current ?? tab;
  useEffect(() => {
    if (tab) setCurrent(tab);
  }, [tab]);
  useEffect(() => {
    if (tab?.people) setSplit(tab.people);
  }, [tab?.people]);

  if (t === undefined) return <Spinner />;
  if (t === null) return <Header title={table.name} subtitle="Esta conta já foi fechada" onBack={onBack} />;

  const live = t.rounds.filter((r) => r.status !== 'CANCELLED');
  const inKitchen = live.filter((r) => r.status === 'PAID' || r.status === 'IN_PREPARATION');
  const lines = new Map<string, { name: string; quantity: number; totalCents: number }>();
  for (const r of live)
    for (const i of r.items) {
      const key = `${i.name}|${i.options.map((o) => o.name).join(',')}`;
      const cur = lines.get(key);
      lines.set(key, { name: i.options.length ? `${i.name} (${i.options.map((o) => o.name).join(', ')})` : i.name, quantity: (cur?.quantity ?? 0) + i.quantity, totalCents: (cur?.totalCents ?? 0) + i.totalCents });
    }
  const remaining = t.remainingCents;
  /** Sobra do Pix pago no QR de uma rodada cancelada: libera a mesa e lança a devolução ao cliente (caixa, gerente, dono). */
  const refundable = remaining < 0 && -remaining <= (t.qrCreditCents ?? 0) && !isWaiter;
  const perPerson = splitBill(t.totalCents, split);
  const paidPct = t.totalCents ? Math.min(100, Math.round((t.paidCents / t.totalCents) * 100)) : 100;
  const typed = parseBRL(amount);
  const toPay = typed ?? remaining;
  const isCash = method === 'CASH_ON_DELIVERY';
  // Dinheiro: pode receber mais que o que falta (o resto é troco).
  const applied = isCash ? Math.min(toPay, remaining) : toPay;
  const change = isCash && toPay > remaining ? toPay - remaining : 0;

  async function call(path: string, init: { method: string; body?: unknown }) {
    setBusy(true);
    setError(null);
    try {
      const next = await api<TabDetail>(path, { ...init, tenant: true });
      setCurrent(next);
      return next;
    } catch (e) {
      setError((e as Error).message);
      await reload();
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function addPayment() {
    if (!method || applied <= 0) return;
    const next = await call(`/cardapio/salao/tabs/${t!.id}/payments`, { method: 'POST', body: { method, amountCents: applied, label: label.trim() || undefined } });
    if (next) {
      setAmount('');
      setLabel('');
      setMethod(null);
    }
  }

  /** Maquininha fora do sistema: registra o que falta como recebido e libera a mesa (cozinha termina se precisar). */
  async function external() {
    const next = await call(`/cardapio/salao/tabs/${t!.id}/close`, { method: 'POST', body: { external: true } });
    if (next) onClosed(next.totalCents);
  }

  async function release(kitchen?: 'FINISH' | 'KEEP') {
    const body = { ...(kitchen ? { kitchen } : {}), ...(refundable ? { refundExcess: true } : {}) };
    const next = await call(`/cardapio/salao/tabs/${t!.id}/close`, { method: 'POST', body });
    if (next) onClosed(next.totalCents);
  }

  return (
    <>
      <Header title={`Conta · ${table.name}`} subtitle={openedLabel(t.openedAt)} onBack={onBack} />
      <ErrorBox message={loadError} />
      <div className="grid items-start gap-3 lg:grid-cols-2">
      <div className="space-y-3">
      <div className="card">
        <ul className="mb-3 space-y-1 text-sm">
          {[...lines.values()].map((l) => (
            <li key={l.name} className="flex justify-between gap-3">
              <span>
                <b>{l.quantity}x</b> {l.name}
              </span>
              <span className="shrink-0">{formatBRL(l.totalCents)}</span>
            </li>
          ))}
        </ul>
        <div className="space-y-1 border-t border-dashed border-zinc-200 pt-3 text-sm">
          <div className="flex justify-between">
            <span>Consumo</span>
            <span>{formatBRL(t.subtotalCents)}</span>
          </div>
          {t.serviceFeeBps > 0 && (
            <label className="flex cursor-pointer items-center justify-between gap-3">
              <span className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="h-5 w-5 accent-[var(--brand)]"
                  checked={t.serviceFee}
                  disabled={busy}
                  onChange={(e) => void call(`/cardapio/salao/tabs/${t.id}`, { method: 'PATCH', body: { serviceFee: e.target.checked } })}
                />
                Taxa de serviço ({(t.serviceFeeBps / 100).toLocaleString('pt-BR')}%)
              </span>
              <span>{formatBRL(t.serviceFeeCents)}</span>
            </label>
          )}
          <div className="flex justify-between pt-1 text-xl font-black">
            <span>Total</span>
            <span>{formatBRL(t.totalCents)}</span>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="mb-2 flex items-end justify-between">
          <div>
            <div className="text-xs text-zinc-500">Pago</div>
            <div className="text-lg font-bold text-emerald-700">{formatBRL(t.paidCents)}</div>
          </div>
          <div className="text-right">
            <div className="text-xs text-zinc-500">{remaining < 0 ? 'Pago a mais' : 'Falta'}</div>
            <div className={`text-2xl font-black ${remaining > 0 ? 'text-[var(--brand)]' : remaining < 0 ? 'text-red-600' : 'text-emerald-700'}`}>{formatBRL(Math.abs(remaining))}</div>
          </div>
        </div>
        <div className="mb-3 h-2 overflow-hidden rounded-full bg-zinc-100">
          <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${paidPct}%` }} />
        </div>
        {t.payments.length > 0 && (
          <ul className="divide-y divide-zinc-100 text-sm">
            {t.payments.map((p, i) => (
              <li key={p.id} className="flex items-center gap-2 py-2">
                <span className="text-zinc-400">{i + 1}.</span>
                <span className="flex-1">
                  {methodLabel(p.method)}
                  {p.label && <span className="text-zinc-500"> · {p.label}</span>}
                </span>
                <b>{formatBRL(p.amountCents)}</b>
                {!isWaiter && <button
                  className="rounded-full px-2 py-1 text-zinc-400 hover:bg-red-50 hover:text-red-600"
                  disabled={busy}
                  onClick={() => void call(`/cardapio/salao/tabs/${t.id}/payments/${p.id}`, { method: 'DELETE' })}
                  aria-label={`Estornar pagamento ${i + 1}`}
                  title="Estornar (lançado errado)"
                >
                  <Icon name="x" className="h-4 w-4" />
                </button>}
              </li>
            ))}
          </ul>
        )}
      </div>

      </div>
      <div className="space-y-3">
      {remaining > 0 && isWaiter && (
        <p className="card text-sm text-zinc-600">
          Recebeu fora do sistema (maquininha avulsa)? Peça ao caixa ou ao gerente para concluir esta conta.
        </p>
      )}
      {remaining > 0 && !isWaiter && (
        <div className="card space-y-2">
          <button className="btn-dark w-full py-3 text-base" disabled={busy} onClick={() => void external()}>
            {busy ? 'Concluindo...' : `Recebimento externo · concluir ${formatBRL(remaining)}`}
          </button>
          <p className="text-xs text-zinc-600">Recebeu na maquininha (ou outra forma) por fora do sistema? Toque aqui: a conta fecha e a mesa fica livre.</p>
        </div>
      )}

      {remaining > 0 && (
        <div className="card space-y-3">
          <div className="flex items-center justify-between">
            <span className="font-semibold">Receber pagamento</span>
            <div className="flex items-center gap-2 text-sm text-zinc-500">
              Dividir por
              <div className="flex items-center rounded-xl border border-zinc-200">
                <button className="px-3 py-1.5 text-lg" onClick={() => setSplit(Math.max(1, split - 1))} aria-label="Menos pessoas">−</button>
                <span className="w-6 text-center font-bold text-zinc-900">{split}</span>
                <button className="px-3 py-1.5 text-lg" onClick={() => setSplit(Math.min(50, split + 1))} aria-label="Mais pessoas">+</button>
              </div>
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {TAB_PAYMENT_METHODS.map((m) => (
              <button
                key={m.method}
                onClick={() => setMethod(m.method)}
                className={`rounded-2xl border px-2 py-2.5 text-sm font-semibold transition active:scale-95 ${method === m.method ? 'border-orange-600 bg-orange-50 text-[var(--brand)] ring-1 ring-orange-600' : 'border-zinc-200 bg-white'}`}
              >
                {m.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <button className="btn-ghost py-1.5 text-xs" onClick={() => setAmount(formatBRL(remaining).replace('R$', '').trim())}>
              Tudo que falta · {formatBRL(remaining)}
            </button>
            {split > 1 && (
              <button className="btn-ghost py-1.5 text-xs" onClick={() => setAmount(formatBRL(Math.min(perPerson[perPerson.length - 1], remaining)).replace('R$', '').trim())}>
                1 pessoa · {formatBRL(Math.min(perPerson[perPerson.length - 1], remaining))}
              </button>
            )}
          </div>
          <div className="grid grid-cols-[1fr_1fr] gap-3">
            <div>
              <label className="label" htmlFor="pay-amount">{isCash ? 'Recebido em dinheiro' : 'Valor'}</label>
              <input id="pay-amount" className="input py-3 text-base" inputMode="decimal" placeholder={formatBRL(remaining)} value={amount} onChange={(e) => setAmount(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="pay-label">Quem pagou (opcional)</label>
              <input id="pay-label" className="input py-3 text-base" placeholder="Ex.: João" maxLength={40} value={label} onChange={(e) => setLabel(e.target.value)} />
            </div>
          </div>
          {!isCash && typed !== null && typed > remaining && <p className="text-sm text-red-600">Passa do que falta ({formatBRL(remaining)}).</p>}
          {change > 0 && <p className="rounded-xl bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900">Troco: {formatBRL(change)}</p>}
          <button className="btn-primary w-full py-3 text-base" disabled={busy || !method || applied <= 0 || (!isCash && toPay > remaining)} onClick={() => void addPayment()}>
            {method ? `Registrar ${formatBRL(applied)} no ${methodLabel(method).toLowerCase()}` : 'Escolha a forma de pagamento'}
          </button>
        </div>
      )}

      {inKitchen.length > 0 && remaining <= 0 && (
        <p className="mb-3 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {inKitchen.length === 1 ? `O pedido #${inKitchen[0].number} ainda está na cozinha.` : `${inKitchen.length} pedidos ainda estão na cozinha.`} Escolha abaixo o que fazer com ele
          {inKitchen.length > 1 ? 's' : ''} ao liberar a mesa.
        </p>
      )}
      <ErrorBox message={error} />
      {remaining < 0 && !refundable && (
        <p className="mb-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">
          Pagaram {formatBRL(-remaining)} a mais (um item foi cancelado ou a taxa foi tirada).{' '}
          {-remaining <= (t.qrCreditCents ?? 0) ? 'Peça ao caixa ou ao gerente para liberar a mesa com a devolução.' : 'Estorne um pagamento para acertar.'}
        </p>
      )}
      {refundable && (
        <p className="mb-3 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Sobrou {formatBRL(-remaining)} do Pix pago no QR (rodada cancelada). Devolva esse valor ao cliente pelo Pix da loja: ao liberar, a devolução fica em Contas a pagar.
        </p>
      )}
      {inKitchen.length > 0 && (remaining === 0 || refundable) ? (
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <button className="btn-primary w-full py-3 text-base" disabled={busy} onClick={() => void release('KEEP')}>
            Liberar mesa · cozinha termina
          </button>
          <button className="btn-ghost w-full py-4 text-base" disabled={busy} onClick={() => void release('FINISH')}>
            Liberar e finalizar tudo
          </button>
        </div>
      ) : (
        <button className="btn-primary w-full py-3 text-base" disabled={busy || (remaining !== 0 && !refundable)} onClick={() => void release()}>
          {refundable ? `Liberar mesa e devolver ${formatBRL(-remaining)}` : remaining > 0 ? `Falta ${formatBRL(remaining)} para liberar a mesa` : remaining < 0 ? 'Acerte os pagamentos para liberar' : 'Conta quitada · liberar mesa'}
        </button>
      )}
      </div>
      </div>
    </>
  );
}

/** Controle +/− de pessoas. Vazio = não informado; o primeiro "+" vai para 1. */
function PeopleStepper({ value, onChange, disabled }: { value: number | null; onChange: (n: number | null) => void; disabled?: boolean }) {
  const v = value ?? 0;
  return (
    <div className="flex items-center gap-1" role="group" aria-label="Quantidade de pessoas">
      <button type="button" className="h-11 w-11 rounded-xl border border-zinc-300 bg-white text-xl font-bold disabled:opacity-40" aria-label="Menos uma pessoa" disabled={disabled || v <= 1} onClick={() => onChange(v - 1)}>
        −
      </button>
      <span className="w-8 text-center text-lg font-bold" aria-live="polite">{value ?? '–'}</span>
      <button type="button" className="h-11 w-11 rounded-xl border border-zinc-300 bg-white text-xl font-bold disabled:opacity-40" aria-label="Mais uma pessoa" disabled={disabled || v >= 99} onClick={() => onChange(v + 1)}>
        +
      </button>
    </div>
  );
}
