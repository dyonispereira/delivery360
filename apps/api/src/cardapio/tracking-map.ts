import type { OrderStatus } from '@prisma/client';

export interface TrackingPoint {
  lat: number;
  lng: number;
}

/** Etapas em que o mapa aparece no acompanhamento da entrega (antes da saída mostra só loja e casa). */
const MAP_STATUSES: OrderStatus[] = ['PAID', 'IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY'];

/** Sinal do motoboy mais velho que isso não aparece (ele pode ter perdido a conexão). */
export const COURIER_SIGNAL_MAX_AGE_MS = 3 * 60 * 1000;

const valid = (lat: number | null | undefined, lng: number | null | undefined): TrackingPoint | null =>
  typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)
    ? { lat, lng }
    : null;

/** Posição ao vivo do motoboy: só com o pedido a caminho e com sinal recente. */
export function liveCourierLocation(
  status: OrderStatus,
  courier: { lastLat: number | null; lastLng: number | null; lastLocationAt: Date | null } | null | undefined,
  now = new Date(),
): (TrackingPoint & { at: Date }) | null {
  if (status !== 'OUT_FOR_DELIVERY' || !courier?.lastLocationAt) return null;
  const point = valid(courier.lastLat, courier.lastLng);
  if (!point || now.getTime() - courier.lastLocationAt.getTime() > COURIER_SIGNAL_MAX_AGE_MS) return null;
  return { ...point, at: courier.lastLocationAt };
}

/**
 * Pontos do mapa na página do pedido: a loja, o endereço de entrega e, a caminho, o motoboy.
 * Só para entrega e só até entregar. O endereço é do próprio cliente (só quem tem o código do pedido vê).
 */
export function trackingMap(input: {
  type: string;
  status: OrderStatus;
  store: { storeLat: number | null; storeLng: number | null } | null | undefined;
  destinationLat: number | null;
  destinationLng: number | null;
}): { store: TrackingPoint | null; destination: TrackingPoint | null } | null {
  if (input.type !== 'DELIVERY' || !MAP_STATUSES.includes(input.status)) return null;
  const store = valid(input.store?.storeLat, input.store?.storeLng);
  const destination = valid(input.destinationLat, input.destinationLng);
  if (!store && !destination && input.status !== 'OUT_FOR_DELIVERY') return null;
  return { store, destination };
}
