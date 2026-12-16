import type { OrderStatus, OrderType } from '@prisma/client';

/** Começo da anotação que a reativação deixa na linha do tempo (também serve para saber se já foi reativado). */
export const REACTIVATED_NOTE = 'Pedido reativado';

/** Até quantas horas depois do cancelamento o pedido ainda pode voltar. */
export const REACTIVATE_WINDOW_HOURS = 24;

export interface ReactivateInput {
  status: OrderStatus;
  type: OrderType;
  /** Canal do pedido (null ou LOJA = da própria loja). */
  channel: string | null;
  /** Linha do tempo, do mais antigo ao mais novo. */
  history: { status: OrderStatus; createdAt: Date; note: string | null }[];
  /** Algum pagamento online já entrou (ou foi devolvido) neste pedido. */
  paidOnline: boolean;
  now: Date;
}

export type ReactivatePlan = { ok: true; to: OrderStatus } | { ok: false; reason: string };

/**
 * Pedido cancelado por engano volta para a operação.
 * - Só pedidos de entrega ou retirada da própria loja (site, telefone, totem). Balcão, salão e apps ficam de fora.
 * - Pago online não volta: o dinheiro já está marcado para devolver ao cliente; faça um pedido novo.
 * - Volta para a etapa em que estava; quem já estava pronto ou na rua volta como Pronto, sem motoboy,
 *   para ser distribuído de novo no Painel Motoboy.
 * - Uma vez por pedido e até 24 horas depois do cancelamento.
 */
export function reactivationPlan(o: ReactivateInput): ReactivatePlan {
  if (o.status !== 'CANCELLED') return { ok: false, reason: 'Este pedido não está cancelado.' };
  if (o.type !== 'DELIVERY' && o.type !== 'PICKUP') {
    return { ok: false, reason: 'Só pedidos de entrega ou retirada podem ser reativados. No balcão e no salão, lance de novo.' };
  }
  if (o.channel && o.channel !== 'LOJA') return { ok: false, reason: 'Pedido de aplicativo cancelado não volta por aqui: o cancelamento vale no aplicativo.' };
  if (o.paidOnline) return { ok: false, reason: 'Pedido pago online e cancelado: o valor fica para devolver ao cliente. Faça um pedido novo.' };
  if (o.history.some((h) => h.note?.startsWith(REACTIVATED_NOTE))) return { ok: false, reason: 'Este pedido já foi reativado uma vez. Faça um pedido novo.' };
  const cancelIdx = findLastIndex(o.history, (h) => h.status === 'CANCELLED');
  const cancelledAt = cancelIdx >= 0 ? o.history[cancelIdx].createdAt : null;
  if (cancelledAt && o.now.getTime() - cancelledAt.getTime() > REACTIVATE_WINDOW_HOURS * 3_600_000) {
    return { ok: false, reason: `Só dá para reativar até ${REACTIVATE_WINDOW_HOURS} horas depois do cancelamento. Faça um pedido novo.` };
  }
  const before = findLast(o.history.slice(0, cancelIdx >= 0 ? cancelIdx : o.history.length), (h) => h.status !== 'CANCELLED')?.status;
  switch (before) {
    case 'PAID':
    case 'IN_PREPARATION':
      return { ok: true, to: before };
    case 'READY':
    case 'OUT_FOR_DELIVERY':
      return { ok: true, to: 'READY' };
    default:
      return { ok: false, reason: 'O pedido foi cancelado antes de ser pago ou confirmado. Faça um pedido novo.' };
  }
}

function findLastIndex<T>(list: T[], fn: (x: T) => boolean) {
  for (let i = list.length - 1; i >= 0; i--) if (fn(list[i])) return i;
  return -1;
}
function findLast<T>(list: T[], fn: (x: T) => boolean) {
  const i = findLastIndex(list, fn);
  return i >= 0 ? list[i] : undefined;
}
