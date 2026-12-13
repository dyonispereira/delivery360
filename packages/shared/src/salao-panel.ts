/**
 * Painel do salão: o que cada mesa precisa agora e há quanto tempo o cliente espera.
 * Regra pura (sem banco): a tela do garçom usa para os sinais, os filtros, a ordem e os números do topo.
 */
import type { SalaoTable } from './salao';

/** Sinais do cartão da mesa. CALL/BILL/READY/PAID pedem ação; KITCHEN só informa. */
export type SalaoSignalKind = 'CALL' | 'BILL' | 'READY' | 'PAID' | 'KITCHEN';

export interface SalaoSignal {
  kind: SalaoSignalKind;
  /** Texto curto do cartão ("Chamou garçom", "Na cozinha · 2 rodadas"). */
  label: string;
  icon: string;
  /** Desde quando espera (ISO). Null = sem horário (só informativo). */
  since: string | null;
}

/** Ordem de urgência: chamou garçom → conta pedida → pronto para servir → paga para liberar. */
export const SALAO_SIGNAL_ORDER: SalaoSignalKind[] = ['CALL', 'BILL', 'READY', 'PAID', 'KITCHEN'];
const ACTION: SalaoSignalKind[] = ['CALL', 'BILL', 'READY', 'PAID'];

export type SalaoFilter = 'all' | 'free' | 'busy' | 'action';
export type SalaoSort = 'number' | 'priority';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Saldo que falta receber (o servidor já somou consumo + taxa; pagamentos parciais descontam). */
export const tableRemainingCents = (t: SalaoTable) => (t.tab ? Math.max(0, t.tab.totalCents - t.tab.paidCents) : 0);

/** Sinais da mesa, do mais urgente para o menos. Vários ao mesmo tempo aparecem juntos. */
export function tableSignals(t: SalaoTable): SalaoSignal[] {
  const out: SalaoSignal[] = [];
  const call = t.calls.find((c) => c.reason === 'WAITER');
  const bill = t.calls.find((c) => c.reason === 'BILL');
  if (call) out.push({ kind: 'CALL', label: 'Chamou garçom', icon: '🙋', since: call.createdAt });
  if (bill) out.push({ kind: 'BILL', label: 'Conta pedida', icon: '🧾', since: bill.createdAt });
  const tab = t.tab;
  if (tab) {
    if (tab.readyCount > 0) {
      out.push({ kind: 'READY', label: tab.readyCount === 1 ? 'Pronto para servir' : `Pronto para servir · ${tab.readyCount} rodadas`, icon: '🍽️', since: tab.readySince ?? tab.openedAt });
    }
    // Conta quitada (paga ou sem consumo) só vira mesa livre depois de liberar.
    if (tab.paidCents >= tab.totalCents) {
      out.push({ kind: 'PAID', label: tab.paidCents > 0 ? 'Paga · liberar mesa' : 'Sem consumo · liberar mesa', icon: '✅', since: tab.lastPaymentAt ?? tab.openedAt });
    }
    if (tab.kitchenCount > 0) out.push({ kind: 'KITCHEN', label: `Na cozinha · ${plural(tab.kitchenCount, 'rodada', 'rodadas')}`, icon: '👨‍🍳', since: null });
  }
  return out;
}

export const needsAction = (t: SalaoTable) => tableSignals(t).some((s) => ACTION.includes(s.kind));

/**
 * Chave de prioridade: [nível, desde]. Nível 0..3 = sinal de ação mais urgente, 4 = em atendimento, 5 = livre.
 * No mesmo nível, quem espera há mais tempo vem antes.
 */
export function tablePriority(t: SalaoTable): { rank: number; since: number } {
  const top = tableSignals(t).find((s) => ACTION.includes(s.kind));
  if (top) return { rank: ACTION.indexOf(top.kind), since: Date.parse(top.since!) };
  if (t.tab) return { rank: 4, since: Date.parse(t.tab.openedAt) };
  return { rank: 5, since: 0 };
}

const byName = (a: SalaoTable, b: SalaoTable) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true, sensitivity: 'base' });

export function sortTables(tables: SalaoTable[], sort: SalaoSort): SalaoTable[] {
  const list = [...tables];
  if (sort === 'number') return list.sort(byName);
  return list.sort((a, b) => {
    const pa = tablePriority(a);
    const pb = tablePriority(b);
    return pa.rank - pb.rank || pa.since - pb.since || byName(a, b);
  });
}

export function matchesFilter(t: SalaoTable, f: SalaoFilter): boolean {
  if (f === 'free') return !t.tab;
  if (f === 'busy') return !!t.tab;
  if (f === 'action') return needsAction(t);
  return true;
}

/** Números do topo, todos sobre a mesma lista de mesas ativas. */
export function salaoSummary(tables: SalaoTable[]) {
  const active = tables.filter((t) => t.active);
  return {
    active: active.length,
    busy: active.filter((t) => t.tab).length,
    toReceiveCents: active.reduce((s, t) => s + tableRemainingCents(t), 0),
    counts: {
      all: active.length,
      free: active.filter((t) => matchesFilter(t, 'free')).length,
      busy: active.filter((t) => matchesFilter(t, 'busy')).length,
      action: active.filter((t) => matchesFilter(t, 'action')).length,
    } as Record<SalaoFilter, number>,
  };
}

/** "agora", "7 min", "1h05". Relógio compartilhado: a tela passa o mesmo `now` para todos os cartões. */
export function elapsedLabel(sinceIso: string, now: number): string {
  const m = Math.max(0, Math.floor((now - Date.parse(sinceIso)) / 60_000));
  if (m < 1) return 'agora';
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
}
