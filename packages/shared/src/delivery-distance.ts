/**
 * Taxa de entrega por distância (raio): o restaurante cadastra faixas "até X km = R$ Y".
 * A distância é em linha reta entre a loja e o cliente. Acima da última faixa a loja não entrega.
 */

export type DeliveryFeeMode = 'ZONE' | 'DISTANCE';

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface DistanceTier {
  /** Até quantos km vale esta taxa (ex.: 3 = até 3 km). */
  upToKm: number;
  feeCents: number;
}

export const MAX_DISTANCE_TIERS = 20;
export const MAX_DELIVERY_KM = 100;

export function isGeoPoint(p: Partial<GeoPoint> | null | undefined): p is GeoPoint {
  return !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && Math.abs(p.lat!) <= 90 && Math.abs(p.lng!) <= 180;
}

/** Distância em linha reta, em metros (fórmula de haversine). */
export function distanceMeters(a: GeoPoint, b: GeoPoint): number {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))));
}

/**
 * Faixas limpas: só as válidas, em ordem de distância e sem km repetido (fica a primeira).
 * Aceita o que veio do banco (JSON) sem confiar no formato.
 */
export function cleanTiers(raw: unknown): DistanceTier[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<number>();
  return raw
    .map((t) => ({ upToKm: Number((t as DistanceTier)?.upToKm), feeCents: Number((t as DistanceTier)?.feeCents) }))
    .filter((t) => Number.isFinite(t.upToKm) && t.upToKm > 0 && t.upToKm <= MAX_DELIVERY_KM && Number.isInteger(t.feeCents) && t.feeCents >= 0)
    .map((t) => ({ upToKm: Math.round(t.upToKm * 10) / 10, feeCents: t.feeCents }))
    .sort((a, b) => a.upToKm - b.upToKm)
    .filter((t) => (seen.has(t.upToKm) ? false : (seen.add(t.upToKm), true)))
    .slice(0, MAX_DISTANCE_TIERS);
}

/** Maior distância atendida, em km (0 = nenhuma faixa). */
export function maxDeliveryKm(tiers: DistanceTier[]): number {
  return tiers.length ? tiers[tiers.length - 1].upToKm : 0;
}

/** Taxa para a distância: a primeira faixa que cobre. null = fora da área de entrega. */
export function feeForDistance(tiers: DistanceTier[], meters: number): DistanceTier | null {
  if (!Number.isFinite(meters) || meters < 0) return null;
  return cleanTiers(tiers).find((t) => meters <= t.upToKm * 1000) ?? null;
}

/** "2,4 km" ou "800 m", para mostrar ao cliente. */
export function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.max(0, Math.round(meters / 10) * 10)} m`;
  return `${(Math.round(meters / 100) / 10).toFixed(1).replace('.', ',')} km`;
}
