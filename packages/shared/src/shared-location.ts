/**
 * Localização que o cliente manda pelo WhatsApp ("Enviar localização" ou link do Google Maps).
 * Aceita o link inteiro, só as coordenadas ("-15.60, -56.09") ou geo:. Link curto
 * (maps.app.goo.gl, goo.gl/maps) precisa ser aberto pelo servidor para achar o ponto.
 */
import type { GeoPoint } from './delivery-distance';

export type ParsedLocation = { kind: 'POINT'; point: GeoPoint } | { kind: 'SHORT_LINK'; url: string } | { kind: 'NONE' };

/** Hosts de link curto do Google Maps que o servidor pode abrir (nunca outro). */
export const SHORT_LINK_HOSTS = ['maps.app.goo.gl', 'goo.gl'];
/** Hosts que o link curto pode visitar até chegar ao ponto. */
export const MAPS_HOSTS = [...SHORT_LINK_HOSTS, 'maps.google.com', 'www.google.com', 'google.com', 'www.google.com.br', 'google.com.br', 'consent.google.com'];

const NUM = String.raw`(-?\d{1,3}(?:\.\d+)?)`;
const PAIR = new RegExp(String.raw`^\s*${NUM}\s*,\s*${NUM}\s*$`);

function point(lat: number, lng: number): GeoPoint | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (lat === 0 && lng === 0) return null;
  return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
}

function pair(text: string): GeoPoint | null {
  const m = text.replace(/\+/g, ' ').match(PAIR);
  return m ? point(Number(m[1]), Number(m[2])) : null;
}

/** Acha o ponto num texto ou link do Google Maps. */
export function parseSharedLocation(raw: string): ParsedLocation {
  const text = (raw ?? '').trim().slice(0, 2000);
  if (!text) return { kind: 'NONE' };
  const direct = pair(text);
  if (direct) return { kind: 'POINT', point: direct };
  const geo = text.match(/geo:\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/i);
  if (geo) {
    const p = point(Number(geo[1]), Number(geo[2]));
    if (p) return { kind: 'POINT', point: p };
  }
  const urlMatch = text.match(/https?:\/\/[^\s<>"]+/i);
  if (!urlMatch) return { kind: 'NONE' };
  let url: URL;
  try {
    url = new URL(urlMatch[0]);
  } catch {
    return { kind: 'NONE' };
  }
  const found = pointInUrl(url);
  if (found) return { kind: 'POINT', point: found };
  const host = url.hostname.toLowerCase();
  if (SHORT_LINK_HOSTS.includes(host) && (host !== 'goo.gl' || url.pathname.startsWith('/maps'))) return { kind: 'SHORT_LINK', url: url.toString() };
  return { kind: 'NONE' };
}

/** Coordenadas dentro de um link do Google Maps (q=, query=, ll=, destination=, @lat,lng, !3d!4d, /search/lat,lng). */
export function pointInUrl(url: URL): GeoPoint | null {
  for (const key of ['q', 'query', 'll', 'destination', 'daddr', 'center', 'sll']) {
    const v = url.searchParams.get(key);
    const p = v ? pair(v.replace(/^loc:/i, '')) : null;
    if (p) return p;
  }
  const path = decodeURIComponent(url.pathname);
  const d34 = (path + url.search).match(/!3d(-?\d{1,3}\.\d+)!4d(-?\d{1,3}\.\d+)/);
  if (d34) return point(Number(d34[1]), Number(d34[2]));
  const at = path.match(/@(-?\d{1,3}\.\d+),(-?\d{1,3}\.\d+)/);
  if (at) return point(Number(at[1]), Number(at[2]));
  const segment = path.match(/\/(?:search|place|dir\/[^/]*)\/\s*(-?\d{1,3}\.\d+)\s*,\s*\+?(-?\d{1,3}\.\d+)/);
  if (segment) return point(Number(segment[1]), Number(segment[2]));
  return null;
}
