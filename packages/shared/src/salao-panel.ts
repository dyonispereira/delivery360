/**
 * Painel do salão: o que cada mesa precisa agora e há quanto tempo o cliente espera.
 * Regra pura (sem banco): a tela do garçom usa para os sinais, os filtros, a ordem e os números do topo.
 */
import type { SalaoTable } from './salao';

/**
 * Sinais do cartão da mesa. READY/PAID/STALE pedem ação; KITCHEN só informa.
 * Sem "chamou garçom" nem "conta pedida": o cliente pede ao garçom, que passa na mesa e toca em Fechar conta.
 * READY só aparece depois que a cozinha marca a rodada como pronta.
 * STALE = mesa esquecida: aberta há horas demais para ainda ter cliente sentado.
 */
export type SalaoSignalKind = 'READY' | 'PAID' | 'STALE' | 'KITCHEN';

/** Mesa aberta há este tempo (ou mais) aparece como esquecida. */
export const SALAO_STALE_HOURS = 12;
export const isStaleTab = (openedAt: string, now: number) => now - Date.parse(openedAt) >= SALAO_STALE_HOURS * 3_600_000;

export interface SalaoSignal {
  kind: SalaoSignalKind;
  /** Texto curto do cartão ("Chamou garçom", "Na cozinha · 2 rodadas"). */
  label: string;
  icon: string;
  /** Desde quando espera (ISO). Null = sem horário (só informativo). */
  since: string | null;
}

/** Ordem de urgência: pronto para servir → paga para liberar → esquecida aberta. */
export const SALAO_SIGNAL_ORDER: SalaoSignalKind[] = ['READY', 'PAID', 'STALE', 'KITCHEN'];
const ACTION: SalaoSignalKind[] = ['READY', 'PAID', 'STALE'];

export type SalaoFilter = 'all' | 'free' | 'busy' | 'action';
export type SalaoSort = 'number' | 'priority';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Saldo que falta receber (o servidor já somou consumo + taxa; pagamentos parciais descontam). */
export const tableRemainingCents = (t: SalaoTable) => (t.tab ? Math.max(0, t.tab.totalCents - t.tab.paidCents) : 0);

/** Sinais da mesa, do mais urgente para o menos. Vários ao mesmo tempo aparecem juntos. */
export function tableSignals(t: SalaoTable, now: number): SalaoSignal[] {
  const out: SalaoSignal[] = [];
  const tab = t.tab;
  if (tab) {
    if (tab.readyCount > 0) {
      out.push({ kind: 'READY', label: tab.readyCount === 1 ? 'Pronto para servir' : `Pronto para servir · ${tab.readyCount} rodadas`, icon: '🍽️', since: tab.readySince ?? tab.openedAt });
    }
    // Conta quitada (paga ou sem consumo) só vira mesa livre depois de liberar.
    if (tab.paidCents >= tab.totalCents) {
      out.push({ kind: 'PAID', label: tab.paidCents > 0 ? 'Paga · liberar mesa' : 'Sem consumo · liberar mesa', icon: '✅', since: tab.lastPaymentAt ?? tab.openedAt });
    } else if (isStaleTab(tab.openedAt, now)) {
      out.push({ kind: 'STALE', label: 'Mesa esquecida aberta', icon: '⏰', since: tab.openedAt });
    }
    if (tab.kitchenCount > 0) out.push({ kind: 'KITCHEN', label: `Na cozinha · ${plural(tab.kitchenCount, 'rodada', 'rodadas')}`, icon: '👨‍🍳', since: null });
  }
  return out;
}

export const needsAction = (t: SalaoTable, now: number) => tableSignals(t, now).some((s) => ACTION.includes(s.kind));

/** Situação da mesa, que define a cor: livre, em atendimento, pronto para servir ou paga. */
export type SalaoTableState = 'free' | 'busy' | 'ready' | 'paid';

export function tableState(tab: { ready: boolean; paidCents: number; totalCents: number } | null): SalaoTableState {
  if (!tab) return 'free';
  if (tab.ready) return 'ready';
  return tab.paidCents >= tab.totalCents ? 'paid' : 'busy';
}

/**
 * Chave de prioridade: [nível, desde]. Nível 0..2 = sinal de ação mais urgente, 3 = em atendimento, 4 = livre.
 * No mesmo nível, quem espera há mais tempo vem antes.
 */
export function tablePriority(t: SalaoTable, now: number): { rank: number; since: number } {
  const top = tableSignals(t, now).find((s) => ACTION.includes(s.kind));
  if (top) return { rank: ACTION.indexOf(top.kind), since: Date.parse(top.since!) };
  if (t.tab) return { rank: 3, since: Date.parse(t.tab.openedAt) };
  return { rank: 4, since: 0 };
}

const byName = (a: SalaoTable, b: SalaoTable) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true, sensitivity: 'base' });

export function sortTables(tables: SalaoTable[], sort: SalaoSort, now: number): SalaoTable[] {
  const list = [...tables];
  if (sort === 'number') return list.sort(byName);
  return list.sort((a, b) => {
    const pa = tablePriority(a, now);
    const pb = tablePriority(b, now);
    return pa.rank - pb.rank || pa.since - pb.since || byName(a, b);
  });
}

export function matchesFilter(t: SalaoTable, f: SalaoFilter, now: number): boolean {
  if (f === 'free') return !t.tab;
  if (f === 'busy') return !!t.tab;
  if (f === 'action') return needsAction(t, now);
  return true;
}

/** Números do topo, todos sobre a mesma lista de mesas ativas. */
export function salaoSummary(tables: SalaoTable[], now: number) {
  const active = tables.filter((t) => t.active);
  return {
    active: active.length,
    busy: active.filter((t) => t.tab).length,
    toReceiveCents: active.reduce((s, t) => s + tableRemainingCents(t), 0),
    counts: {
      all: active.length,
      free: active.filter((t) => matchesFilter(t, 'free', now)).length,
      busy: active.filter((t) => matchesFilter(t, 'busy', now)).length,
      action: active.filter((t) => matchesFilter(t, 'action', now)).length,
    } as Record<SalaoFilter, number>,
  };
}

/** "agora", "7 min", "1h05", "3 dias". Relógio compartilhado: a tela passa o mesmo `now` para todos os cartões. */
export function elapsedLabel(sinceIso: string, now: number): string {
  const m = Math.max(0, Math.floor((now - Date.parse(sinceIso)) / 60_000));
  if (m < 1) return 'agora';
  if (m >= 1440) return plural(Math.floor(m / 1440), 'dia', 'dias');
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
}
