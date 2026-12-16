/**
 * Bairros de entrega por cidade: cada bairro pertence a uma cidade/UF (vazio = cidade da loja).
 * O atendente e o cliente só veem os bairros da cidade do endereço, e o servidor confere de novo.
 */

const UFS = new Set([
  'ac', 'al', 'ap', 'am', 'ba', 'ce', 'df', 'es', 'go', 'ma', 'mt', 'ms', 'mg', 'pa', 'pb',
  'pr', 'pe', 'pi', 'rj', 'rn', 'rs', 'ro', 'rr', 'sc', 'sp', 'se', 'to',
]);

export interface CityKey {
  /** Nome sem acento, em minúsculas (ex.: "varzea grande"). */
  name: string;
  /** UF em minúsculas, quando informada (ex.: "mt"). */
  uf: string | null;
}

/** "Sinop/MT", "sinop - mt", "Várzea Grande, MT" ou só "Sinop" viram { name, uf }. */
export function cityKey(text: string | null | undefined): CityKey | null {
  const words = (text ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (!words.length) return null;
  const last = words[words.length - 1];
  const uf = words.length > 1 && UFS.has(last) ? last : null;
  const name = (uf ? words.slice(0, -1) : words).join(' ');
  return name ? { name, uf } : null;
}

/** Mesma cidade: o nome igual e, se os dois têm UF, a UF igual. */
export function sameCity(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = cityKey(a);
  const y = cityKey(b);
  if (!x || !y) return false;
  return x.name === y.name && (!x.uf || !y.uf || x.uf === y.uf);
}

export interface CityZone {
  /** Cidade do bairro ("Sinop - MT"). Vazio = cidade da loja. */
  city?: string | null;
}

/** Cidade do bairro: a dele ou, se vazia, a da loja. */
export function zoneCity(zone: CityZone, storeCity: string | null | undefined): string {
  return zone.city?.trim() || storeCity?.trim() || '';
}

/**
 * Bairros da cidade do endereço. Sem cidade digitada vale a cidade da loja.
 * Bairro sem cidade numa loja sem cidade cadastrada aparece sempre (não dá para saber de onde é).
 */
export function zonesForCity<Z extends CityZone>(zones: Z[], city: string | null | undefined, storeCity: string | null | undefined): Z[] {
  const target = city?.trim() || storeCity?.trim() || '';
  if (!cityKey(target)) return zones.filter((z) => !zoneCity(z, storeCity));
  // Bairro sem cidade numa loja sem cidade: não dá para saber a cidade, então aparece.
  return zones.filter((z) => !zoneCity(z, storeCity) || sameCity(zoneCity(z, storeCity), target));
}

/** Cidades atendidas pelos bairros, sem repetir (a da loja primeiro). */
export function zoneCities(zones: CityZone[], storeCity: string | null | undefined): string[] {
  const out: string[] = [];
  const first = storeCity?.trim();
  if (first && zones.some((z) => sameCity(zoneCity(z, storeCity), first))) out.push(first);
  for (const z of zones) {
    const c = zoneCity(z, storeCity);
    if (c && !out.some((o) => sameCity(o, c))) out.push(c);
  }
  return out;
}

/** Como a loja cobra a entrega. BOTH: bairro da lista tem taxa fixa; fora da lista, pela distância. */
export type DeliveryFeeMode = 'ZONE' | 'DISTANCE' | 'BOTH';
export const DELIVERY_FEE_MODES: DeliveryFeeMode[] = ['ZONE', 'DISTANCE', 'BOTH'];
export const usesZones = (mode: string | null | undefined) => mode !== 'DISTANCE';
export const usesDistance = (mode: string | null | undefined) => mode === 'DISTANCE' || mode === 'BOTH';
