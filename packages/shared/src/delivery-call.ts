import { distanceMeters, isGeoPoint, type GeoPoint } from './delivery-distance';

/**
 * Chamada de motoboy com aceite (itens 05/06 do PDF), só com os motoboys da própria loja.
 * A loja pede a entrega; o sistema oferece a corrida a um motoboy por vez, do mais perto da loja para o
 * mais longe. Recusou ou não respondeu no prazo: vai para o próximo. Até 5 min só os de perto (enquanto
 * houver); depois amplia para todos. Com 10 min sem aceite, a corrida vai para a pendência, onde a loja
 * pode dar um acréscimo e reenviar (os prazos recomeçam no reenvio).
 */
export const CALL_NEAR_MS = 5 * 60_000;
export const CALL_PENDING_MS = 10 * 60_000;
/** Quanto tempo cada motoboy tem para aceitar ou recusar. */
export const CALL_OFFER_MS = 45_000;
/** "Perto da loja": até 3 km em linha reta. */
export const CALL_NEAR_METERS = 3_000;
/** Localização do celular mais velha que isso = motoboy fora do mapa (não recebe chamada). */
export const COURIER_LOCATION_FRESH_MS = 3 * 60_000;
/** App fechado: quem ligou os avisos no celular e abriu o app nas últimas 4 h ainda pode ser chamado, depois dos que estão no mapa. */
export const COURIER_PUSH_REACH_MS = 4 * 3600_000;
/** Com o app fechado o motoboy precisa ver o aviso, desbloquear e abrir: ganha mais tempo para responder. */
export const CALL_OFFER_PUSH_MS = 90_000;

export type CallStatus = 'OPEN' | 'ACCEPTED' | 'PENDING' | 'CANCELLED';
export type OfferResponse = 'ACCEPTED' | 'REFUSED' | 'EXPIRED' | 'CLOSED';
export type CallPhase = 'NEAR' | 'WIDE' | 'PENDING';

export const CALL_STATUS_LABELS: Record<CallStatus, string> = {
  OPEN: 'Chamando motoboy',
  ACCEPTED: 'Aceita',
  PENDING: 'Pendente (ninguém aceitou)',
  CANCELLED: 'Cancelada',
};

/** Fase da chamada pelo tempo desde a solicitação (ou desde o último reenvio). */
export function callPhase(ageMs: number): CallPhase {
  return ageMs >= CALL_PENDING_MS ? 'PENDING' : ageMs >= CALL_NEAR_MS ? 'WIDE' : 'NEAR';
}

export interface CallCourier {
  id: string;
  active: boolean;
  /** Ligou "Disponível para chamadas" no app. */
  available: boolean;
  lat: number | null;
  lng: number | null;
  locationAt: Date | string | null;
  /** Já está com outra corrida (lote atribuído ou na rua) ou com outra oferta tocando. */
  busy: boolean;
  /** Ligou os avisos no celular (recebe a chamada com o app fechado). */
  push?: boolean;
}

/** Pode receber chamada: ativo, disponível no app, sem outra corrida e com a localização recente. */
export function courierCanReceive(c: CallCourier, now: Date): boolean {
  if (!c.active || !c.available || c.busy || c.lat == null || c.lng == null || !c.locationAt) return false;
  return now.getTime() - new Date(c.locationAt).getTime() <= COURIER_LOCATION_FRESH_MS;
}

/** App fechado, mas alcançável pelo aviso no celular: disponível, livre e visto no app nas últimas 4 h. */
export function courierReachableByPush(c: CallCourier, now: Date): boolean {
  if (!c.active || !c.available || c.busy || !c.push || !c.locationAt) return false;
  return now.getTime() - new Date(c.locationAt).getTime() <= COURIER_PUSH_REACH_MS;
}

/**
 * Próximo motoboy a receber a oferta. `tried` = quem já recebeu nesta rodada (recusou, deixou passar ou aceitou).
 * Antes de 5 min, só os de perto; se não sobrar ninguém de perto, já vai para os de longe. Sem ninguém no mapa,
 * chama quem está com o app fechado e os avisos ligados (`closedApp`), do visto há menos tempo para o mais antigo.
 */
