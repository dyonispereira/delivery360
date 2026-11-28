interface RouteStop {
  id: string;
  number: number;
  status: string;
  createdAt: Date;
  statusHistory: { status: string; createdAt: Date }[];
  deliveryZoneName: string | null;
  addressStreet: string | null;
  addressNumber: string | null;
}

const NEARBY_WINDOW_MS = 10 * 60_000;

export function readyAt(stop: RouteStop) {
  return stop.statusHistory.find((entry) => entry.status === 'READY')?.createdAt ?? null;
}

function priorityTime(stop: RouteStop) {
  return (readyAt(stop) ?? stop.createdAt).getTime();
}

export function dispatchPriority(a: RouteStop, b: RouteStop) {
  return Number(b.status === 'READY') - Number(a.status === 'READY')
    || priorityTime(a) - priorityTime(b)
    || a.number - b.number;
}

function addressKey(value: string | null) {
  return (value ?? '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function addressNumber(value: string | null) {
  const match = value?.trim().match(/^\d+/);
  const number = match ? Number(match[0]) : NaN;
  return Number.isSafeInteger(number) ? number : null;
}

function proximity(from: RouteStop, to: RouteStop) {
  const neighborhood = addressKey(from.deliveryZoneName);
  const street = addressKey(from.addressStreet);
  if (!neighborhood || neighborhood !== addressKey(to.deliveryZoneName)) return Infinity;
  if (!street || street !== addressKey(to.addressStreet)) return 2;
  const a = addressNumber(from.addressNumber);
  const b = addressNumber(to.addressNumber);
  return a === null || b === null ? 1 : Math.abs(a - b) / (1 + Math.abs(a - b));
}

/** Prioridade de espera com agrupamento local. O número só é comparado na mesma rua. */
export function planRoute<T extends RouteStop>(orders: T[]): T[] {
  const waiting = [...orders].sort(dispatchPriority);
  const route: T[] = [];
  while (waiting.length) {
    const oldest = waiting[0];
    const previous = route.at(-1);
    let next = 0;
    if (previous) {
      let best = proximity(previous, oldest);
      for (let i = 1; i < waiting.length; i++) {
        const candidate = waiting[i];
        if (candidate.status !== oldest.status || priorityTime(candidate) - priorityTime(oldest) > NEARBY_WINDOW_MS) break;
        const distance = proximity(previous, candidate);
        if (distance < best) {
          best = distance;
          next = i;
        }
      }
    }
    route.push(waiting.splice(next, 1)[0]);
  }
  return route;
}

export function inRouteOrder<T extends { id: string; number: number }>(orders: T[], routeOrderIds: string[]) {
  const positions = new Map(routeOrderIds.map((id, index) => [id, index]));
  return [...orders].sort((a, b) =>
    (positions.get(a.id) ?? routeOrderIds.length) - (positions.get(b.id) ?? routeOrderIds.length) || a.number - b.number,
  );
}
