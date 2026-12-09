/**
 * Produção por estação (cozinha e bar).
 *
 * O dono escolhe se toda a produção vai para a cozinha (padrão) ou se separa cozinha e bar.
 * No modo separado, a estação de cada item segue esta ordem:
 *   modo da loja → regra do produto → regra da categoria → cozinha.
 * O caixa, o garçom e o cliente continuam com um pedido só; a divisão vale só para preparo e comandas.
 */

export const PRODUCTION_STATIONS = ['KITCHEN', 'BAR'] as const;
export type ProductionStation = (typeof PRODUCTION_STATIONS)[number];

export const PRODUCTION_MODES = ['KITCHEN_ONLY', 'SPLIT'] as const;
export type ProductionMode = (typeof PRODUCTION_MODES)[number];

/** Por onde a estação recebe os pedidos: tela (monitor), impressora ou as duas. */
export const STATION_OUTPUTS = ['MONITOR', 'PRINTER', 'BOTH'] as const;
export type StationOutput = (typeof STATION_OUTPUTS)[number];

export const STATION_LABELS: Record<ProductionStation, string> = { KITCHEN: 'Cozinha', BAR: 'Bar' };
export const PRODUCTION_MODE_LABELS: Record<ProductionMode, string> = {
  KITCHEN_ONLY: 'Tudo para a cozinha',
  SPLIT: 'Separar cozinha e bar',
};
export const STATION_OUTPUT_LABELS: Record<StationOutput, string> = { MONITOR: 'Só monitor', PRINTER: 'Só impressora', BOTH: 'Monitor e impressora' };

export function isStation(v: unknown): v is ProductionStation {
  return v === 'KITCHEN' || v === 'BAR';
}

/** Regra explícita do produto (vale mais) ou da categoria. Sem regra = null. */
export function explicitStation(productStation?: string | null, categoryStation?: string | null): ProductionStation | null {
  if (isStation(productStation)) return productStation;
  if (isStation(categoryStation)) return categoryStation;
  return null;
}

/** Estação de um item principal. Modo "tudo para a cozinha" ou item sem produto (app externo sem correspondência) = cozinha. */
export function resolveStation(
  mode: ProductionMode | string | null | undefined,
  product: { station?: string | null; categoryStation?: string | null } | null | undefined,
): ProductionStation {
  if (mode !== 'SPLIT' || !product) return 'KITCHEN';
  return explicitStation(product.station, product.categoryStation) ?? 'KITCHEN';
}

/**
 * Estação de um componente (opção de combo ou adicional). Só sai do item principal quando a opção
 * aponta para um produto do cardápio com regra própria; senão acompanha o item.
 */
export function resolveComponentStation(
  mode: ProductionMode | string | null | undefined,
  parent: ProductionStation,
  linkedProduct: { station?: string | null; categoryStation?: string | null } | null | undefined,
): ProductionStation {
  if (mode !== 'SPLIT' || !linkedProduct) return parent;
  return explicitStation(linkedProduct.station, linkedProduct.categoryStation) ?? parent;
}

export interface StationItemInput {
  id: string;
  name: string;
  quantity: number;
  notes?: string | null;
  /** Estação gravada quando o pedido foi liberado para produção (vazio = cozinha). */
  station?: string | null;
  options: { name: string; station?: string | null }[];
}

export interface StationTicketLine {
  itemId: string;
  name: string;
  quantity: number;
  notes: string | null;
  /** Adicionais e componentes que ficam nesta estação. */
  options: string[];
  /** Componente separado do item principal (ex.: a bebida do combo vai para o bar): nome do item de onde veio. */
  fromItem: string | null;
}

/**
 * Comandas de produção: os itens de cada estação. Cada unidade aparece em uma estação só.
 * O item principal fica na estação dele com os adicionais que o acompanham; um componente com estação
 * própria vira uma linha na outra estação (mesma quantidade do item), sem repetir na primeira.
 */
export function splitByStation(items: StationItemInput[]): Record<ProductionStation, StationTicketLine[]> {
  const out: Record<ProductionStation, StationTicketLine[]> = { KITCHEN: [], BAR: [] };
  for (const it of items) {
    const main: ProductionStation = isStation(it.station) ? it.station : 'KITCHEN';
    const stay = it.options.filter((o) => (isStation(o.station) ? o.station : main) === main).map((o) => o.name);
    const moved = it.options.filter((o) => (isStation(o.station) ? o.station : main) !== main);
    out[main].push({ itemId: it.id, name: it.name, quantity: it.quantity, notes: it.notes ?? null, options: stay, fromItem: null });
    for (const o of moved) {
      out[o.station as ProductionStation].push({ itemId: it.id, name: o.name, quantity: it.quantity, notes: null, options: [], fromItem: it.name });
    }
  }
  return out;
}

/** Estações que têm algo para preparar neste pedido (nunca devolve estação vazia). */
export function stationsOf(items: StationItemInput[]): ProductionStation[] {
  const split = splitByStation(items);
  return PRODUCTION_STATIONS.filter((s) => split[s].length > 0);
}

/** A produção do pedido inteiro só termina quando todas as estações ativas estiverem prontas. */
export function productionDone(stations: { station: string; readyAt?: string | Date | null }[]): boolean {
  return stations.length > 0 && stations.every((s) => !!s.readyAt);
}

/** Chave idempotente da comanda de produção: uma por pedido (rodada) e estação. */
export function stationTicketKey(orderId: string, station: ProductionStation): string {
  return `${orderId}:${station}`;
}

/** A estação recebe pela tela? E pela impressora? */
export function usesMonitor(output: StationOutput | string | null | undefined): boolean {
  return output !== 'PRINTER';
}
export function usesPrinter(output: StationOutput | string | null | undefined): boolean {
  return output === 'PRINTER' || output === 'BOTH';
}

/**
 * Situação da impressora de uma estação, pelo último sinal da tela que imprime para ela.
 * Impressão pelo navegador não avisa falha de papel ou cabo: o sinal mostra se a tela da estação está ligada.
 */
export function printerStatus(
  output: StationOutput | string | null | undefined,
  lastSeenIso: string | null | undefined,
  now = Date.now(),
): 'OFF' | 'MISSING' | 'ONLINE' | 'OFFLINE' {
  if (!usesPrinter(output)) return 'OFF';
  if (!lastSeenIso) return 'MISSING';
  return now - new Date(lastSeenIso).getTime() <= 2 * 60_000 ? 'ONLINE' : 'OFFLINE';
}

/** Comanda que já devia ter saído e não saiu (impressora da estação desligada ou falhou). */
export function ticketLate(liveSinceIso: string, printedAtIso: string | null | undefined, now = Date.now()): boolean {
  return !printedAtIso && now - new Date(liveSinceIso).getTime() > 90_000;
}
