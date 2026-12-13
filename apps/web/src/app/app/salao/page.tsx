'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  elapsedLabel,
  formatBRL,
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
  type SalaoFilter,
  type SalaoSignal,
  type SalaoSort,
  type PaymentMethod,
  type PublicProduct,
  type ReadyRound,
  type SalaoTable,
  type TabDetail,
  type TabRound,
} from '@delivery360/shared';
import { ErrorBox, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { useRequestKey } from '@/lib/request-key';
import { useSession } from '@/lib/session-context';
import { useCurrentTenant } from '../tenant-context';
import { playAlert, soundUnlocked, unlockSound } from '../pedidos/board';
import { lineOptions, lineUnit, MenuPicker, type CartLine } from './menu-picker';
import { TablesSetup } from './tables-setup';

type Menu = { categories: { id: string; name: string; products: PublicProduct[] }[]; topProductIds: string[] };
type Scope = 'mine' | 'all';
const SCOPE_KEY = 'salao.scope';
/** Prato pronto há mais que isso fica vermelho no painel. */
const LATE_MIN = 5;

type View = { kind: 'tables' } | { kind: 'table'; table: SalaoTable } | { kind: 'add'; table: SalaoTable } | { kind: 'close'; table: SalaoTable } | { kind: 'setup' };

const sinceLabel = (iso: string) => {
  const m = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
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
  const [calls, setCalls] = useState<TableCall[]>([]);
  const seenCalls = useRef<Set<string> | null>(null);
  const [, force] = useState(0);
  const [view, setView] = useState<View>({ kind: 'tables' });
  const [tables, setTables] = useState<SalaoTable[] | null>(null);
  const [feeBps, setFeeBps] = useState(0);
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
      const [res, readyNow, callsNow] = await Promise.all([
        api<{ tables: SalaoTable[]; serviceFeeBps: number }>('/cardapio/salao/tables', { tenant: true }),
        api<ReadyRound[]>('/cardapio/salao/ready', { tenant: true }),
        api<TableCall[]>('/cardapio/salao/calls', { tenant: true }).catch(() => [] as TableCall[]),
      ]);
      // Cliente chamou pelo QR da mesa (garçom ou conta): avisa todo mundo do salão.
      const newCalls = seenCalls.current ? callsNow.filter((c) => !seenCalls.current!.has(c.id)) : [];
      seenCalls.current = new Set(callsNow.map((c) => c.id));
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
        setToast(fresh.length === 1 ? `🔔 Pronto para servir: ${fresh[0].tableName ?? 'mesa'} (#${fresh[0].number})` : `🔔 ${fresh.length} pedidos prontos para servir`);
      }
      if (newCalls.length) {
        playAlert();
        try {
          navigator.vibrate?.([300, 100, 300]);
        } catch {
          /* sem vibração */
        }
        setToast(newCalls.length === 1 ? callLabel(newCalls[0]) : `🙋 ${newCalls.length} mesas chamando`);
      }
      setCalls(callsNow);
      setReady(readyNow);
      setTables(res.tables);
      setNow(Date.now());
      setFeeBps(res.serviceFeeBps);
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

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  if (!tenant.activeModules.includes('salao')) {
    return <ErrorBox message={`O módulo Salão e garçom não está contratado para ${tenant.name}.`} />;
  }

  const back = () => {
    setView({ kind: 'tables' });
    void loadTables();
  };

  return (
    <div className="mx-auto max-w-3xl pb-28">
      {toast && (
        <div className="fixed inset-x-4 top-4 z-50 mx-auto max-w-md rounded-2xl bg-zinc-900 px-4 py-3 text-center text-sm font-medium text-white shadow-lg" role="status">
          {toast}
        </div>
      )}
      {view.kind === 'tables' && (
        <TablesGrid
          scope={scope}
          onScope={setScope}
          isMine={isMine}
          ready={ready}
          calls={calls}
          onCallDone={async (id) => {
            try {
              setCalls(await api<TableCall[]>(`/cardapio/salao/calls/${id}/done`, { method: 'POST', tenant: true }));
            } catch (e) {
              setError((e as Error).message);
            }
          }}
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

const FILTERS: { key: SalaoFilter; label: string }[] = [
  { key: 'all', label: 'Todas' },
  { key: 'free', label: 'Livres' },
  { key: 'busy', label: 'Em atendimento' },
  { key: 'action', label: 'Precisam de ação' },
];
const SORT_KEY = 'salao.sort';
const SIGNAL_TONE: Record<SalaoSignal['kind'], string> = {
  CALL: 'bg-rose-600 text-white',
  BILL: 'bg-amber-500 text-amber-950',
  READY: 'bg-emerald-600 text-white',
  PAID: 'bg-sky-600 text-white',
  KITCHEN: 'bg-white/70 text-zinc-700 ring-1 ring-zinc-200',
};

/**
 * Tela inicial do salão: grade de mesas com o que cada uma precisa agora e há quanto tempo espera.
 * Verde = livre; vermelho suave = em atendimento; etiqueta forte (cor + ícone + texto) = ação imediata.
 */
function TablesGrid({
  scope,
  onScope,
  isMine,
  ready,
  calls,
  onCallDone,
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
  calls: TableCall[];
  onCallDone: (id: string) => Promise<void>;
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
  const [busyCall, setBusyCall] = useState<string | null>(null);

  const all = tables ?? [];
  const summary = salaoSummary(all);
  const mineBusy = all.filter((t) => t.tab && isMine(t.tab.waiterId));
  const waiters = [...new Map(all.filter((t) => t.tab?.waiterId).map((t) => [t.tab!.waiterId!, t.tab!.waiterName ?? 'Sem nome'])).entries()];
  // Base da tela: "Minhas" = as mesas do garçom + as livres (para abrir mesa nova); garçom escolhido = só as dele.
  const base = all.filter((t) => {
    if (scope === 'mine') return !t.tab || isMine(t.tab.waiterId);
    if (waiter) return !t.tab || t.tab.waiterId === waiter;
    return true;
  });
  const counts = salaoSummary(base).counts;
  const shown = sortTables(
    base.filter((t) => matchesFilter(t, filter)),
    sort,
  );
  const shownReady = scope === 'all' ? ready : ready.filter((r) => isMine(r.tabWaiterId));

  async function attend(id: string) {
    setBusyCall(id);
    try {
      await onCallDone(id);
    } finally {
      setBusyCall(null);
    }
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div>
          <h1 className="text-2xl font-bold">Salão</h1>
          <p className="text-sm text-zinc-500">Toque na mesa para abrir o atendimento</p>
        </div>
        {canManage && (
          <button className="btn-ghost ml-auto" onClick={onSetup}>
            Mesas e taxa de serviço
          </button>
        )}
      </div>
      {tables && tables.length > 0 && (
        <div className="mb-3 grid grid-cols-2 gap-2">
          <div className="rounded-2xl border border-zinc-200 bg-white px-3 py-2">
            <div className="text-xs text-zinc-500">Ocupação</div>
            <div className="text-xl font-black">
              {summary.busy}
              <span className="text-sm font-semibold text-zinc-400"> / {summary.active} mesas</span>
            </div>
          </div>
          <div className="rounded-2xl border border-zinc-200 bg-white px-3 py-2">
            <div className="text-xs text-zinc-500">A receber no salão</div>
            <div className="text-xl font-black">{formatBRL(summary.toReceiveCents)}</div>
          </div>
        </div>
      )}
      {!soundOn && (
        <button className="mb-3 w-full rounded-xl bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-900" onClick={onSound}>
          🔔 Ativar som dos avisos de prato pronto e chamados
        </button>
      )}
      <div className="mb-2 grid grid-cols-2 rounded-xl bg-zinc-100 p-1 text-sm font-semibold" role="tablist" aria-label="De quem são as mesas">
        {(
          [
            ['mine', `Minhas mesas (${mineBusy.length})`],
            ['all', `Todos os garçons (${summary.busy})`],
          ] as const
        ).map(([key, label]) => (
          <button key={key} role="tab" aria-selected={scope === key} className={`rounded-lg py-2 ${scope === key ? 'bg-white shadow-sm' : 'text-zinc-500'}`} onClick={() => onScope(key)}>
            {label}
          </button>
        ))}
      </div>
      <div className="mb-2 flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Filtrar mesas">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            role="tab"
            aria-selected={filter === f.key}
            className={`shrink-0 rounded-full border px-3 py-2 text-sm font-semibold ${
              filter === f.key ? 'border-zinc-900 bg-zinc-900 text-white' : f.key === 'action' && counts.action > 0 ? 'border-rose-300 bg-rose-50 text-rose-700' : 'border-zinc-200 bg-white text-zinc-600'
            }`}
            onClick={() => setFilter(f.key)}
          >
            {f.label} ({counts[f.key]})
          </button>
        ))}
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <label className="flex items-center gap-1 text-zinc-500">
          Ordem
          <select className="rounded-lg border border-zinc-200 bg-white px-2 py-1.5 text-zinc-800" value={sort} onChange={(e) => setSort(e.target.value as SalaoSort)}>
            <option value="priority">Prioridade</option>
            <option value="number">Número da mesa</option>
          </select>
        </label>
        {scope === 'all' && waiters.length > 1 && (
          <label className="flex items-center gap-1 text-zinc-500">
            Garçom
            <select className="rounded-lg border border-zinc-200 bg-white px-2 py-1.5 text-zinc-800" value={waiter} onChange={(e) => setWaiter(e.target.value)}>
              <option value="">Todos</option>
              {waiters.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <ReadyPanel ready={shownReady} showWaiter={scope === 'all'} onServed={onServed} />
      {/* Chamado de mesa que não está na tela (filtro, outro garçom) continua visível aqui. */}
      <CallsPanel calls={calls.filter((c) => !shown.some((t) => t.id === c.tableId))} onDone={onCallDone} />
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
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {shown.map((t) => (
            <TableCard key={t.id} t={t} now={now} showWaiter={scope === 'all'} busyCall={busyCall} onOpen={onOpen} onAdd={onAdd} onCloseTab={onCloseTab} onAttend={(id) => void attend(id)} />
          ))}
        </div>
      )}
    </>
  );
}

/** Ação principal do cartão: resolve o sinal mais urgente abrindo a etapa que já existe. */
function primaryAction(t: SalaoTable, signals: SalaoSignal[]): { label: string; kind: 'attend' | 'close' | 'open' | 'add'; callId?: string } {
  const top = signals[0]?.kind;
  if (top === 'CALL') return { label: 'Atender chamado', kind: 'attend', callId: t.calls.find((c) => c.reason === 'WAITER')!.id };
  if (top === 'BILL') return t.tab ? { label: 'Fechar conta', kind: 'close' } : { label: 'Atender chamado', kind: 'attend', callId: t.calls.find((c) => c.reason === 'BILL')!.id };
  if (top === 'READY') return { label: 'Ver pratos prontos', kind: 'open' };
  if (top === 'PAID') return { label: 'Liberar mesa', kind: 'close' };
  return t.tab ? { label: '+ Adicionar pedido', kind: 'add' } : { label: 'Abrir mesa', kind: 'add' };
}

function TableCard({
  t,
  now,
  showWaiter,
  busyCall,
  onOpen,
  onAdd,
  onCloseTab,
  onAttend,
}: {
  t: SalaoTable;
  now: number;
  showWaiter: boolean;
  busyCall: string | null;
  onOpen: (t: SalaoTable) => void;
  onAdd: (t: SalaoTable) => void;
  onCloseTab: (t: SalaoTable) => void;
  onAttend: (callId: string) => void;
}) {
  const signals = tableSignals(t);
  const action = primaryAction(t, signals);
  const urgent = needsAction(t);
  const tab = t.tab;
  const free = !tab;
  const run = () => {
    if (action.kind === 'attend') onAttend(action.callId!);
    else if (action.kind === 'close') onCloseTab(t);
    else if (action.kind === 'open') onOpen(t);
    else onAdd(t);
  };
  return (
    <article
      className={`flex flex-col rounded-2xl border p-3 ${free ? 'border-emerald-300 bg-emerald-50' : 'border-rose-200 bg-rose-50'} ${urgent ? 'ring-2 ring-rose-500 ring-offset-1' : ''}`}
      aria-label={`${t.name}${free ? ', livre' : ', em atendimento'}`}
    >
      <button className="mb-2 flex-1 text-left" onClick={() => onOpen(t)}>
        <div className="flex items-baseline justify-between gap-2">
          <span className={`text-lg font-bold leading-tight ${free ? 'text-emerald-900' : 'text-rose-950'}`}>{t.name}</span>
          {tab && <span className="shrink-0 text-xs font-semibold text-rose-800">⏱ {elapsedLabel(tab.openedAt, now)}</span>}
        </div>
        {free ? (
          <div className="mt-1 text-sm text-emerald-800">
            <span className="font-semibold">Mesa livre</span>
            {t.capacity ? <span className="block text-xs">{t.capacity} lugares</span> : null}
          </div>
        ) : (
          <div className="mt-1 text-sm text-rose-900">
            <span className="block text-xs">{tab.people ? `${tab.people} ${tab.people === 1 ? 'pessoa' : 'pessoas'}` : 'Pessoas não informadas'}</span>
            <span className="block text-lg font-black leading-tight">{formatBRL(tableRemainingCents(t))}</span>
            <span className="block text-xs">{tab.paidCents > 0 ? `a receber · ${formatBRL(tab.paidCents)} pago` : 'a receber'}</span>
            {showWaiter && tab.waiterName && <span className="block truncate text-xs font-semibold">{tab.waiterName}</span>}
          </div>
        )}
      </button>
      {signals.length > 0 && (
        <ul className="mb-2 space-y-1">
          {signals.map((sg) => (
            <li key={sg.kind} className={`flex items-start gap-1 rounded-lg px-2 py-1 text-xs font-semibold leading-tight ${SIGNAL_TONE[sg.kind]}`}>
              <span aria-hidden>{sg.icon}</span>
              <span className="min-w-0 flex-1">{sg.label}</span>
              {sg.since && <span className="shrink-0 tabular-nums">{elapsedLabel(sg.since, now)}</span>}
            </li>
          ))}
        </ul>
      )}
      <button
        className={`w-full rounded-xl py-2.5 text-sm font-bold disabled:opacity-50 ${urgent ? 'bg-rose-600 text-white' : free ? 'bg-emerald-600 text-white' : 'border border-rose-300 bg-white text-rose-800'}`}
        disabled={action.kind === 'attend' && busyCall === action.callId}
        onClick={run}
      >
        {action.kind === 'attend' && busyCall === action.callId ? 'Salvando...' : action.label}
      </button>
    </article>
  );
}

/**
 * Painel "prontos para servir", compacto: uma linha por pedido, o mais antigo no topo, vermelho
 * depois de alguns minutos. Toque na linha para ver os itens. Com muitos pedidos mostra só os primeiros.
 */
type TableCall = { id: string; tableId: string; tableName: string; reason: 'WAITER' | 'BILL'; createdAt: string };

function callLabel(c: TableCall) {
  return c.reason === 'BILL' ? `🧾 ${c.tableName} pediu a conta` : `🙋 ${c.tableName} chamou o garçom`;
}

/** Chamados feitos pelo cliente no QR Code da mesa. Some quando alguém marca "Atendido". */
function CallsPanel({ calls, onDone }: { calls: TableCall[]; onDone: (id: string) => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  if (calls.length === 0) return null;
  return (
    <section className="mb-4 overflow-hidden rounded-2xl border border-amber-300 bg-white">
      <h2 className="flex items-center gap-2 bg-amber-50 px-3 py-2 text-sm font-bold">
        Mesas chamando
        <span className="rounded-full bg-amber-500 px-2 py-0.5 text-xs text-white">{calls.length}</span>
      </h2>
      <ul className="divide-y divide-zinc-100">
        {calls.map((c) => (
          <li key={c.id} className="flex items-center gap-3 px-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{callLabel(c)}</p>
              <p className="text-xs text-zinc-500">{sinceLabel(c.createdAt)}</p>
            </div>
            <button
              className="btn-primary px-3 py-1.5 text-sm"
              disabled={busy === c.id}
              onClick={async () => {
                setBusy(c.id);
                try {
                  await onDone(c.id);
                } finally {
                  setBusy(null);
                }
              }}
            >
              {busy === c.id ? 'Salvando...' : 'Atendido'}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ReadyPanel({ ready, showWaiter, onServed }: { ready: ReadyRound[]; showWaiter: boolean; onServed: (orderId: string) => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const LIMIT = 3;
  if (ready.length === 0) {
    return <p className="mb-4 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-500">Nenhum prato esperando. Quando ficar pronto, aparece aqui com aviso.</p>;
  }
  const sorted = [...ready].sort((a, b) => a.readyAt.localeCompare(b.readyAt));
  const list = all ? sorted : sorted.slice(0, LIMIT);
  return (
    <section className="mb-5 overflow-hidden rounded-2xl border border-emerald-300 bg-white">
      <h2 className="flex items-center gap-2 bg-emerald-50 px-3 py-2 text-sm font-bold">
        Prontos para servir
        <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-xs text-white">{ready.length}</span>
      </h2>
      <ul className="divide-y divide-zinc-100">
        {list.map((r) => {
          const mins = Math.floor((Date.now() - new Date(r.readyAt).getTime()) / 60000);
          const late = mins >= LATE_MIN;
          const qty = r.items.reduce((n, i) => n + i.quantity, 0);
          const expanded = open === r.id;
          return (
            <li key={r.id} className={late ? 'bg-red-50' : ''}>
              <div className="flex items-center gap-2 px-3 py-2">
                <button className="min-w-0 flex-1 text-left" onClick={() => setOpen(expanded ? null : r.id)} aria-expanded={expanded}>
                  <span className="font-black">{r.tableName}</span>
                  <span className="text-sm text-zinc-500">
                    {' '}
                    · {qty} {qty === 1 ? 'item' : 'itens'} ·{' '}
                  </span>
                  <span className={`text-sm ${late ? 'font-bold text-red-600' : 'text-zinc-500'}`}>{sinceLabel(r.readyAt)}</span>
                  {showWaiter && r.tabWaiterName && <span className="block truncate text-xs text-zinc-500">{r.tabWaiterName}</span>}
                </button>
                <button
                  className="btn shrink-0 bg-emerald-600 px-4 py-2 text-sm text-white"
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
        <button className="w-full border-t border-zinc-100 py-2 text-sm font-semibold text-emerald-700" onClick={() => setAll(!all)}>
          {all ? 'Mostrar menos' : `Ver mais ${sorted.length - LIMIT}`}
        </button>
      )}
    </section>
  );
}

function Header({ title, subtitle, onBack }: { title: string; subtitle?: string; onBack: () => void }) {
  return (
    <div className="mb-4 flex items-center gap-3">
      <button className="btn-ghost px-3" onClick={onBack} aria-label="Voltar">
        ←
      </button>
      <div className="min-w-0">
        <h1 className="truncate text-xl font-bold">{title}</h1>
        {subtitle && <p className="text-sm text-zinc-500">{subtitle}</p>}
      </div>
    </div>
  );
}

// ---------- Mesa aberta ----------

const ROUND_TONE: Record<string, string> = {
  PAID: 'bg-red-100 text-red-700',
  IN_PREPARATION: 'bg-amber-100 text-amber-800',
  READY: 'bg-emerald-100 text-emerald-800',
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

  return (
    <>
      <Header title={table.name} subtitle={`Aberta há ${sinceLabel(tab.openedAt)}`} onBack={onBack} />
      <ErrorBox message={error ?? assumeError} />
      <div className="mb-3 flex items-center gap-2 rounded-xl bg-zinc-100 px-3 py-2 text-sm">
        <span className="mr-auto">
          {tab.people ? (
            <>
              <b>{tab.people}</b> {tab.people === 1 ? 'pessoa' : 'pessoas'}
            </>
          ) : (
            'Pessoas não informadas'
          )}
          {table.capacity ? <span className="text-zinc-500"> · mesa de {table.capacity} lugares</span> : null}
        </span>
        <PeopleStepper value={tab.people} disabled={busy === 'people'} onChange={(n) => n && void setPeople(n)} />
      </div>
      <div className="mb-3 flex items-center gap-2 rounded-xl bg-zinc-100 px-3 py-2 text-sm">
        <span className="mr-auto">
          Garçom: <b>{tab.waiterId && tab.waiterId === me ? 'você' : (tab.waiterName ?? 'sem responsável')}</b>
        </span>
        {tab.waiterId !== me && (
          <button className="btn-ghost bg-white py-1.5 text-xs" disabled={busy === 'assume'} onClick={() => void assume()}>
            Assumir mesa
          </button>
        )}
      </div>
      <div className="space-y-3">
        {tab.rounds.map((r) => (
          <article key={r.id} className={`card p-4 ${r.status === 'CANCELLED' ? 'opacity-60' : ''}`}>
            <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
              <b>#{r.number}</b>
              <span className="text-zinc-500">
                {new Date(r.createdAt).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })}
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
                    {i.notes && <span className="block pl-5 font-medium text-amber-700">⚠ {i.notes}</span>}
                  </span>
                  <span className="shrink-0 text-zinc-600">{formatBRL(i.totalCents)}</span>
                </li>
              ))}
            </ul>
            {r.status === 'READY' && (
              <button className="btn mt-3 w-full bg-emerald-600 py-3 text-white" disabled={busy === r.id} onClick={() => void served(r.id)}>
                Levei à mesa (servido)
              </button>
            )}
          </article>
        ))}
      </div>
      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-zinc-200 bg-white/95 p-3 backdrop-blur md:left-64">
        <div className="mx-auto flex max-w-3xl items-center gap-3">
          <div className="mr-auto">
            <div className="text-xs text-zinc-500">{tab.paidCents > 0 ? `Total · ${formatBRL(tab.paidCents)} pago` : 'Consumo'}</div>
            <div className="text-xl font-black">{formatBRL(tab.paidCents > 0 ? tab.remainingCents : tab.subtotalCents)}{tab.paidCents > 0 && <span className="ml-1 text-sm font-medium text-zinc-500">falta</span>}</div>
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
      <Header title={`${table.name} · lançar pedido`} subtitle={table.tab ? `Conta aberta · ${formatBRL(table.tab.subtotalCents)}` : 'Abre a conta da mesa'} onBack={onBack} />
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
        <div className="fixed inset-x-0 bottom-0 z-30 p-3 md:left-64">
          <button className="btn-primary mx-auto flex w-full max-w-3xl justify-between py-4 text-base" onClick={() => setReview(true)}>
            <span>Ver pedido · {count} {count > 1 ? 'itens' : 'item'}</span>
            <span>{formatBRL(total)}</span>
          </button>
        </div>
      )}

      {review && (
        <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/40" onClick={() => setReview(false)}>
          <div className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white p-5" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Conferir pedido">
            <h3 className="mb-3 text-lg font-bold">Conferir e enviar · {table.name}</h3>
            <ul className="mb-4 divide-y divide-zinc-100">
              {cart.map((l) => (
                <li key={l.key} className="flex items-center gap-3 py-3">
                  <div className="min-w-0 flex-1 text-sm">
                    <div className="font-medium">{l.product.name}</div>
                    {lineOptions(l).length > 0 && <div className="text-zinc-500">{lineOptions(l).join(', ')}</div>}
                    {l.notes && <div className="font-medium text-amber-700">⚠ {l.notes}</div>}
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

  async function release(kitchen?: 'FINISH' | 'KEEP') {
    const next = await call(`/cardapio/salao/tabs/${t!.id}/close`, { method: 'POST', body: kitchen ? { kitchen } : {} });
    if (next) onClosed(next.totalCents);
  }

  return (
    <>
      <Header title={`Conta · ${table.name}`} subtitle={`Aberta há ${sinceLabel(t.openedAt)}`} onBack={onBack} />
      <ErrorBox message={loadError} />
      <div className="card mb-4 p-4">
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

      <div className="card mb-4 p-4">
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
                <button
                  className="rounded-full px-2 py-1 text-zinc-400 hover:bg-red-50 hover:text-red-600"
                  disabled={busy}
                  onClick={() => void call(`/cardapio/salao/tabs/${t.id}/payments/${p.id}`, { method: 'DELETE' })}
                  aria-label={`Estornar pagamento ${i + 1}`}
                  title="Estornar (lançado errado)"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {remaining > 0 && (
        <div className="card mb-4 space-y-3 p-4">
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
                className={`rounded-2xl border px-2 py-3 text-sm font-semibold transition ${method === m.method ? 'border-[var(--brand)] bg-orange-50 text-[var(--brand)]' : 'border-zinc-200 bg-white'}`}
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
      {remaining < 0 && <p className="mb-3 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">Pagaram {formatBRL(-remaining)} a mais (um item foi cancelado ou a taxa foi tirada). Estorne um pagamento para acertar.</p>}
      {inKitchen.length > 0 && remaining === 0 ? (
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <button className="btn w-full bg-emerald-600 py-4 text-base text-white" disabled={busy} onClick={() => void release('KEEP')}>
            Liberar mesa · cozinha termina
          </button>
          <button className="btn-ghost w-full py-4 text-base" disabled={busy} onClick={() => void release('FINISH')}>
            Liberar e finalizar tudo
          </button>
        </div>
      ) : (
        <button className="btn mt-2 w-full bg-emerald-600 py-4 text-base text-white" disabled={busy || remaining !== 0} onClick={() => void release()}>
          {remaining > 0 ? `Falta ${formatBRL(remaining)} para liberar a mesa` : remaining < 0 ? 'Acerte os pagamentos para liberar' : 'Conta quitada · liberar mesa'}
        </button>
      )}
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
