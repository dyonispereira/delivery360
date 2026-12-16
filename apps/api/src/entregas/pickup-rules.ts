import type { OrderStatus } from '@prisma/client';

/** Situação de um pedido no momento em que o motoboy toca "Confirmar retirada". */
export type PickupCheck = 'OK' | 'ALREADY' | 'NOT_READY' | 'CANCELLED' | 'GONE';

export interface PickupCandidate {
  status: OrderStatus;
  /** Lote atual do pedido (null = foi tirado do motoboy). */
  batchId: string | null;
  pickedUpAt: Date | null;
  pickedUpCourierId: string | null;
}

/**
 * Regra pura da retirada. Só sai pedido inteiro pronto (cozinha e bar já marcaram pronto),
 * no lote deste motoboy. Repetir o toque devolve o que já foi registrado (ALREADY), sem duplicar.
 */
export function pickupCheck(order: PickupCandidate | null, courierId: string, courierBatchIds: string[]): PickupCheck {
  if (!order) return 'GONE';
  if (order.status === 'CANCELLED') return 'CANCELLED';
  if (order.pickedUpAt && order.pickedUpCourierId === courierId && ['OUT_FOR_DELIVERY', 'COMPLETED'].includes(order.status)) return 'ALREADY';
  if (!order.batchId || !courierBatchIds.includes(order.batchId)) return 'GONE';
  if (order.status === 'READY') return 'OK';
  if (order.status === 'PAID' || order.status === 'IN_PREPARATION') return 'NOT_READY';
  return 'GONE';
}

export const PICKUP_MESSAGES: Record<Exclude<PickupCheck, 'OK' | 'ALREADY'>, string> = {
  NOT_READY: 'ainda não está pronto na cozinha',
  CANCELLED: 'foi cancelado (não leve)',
  GONE: 'não está mais com você',
};
