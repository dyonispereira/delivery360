import type { StoneCharge, StoneOrder } from './stone.client';
import type { PointKind } from './point-rules';

/** Uma passada de cartão já lida, em centavos. */
export interface StonePayment {
  chargeId: string;
  amountCents: number;
  /** null = a Stone não disse (vale a forma escolhida no caixa). */
  kind: PointKind | null;
  brand: string | null;
  installments: number | null;
  nsu: string | null;
  authCode: string | null;
  refund: 'NONE' | 'PARTIAL' | 'FULL';
}

const text = (v: unknown, max = 60) => (typeof v === 'string' || typeof v === 'number') && String(v).trim() ? String(v).trim().slice(0, max) : null;

/** Lê a cobrança. null = não entrou dinheiro (pendente, recusada ou cancelada antes de pagar). */
export function readStoneCharge(c: StoneCharge): StonePayment | null {
  const amountCents = c.paid_amount ?? (c.status === 'paid' ? c.amount : 0) ?? 0;
  if (!c.id || !Number.isInteger(amountCents) || amountCents <= 0) return null;
  if (!['paid', 'overpaid', 'underpaid', 'canceled', 'refunded', 'chargedback'].includes(c.status ?? '')) return null;
  const m = c.metadata ?? {};
  const funding = String(m.account_funding_source ?? c.payment_method ?? '').toLowerCase();
  const back = c.canceled_amount ?? 0;
  const gone = ['canceled', 'refunded', 'chargedback'].includes(c.status!) || back >= amountCents;
  const installments = Number(m.installment_quantity);
  return {
    chargeId: c.id,
    amountCents,
    kind: funding.includes('pix') ? 'PIX' : funding.includes('debit') ? 'DEBIT' : funding.includes('credit') ? 'CREDIT' : null,
    brand: text(m.scheme_name),
    installments: Number.isInteger(installments) && installments > 0 ? installments : null,
    nsu: text(c.code),
    authCode: text(m.authorization_code),
    refund: gone ? 'FULL' : back > 0 ? 'PARTIAL' : 'NONE',
  };
}

export type StoneOutcome = { status: 'PENDING' | 'CANCELLED'; receivedCents: number } | { status: 'PAID'; receivedCents: number };

/**
 * O que aconteceu com o pedido. O dinheiro manda: a situação sai das cobranças, porque o `status` do pedido na Stone
 * só muda quando nós fechamos. Pagamento em partes espera completar o valor ou o pedido ser fechado.
 */
export function stoneOutcome(requestedCents: number, order: Pick<StoneOrder, 'closed'>, payments: StonePayment[]): StoneOutcome {
  const receivedCents = payments.filter((p) => p.refund !== 'FULL').reduce((s, p) => s + p.amountCents, 0);
  if (receivedCents > 0 && (receivedCents >= requestedCents || order.closed === true)) return { status: 'PAID', receivedCents };
  return { status: order.closed === true ? 'CANCELLED' : 'PENDING', receivedCents };
}

/** Nome do pedido na lista da máquina: curto e igual ao que aparece no caixa. */
export const stoneTicket = (chargeId: string) => `Caixa ${String(parseInt(chargeId.slice(0, 8), 16) % 10_000).padStart(4, '0')}`;
