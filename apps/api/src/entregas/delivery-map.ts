export interface MapPoint {
  lat: number;
  lng: number;
}

export const demoCourierPositions: Record<string, MapPoint> = {
  'Wellington Santos': { lat: -22.8313, lng: -43.3246 },
  'Júlia Nascimento': { lat: -22.8372, lng: -43.3093 },
  'Rafael Lima': { lat: -22.8278, lng: -43.3133 },
  'Camila Rocha': { lat: -22.8225, lng: -43.3208 },
};

const demoAddresses: Record<string, MapPoint> = {
  'Rua das Flores|124': { lat: -22.8332, lng: -43.3208 },
  'Rua das Palmeiras|80': { lat: -22.8411, lng: -43.3071 },
  'Rua das Flores|160': { lat: -22.8343, lng: -43.3198 },
  'Rua das Flores|140': { lat: -22.8338, lng: -43.3203 },
};

export function demoDestination(order: { externalId: string | null; addressStreet: string | null; addressNumber: string | null }) {
  if (!order.externalId?.startsWith('fornalha-demo-entregas-v1-')) return null;
  return demoAddresses[[order.addressStreet, order.addressNumber].join('|')] ?? null;
}

export async function roadGeometry(base: string | undefined, from: MapPoint, to: MapPoint): Promise<MapPoint[] | null> {
  if (!base) return null;
  try {
    const coords = [from, to].map(({ lng, lat }) => `${lng.toFixed(5)},${lat.toFixed(5)}`).join(';');
    const url = new URL(`${base.replace(/\/$/, '')}/route/v1/driving/${coords}`);
    url.searchParams.set('geometries', 'geojson');
    url.searchParams.set('overview', 'simplified');
    url.searchParams.set('radiuses', '100;100');
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000), redirect: 'error' });
    if (!response.ok) return null;
    const result = await response.json() as { routes?: { geometry?: { coordinates?: [number, number][] } }[] };
    const points = result.routes?.[0]?.geometry?.coordinates;
    if (!Array.isArray(points) || points.length < 2 || points.length > 10_000) return null;
    const geometry = points.map(([lng, lat]) => ({ lat, lng }));
    return geometry.every(({ lat, lng }) =>
      Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180,
    ) ? geometry : null;
  } catch {
    return null;
  }
}

/** Distância da rota por ruas (metros), pelo mesmo servidor de rotas do mapa. null = sem servidor ou sem rota. */
export async function roadDistance(base: string | undefined, from: MapPoint, to: MapPoint): Promise<number | null> {
  if (!base) return null;
  try {
    const coords = [from, to].map(({ lng, lat }) => `${lng.toFixed(5)},${lat.toFixed(5)}`).join(';');
    const url = new URL(`${base.replace(/\/$/, '')}/route/v1/driving/${coords}`);
    url.searchParams.set('overview', 'false');
    url.searchParams.set('radiuses', '100;100');
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000), redirect: 'error' });
    if (!response.ok) return null;
    const result = await response.json() as { routes?: { distance?: number }[] };
    const meters = result.routes?.[0]?.distance;
    return typeof meters === 'number' && Number.isFinite(meters) && meters >= 0 && meters < 1_000_000 ? Math.round(meters) : null;
  } catch {
    return null;
  }
}
