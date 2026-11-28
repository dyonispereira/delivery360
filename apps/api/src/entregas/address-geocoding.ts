import type { MapPoint } from './delivery-map';

export interface DeliveryAddress {
  street: string;
  number: string;
  neighborhood: string | null;
  city: string;
  postalCode: string | null;
}

type SearchHit = { lat?: string; lon?: string; address?: Record<string, string | undefined> };
type Lookup = { kind: 'FOUND'; point: MapPoint } | { kind: 'REVIEW' | 'RETRY' };

const pilotCities = new Set(['cuiaba', 'varzea grande', 'nova mutum', 'lucas do rio verde', 'sorriso', 'sinop']);

function normalized(value = '') {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function streetKey(value?: string) {
  return normalized(value).replace(/^av /, 'avenida ').replace(/^r /, 'rua ').replace(/^rod /, 'rodovia ');
}

function splitCity(value: string) {
  const match = value.trim().match(/^(.*?)\s*(?:[-/,]\s*([A-Z]{2}))?$/i);
  const city = match?.[1].trim() || value.trim();
  const uf = match?.[2]?.toUpperCase() ?? (pilotCities.has(normalized(city)) ? 'MT' : null);
  return { city, uf };
}

export function configuredGeocoder() {
  try {
    const url = new URL(process.env.DELIVERY_GEOCODING_URL ?? '');
    if (!['http:', 'https:'].includes(url.protocol) || url.hostname.toLowerCase().replace(/\.$/, '') === 'nominatim.openstreetmap.org') return null;
    return url;
  } catch {
    return null;
  }
}

function exactHits(hits: SearchHit[], input: DeliveryAddress) {
  const { city, uf } = splitCity(input.city);
  const number = normalized(input.number);
  const postalCode = input.postalCode?.replace(/\D/g, '');
  return hits.flatMap((hit) => {
    const address = hit?.address;
    if (!address || address.country_code?.toLowerCase() !== 'br') return [];
    const names = [address.city, address.town, address.village, address.municipality];
    const stateCode = address['ISO3166-2-lvl4']?.toUpperCase();
    if (!names.some((name) => normalized(name) === normalized(city)) || (uf && stateCode !== `BR-${uf}`)) return [];
    const roads = [address.road, address.pedestrian, address.residential, address.living_street];
    if (!roads.some((road) => streetKey(road) === streetKey(input.street)) || normalized(address.house_number) !== number) return [];
    if (postalCode && address.postcode?.replace(/\D/g, '') !== postalCode) return [];
    if (typeof hit.lat !== 'string' || typeof hit.lon !== 'string' || !hit.lat.trim() || !hit.lon.trim()) return [];
    const point = { lat: Number(hit.lat), lng: Number(hit.lon) };
    if (!Number.isFinite(point.lat) || Math.abs(point.lat) > 90 || !Number.isFinite(point.lng) || Math.abs(point.lng) > 180) return [];
    const neighborhoods = [address.suburb, address.neighbourhood, address.quarter, address.city_district, address.borough];
    return [{
      point,
      hasNeighborhood: neighborhoods.some(Boolean),
      sameNeighborhood: !!input.neighborhood && neighborhoods.some((name) => normalized(name) === normalized(input.neighborhood ?? '')),
    }];
  });
}

export async function geocodeAddress(endpoint: URL, input: DeliveryAddress): Promise<Lookup> {
  if (!input.street.trim() || !input.city.trim() || !/\d/.test(input.number)) return { kind: 'REVIEW' };
  const { city, uf } = splitCity(input.city);
  const url = new URL(endpoint);
  const postcode = input.postalCode?.replace(/^(\d{5})(\d{3})$/, '$1-$2');
  url.searchParams.set('q', [`${input.street}, ${input.number}`, city, uf === 'MT' ? 'Mato Grosso' : uf, postcode].filter(Boolean).join(', '));
  url.searchParams.set('countrycodes', 'br');
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('addressdetails', '1');
  url.searchParams.set('limit', '5');

  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(5_000), redirect: 'error',
      headers: { 'user-agent': 'Delivery360-geocoding/1.0 (+https://github.com/dyonispereira/delivery360)' },
    });
    if (!response.ok) return { kind: 'RETRY' };
    const hits = await response.json() as SearchHit[];
    if (!Array.isArray(hits)) return { kind: 'RETRY' };
    const exact = exactHits(hits, input);
    const preferred = exact.filter((hit) => hit.sameNeighborhood);
    const candidates = preferred.length ? preferred : exact.filter((hit) =>
      !!input.postalCode || !input.neighborhood || !hit.hasNeighborhood,
    );
    const point = candidates[0]?.point;
    if (!point || candidates.some(({ point: other }) =>
      Math.abs(point.lat - other.lat) > 0.0002 || Math.abs(point.lng - other.lng) > 0.0002,
    )) return { kind: 'REVIEW' };
    return { kind: 'FOUND', point };
  } catch {
    return { kind: 'RETRY' };
  }
}
