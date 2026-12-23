/**
 * Carteira do motoboy: quanto ele ganhou (entregas, acréscimos e gorjetas) e o saldo com a loja.
 * Regras puras. O saldo é o mesmo do acerto (courier-settlement.ts); aqui ficam os ganhos por período.
 */
import { addDaysToDay } from './fiado';
import type { SettlementPayout, SettlementTotals } from './courier-settlement';

/** Gorjeta em dinheiro que o próprio motoboy anota (só para o controle dele; fica fora do acerto). */
export const CASH_TIP_MIN_CENTS = 50;
export const CASH_TIP_MAX_CENTS = 20_000;
/** Até quantos dias depois da entrega dá para anotar. */
export const CASH_TIP_DAYS = 7;

/**
 * Situação do valor da entrega:
 * - PAID: a loja já pagou (no acerto ou em Contas a pagar);
 * - OPEN: entra no próximo acerto;
 * - OUTSIDE: ainda não foi pago e é de antes do acerto existir (a loja paga por Contas a pagar).
 */
export type WalletFeeState = 'PAID' | 'OPEN' | 'OUTSIDE';

export interface WalletDelivery {
  orderId: string;
  number: number;
  zone: string | null;
  /** Hora da entrega e o dia dela no fuso da loja (AAAA-MM-DD). */
  at: string;
  day: string;
  /** Valor da entrega, já com o acréscimo. */
  feeCents: number;
  bonusCents: number;
  feeState: WalletFeeState;
  /** Gorjeta no Pix: a loja recebe e repassa. */
  tipPixCents: number;
  tipPixPaid: boolean;
  /** Gorjeta em dinheiro anotada pelo motoboy. */
  tipCashCents: number;
  /** O cliente pagou o pedido em dinheiro. */
  paidInCash: boolean;
  /** Finalizada pela loja no painel (o motoboy não confirmou no app). */
  byStore: boolean;
}

export interface WalletSum {
  deliveries: number;
  feesCents: number;
  tipsPixCents: number;
  tipsPixCount: number;
  tipsCashCents: number;
  tipsCashCount: number;
  totalCents: number;
  /** Do total, o que a loja ainda paga no acerto. */
  openCents: number;
  /** Do total, o que a loja ainda deve de antes do acerto existir. */
  outsideCents: number;
}

export function walletSum(items: WalletDelivery[]): WalletSum {
  const s: WalletSum = { deliveries: 0, feesCents: 0, tipsPixCents: 0, tipsPixCount: 0, tipsCashCents: 0, tipsCashCount: 0, totalCents: 0, openCents: 0, outsideCents: 0 };
  for (const d of items) {
    s.deliveries += 1;
    s.feesCents += d.feeCents;
    s.tipsPixCents += d.tipPixCents;
    s.tipsCashCents += d.tipCashCents;
    if (d.tipPixCents > 0) s.tipsPixCount += 1;
    if (d.tipCashCents > 0) s.tipsCashCount += 1;
    if (d.feeState === 'OPEN') s.openCents += d.feeCents;
    if (d.feeState === 'OUTSIDE') s.outsideCents += d.feeCents;
    if (!d.tipPixPaid) s.openCents += d.tipPixCents;
  }
  s.totalCents = s.feesCents + s.tipsPixCents + s.tipsCashCents;
  return s;
}

export const WALLET_PERIODS = ['dia', 'semana', 'mes'] as const;
export type WalletPeriod = (typeof WALLET_PERIODS)[number];

/** Primeiro e último dia do período que contém `today`. A semana vai de segunda a domingo. */
export function walletRange(period: WalletPeriod, today: string): { from: string; to: string } {
  if (period === 'dia') return { from: today, to: today };
  if (period === 'semana') {
    const from = addDaysToDay(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
    return { from, to: addDaysToDay(from, 6) };
  }
  const [y, m] = today.split('-').map(Number);
  return { from: `${today.slice(0, 7)}-01`, to: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) };
}

export interface WalletDay {
  day: string;
  deliveries: number;
  totalCents: number;
}

export interface WalletPeriodView extends WalletSum {
  from: string;
  to: string;
  /** Todos os dias do período, inclusive os sem entrega e os que ainda não chegaram. */
  days: WalletDay[];
}

export function walletPeriod(period: WalletPeriod, today: string, items: WalletDelivery[]): WalletPeriodView {
  const { from, to } = walletRange(period, today);
  const mine = items.filter((d) => d.day >= from && d.day <= to);
  const days: WalletDay[] = [];
  for (let day = from; day <= to; day = addDaysToDay(day, 1)) {
    const s = walletSum(mine.filter((d) => d.day === day));
    days.push({ day, deliveries: s.deliveries, totalCents: s.totalCents });
  }
  return { from, to, ...walletSum(mine), days };
}

/** Saldo com a loja: igual ao que ela vê em Entregas > Acerto. */
export interface WalletBalance extends SettlementTotals {
  since: string;
  /** Entregas que a loja ainda deve (já paga em Contas a pagar não conta). */
  deliveries: number;
  bonusCents: number;
  tipsCount: number;
  /** Quantos pedidos foram pagos em dinheiro e ainda estão com ele. */
  cashOrders: number;
}

export interface WalletSettlement extends SettlementTotals {
  id: string;
  createdAt: string;
  deliveries: number;
  payout: SettlementPayout | null;
  userName: string | null;
}

export interface CourierWallet {
  today: string;
  balance: WalletBalance;
  periods: Record<WalletPeriod, WalletPeriodView>;
  /** Do mais novo para o mais antigo. */
  settlements: WalletSettlement[];
  /** Entregas em que ainda dá para anotar gorjeta em dinheiro. */
  tippable: { orderId: string; number: number; zone: string | null; at: string; tipCashCents: number }[];
}

export interface WalletReceipt extends WalletSettlement {
  items: { orderId: string; number: number; zone: string | null; at: string | null; feeCents: number; cashCents: number; tipCents: number }[];
  /** Gorjetas de pedidos que não estão neste acerto (o cliente deu depois). */
  otherTips: { number: number; amountCents: number }[];
}

export interface WalletDayView extends WalletSum {
  day: string;
  items: WalletDelivery[];
}