export function nextCallCourier(input: { ageMs: number; store: GeoPoint | null; couriers: CallCourier[]; tried: Iterable<string>; now: Date; nearMeters?: number }): { courierId: string; distanceM: number | null; closedApp: boolean } | null {
  const phase = callPhase(input.ageMs);
  if (phase === 'PENDING') return null;
  const tried = new Set(input.tried);
  const near = input.nearMeters ?? CALL_NEAR_METERS;
  const ranked = input.couriers
    .filter((c) => !tried.has(c.id) && courierCanReceive(c, input.now))
    .map((c) => ({ courierId: c.id, distanceM: isGeoPoint(input.store) ? Math.round(distanceMeters(input.store, { lat: c.lat!, lng: c.lng! })) : null, closedApp: false }))
    .sort((a, b) => (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity) || a.courierId.localeCompare(b.courierId));
  if (!ranked.length) {
    // A última posição pode estar velha: não vale como distância.
    const closed = input.couriers
      .filter((c) => !tried.has(c.id) && courierReachableByPush(c, input.now))
      .sort((a, b) => new Date(b.locationAt!).getTime() - new Date(a.locationAt!).getTime() || a.id.localeCompare(b.id));
    return closed.length ? { courierId: closed[0].id, distanceM: null, closedApp: true } : null;
  }
  const nearOnes = ranked.filter((r) => r.distanceM != null && r.distanceM <= near);
  if (phase === 'NEAR' && nearOnes.length) return nearOnes[0];
  return ranked[0];
}

/** Divide o acréscimo entre os pedidos da corrida (o primeiro leva os centavos que sobram). */
export function splitBonus(bonusCents: number, orders: number): number[] {
  const n = Math.max(1, orders);
  const base = Math.floor(bonusCents / n);
  return Array.from({ length: n }, (_, i) => base + (i === 0 ? bonusCents - base * n : 0));
}

// ---------- Ordem das entregas (item 07) ----------

/** Motivos para finalizar fora da ordem sugerida pelo GPS. */
export const OUT_OF_ORDER_REASONS = [
  { code: 'CLIENTE_PEDIU', label: 'O cliente pediu para entregar antes' },
  { code: 'CAMINHO', label: 'Estava no caminho' },
  { code: 'TRANSITO', label: 'Trânsito ou rua bloqueada' },
  { code: 'ENDERECO_PROXIMO', label: 'Endereços muito perto um do outro' },
  { code: 'OUTRO', label: 'Outro motivo' },
] as const;
export type OutOfOrderReason = (typeof OUT_OF_ORDER_REASONS)[number]['code'];
export const OUT_OF_ORDER_CODES = OUT_OF_ORDER_REASONS.map((r) => r.code) as OutOfOrderReason[];
export const OUT_OF_ORDER_LABELS = Object.fromEntries(OUT_OF_ORDER_REASONS.map((r) => [r.code, r.label])) as Record<OutOfOrderReason, string>;

/**
 * Ordem sugerida das entregas em rota: da mais perto para a mais longe a partir da posição do motoboy,
 * cada próxima a partir da anterior (vizinho mais próximo). Pedido sem coordenada vai para o fim.
 */
export function gpsDeliveryOrder<T extends { id: string; lat: number | null; lng: number | null }>(from: GeoPoint | null, orders: T[]): T[] {
  const withPos = orders.filter((o) => o.lat != null && o.lng != null);
  const without = orders.filter((o) => o.lat == null || o.lng == null);
  if (!isGeoPoint(from) || withPos.length < 2) return [...withPos, ...without];
  const out: T[] = [];
  let here: GeoPoint = from;
  const left = [...withPos];
  while (left.length) {
    left.sort((a, b) => distanceMeters(here, { lat: a.lat!, lng: a.lng! }) - distanceMeters(here, { lat: b.lat!, lng: b.lng! }) || a.id.localeCompare(b.id));
    const next = left.shift()!;
    out.push(next);
    here = { lat: next.lat!, lng: next.lng! };
  }
  return [...out, ...without];
}
