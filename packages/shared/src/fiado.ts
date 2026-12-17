/**
 * Fiado (venda a prazo no balcão): cada venda fiada vira uma dívida do cliente com vencimento.
 * O pagamento (parcial ou total) abate primeiro a dívida que vence antes.
 * O caixa e as contas a receber mostram só o que o cliente pagou de fato; o resto fica em aberto.
 */

export interface FiadoChargeLike {
  id: string;
  amountCents: number;
  paidCents: number;
  /** AAAA-MM-DD */
  dueDate: string;
  createdAt?: string | Date;
}

export class FiadoError extends Error {}

export const FIADO_DEFAULT_DAYS = 30;

export const fiadoOpenCents = (c: FiadoChargeLike) => Math.max(0, c.amountCents - c.paidCents);

/** Abate o pagamento nas dívidas, da que vence antes para a mais nova. Não aceita pagar mais que o saldo. */
export function allocateFiadoPayment(charges: FiadoChargeLike[], amountCents: number): { chargeId: string; amountCents: number }[] {
  if (!Number.isInteger(amountCents) || amountCents <= 0) throw new FiadoError('Informe o valor recebido.');
  const open = charges
    .filter((c) => fiadoOpenCents(c) > 0)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || a.id.localeCompare(b.id));
  const balance = open.reduce((s, c) => s + fiadoOpenCents(c), 0);
  if (amountCents > balance) {
    throw new FiadoError(`O valor passa do saldo em aberto (R$ ${(balance / 100).toFixed(2).replace('.', ',')}).`);
  }
  const out: { chargeId: string; amountCents: number }[] = [];
  let left = amountCents;
  for (const c of open) {
    if (left <= 0) break;
    const take = Math.min(left, fiadoOpenCents(c));
    out.push({ chargeId: c.id, amountCents: take });
    left -= take;
  }
  return out;
}

/** Resumo do cliente: saldo em aberto, quanto já venceu e a dívida mais antiga. */
export function fiadoBalance(charges: FiadoChargeLike[], today: string) {
  const open = charges.filter((c) => fiadoOpenCents(c) > 0);
  return {
    openCents: open.reduce((s, c) => s + fiadoOpenCents(c), 0),
    overdueCents: open.filter((c) => c.dueDate < today).reduce((s, c) => s + fiadoOpenCents(c), 0),
    nextDue: open.map((c) => c.dueDate).sort()[0] ?? null,
  };
}

/** Confere o limite do cliente antes de vender fiado. null = sem limite. */
export function checkFiadoLimit(openCents: number, newCents: number, limitCents: number | null | undefined) {
  if (limitCents == null) return;
  if (openCents + newCents > limitCents) {
    const brl = (c: number) => `R$ ${(c / 100).toFixed(2).replace('.', ',')}`;
    throw new FiadoError(`Passa do limite do fiado deste cliente (${brl(limitCents)}). Em aberto: ${brl(openCents)}.`);
  }
}

/** Soma dias a uma data AAAA-MM-DD (vencimento padrão do fiado). */
export function addDaysToDay(day: string, days: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Linha da lista de clientes com fiado. */
export interface FiadoCustomerRow {
  customerId: string;
  name: string;
  phone: string;
  openCents: number;
  overdueCents: number;
  nextDue: string | null;
  creditLimitCents: number | null;
  lastPaymentAt: string | null;
}

export interface FiadoChargeView {
  id: string;
  orderId: string;
  orderNumber: number;
  createdAt: string;
  dueDate: string;
  amountCents: number;
  paidCents: number;
  status: 'OPEN' | 'PAID' | 'CANCELLED';
  overdue: boolean;
}

export interface FiadoPaymentView {
  id: string;
  createdAt: string;
  amountCents: number;
  methodLabel: string;
  userName: string | null;
  note: string | null;
  /** Pedidos abatidos por este pagamento. */
  orders: { orderNumber: number; amountCents: number }[];
}

export interface FiadoCustomerDetail extends FiadoCustomerRow {
  charges: FiadoChargeView[];
  payments: FiadoPaymentView[];
}
