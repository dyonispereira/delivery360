import { tzOffsetMinutes } from './timezone';

/**
 * Resumo da carteira de clientes e recompra: o que cada cliente mais pede, quem sumiu,
 * os itens campeões e o horário que mais sai pedido. Regras puras (a API só busca os dados).
 */

const DAY_MS = 86_400_000;

/** Atalhos do filtro "sem pedir há mais de X dias". */
export const LAPSED_DAY_OPTIONS = [7, 15, 30, 60, 90] as const;
export const DEFAULT_LAPSED_DAYS = 30;
/** Janela do resumo (itens e horários): últimos 90 dias. */
export const INSIGHTS_WINDOW_DAYS = 90;

/** Dias aceitos no filtro: inteiro de 1 a 365; fora disso, o padrão. */
export function lapsedDays(v: unknown): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n >= 1 && n <= 365 ? n : DEFAULT_LAPSED_DAYS;
}

export interface ItemLine {
  productId: string | null;
  name: string;
  quantity: number;
  orderId: string;
  createdAt: Date;
  /** Cliente do pedido (para contar quantos clientes pedem o item). */
  customerId?: string | null;
}

export interface TopItem {
  /** productId, ou "nome:<nome>" quando o item não tem produto ligado (ex.: iFood antigo). */
  key: string;
  productId: string | null;
  name: string;
  quantity: number;
  /** Em quantos pedidos o item apareceu. */
  orders: number;
  /** Quantos clientes diferentes pediram (só no resumo da loja). */
  customers: number;
  lastAt: string;
}

/** Itens mais pedidos: soma a quantidade por produto (mesmo que o nome tenha mudado; vale o nome mais recente). */
export function topItems(lines: ItemLine[], limit = 10): TopItem[] {
  const map = new Map<string, { item: TopItem; orders: Set<string>; customers: Set<string>; last: number }>();
  for (const l of lines) {
    if (l.quantity <= 0) continue;
    const key = l.productId ?? `nome:${l.name.trim().toLowerCase()}`;
    const t = l.createdAt.getTime();
    let e = map.get(key);
    if (!e) {
      e = { item: { key, productId: l.productId, name: l.name, quantity: 0, orders: 0, customers: 0, lastAt: '' }, orders: new Set(), customers: new Set(), last: 0 };
      map.set(key, e);
    }
    e.item.quantity += l.quantity;
    e.orders.add(l.orderId);
    if (l.customerId) e.customers.add(l.customerId);
    if (t >= e.last) {
      e.last = t;
      e.item.name = l.name;
    }
  }
  return [...map.values()]
    .map((e) => ({ ...e.item, orders: e.orders.size, customers: e.customers.size, lastAt: new Date(e.last).toISOString() }))
    .sort((a, b) => b.quantity - a.quantity || b.orders - a.orders || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** Pedidos por hora do dia (0 a 23) no fuso da loja. */
export function ordersByHour(dates: Date[], tz: string | null | undefined): number[] {
  const off = tzOffsetMinutes(tz) * 60_000;
  const out = Array.from({ length: 24 }, () => 0);
  for (const d of dates) out[new Date(d.getTime() + off).getUTCHours()]++;
  return out;
}

/** Hora com mais pedidos (empate = a mais cedo); null sem pedidos. */
export function peakHour(hours: number[]): number | null {
  let best: number | null = null;
  hours.forEach((n, h) => {
    if (n > 0 && (best === null || n > hours[best])) best = h;
  });
  return best;
}

/** "19h às 20h" */
export function hourLabel(h: number): string {
  return `${h}h às ${(h + 1) % 24}h`;
}

/** Faixa do dia, para o dono ler rápido. */
export function dayPart(h: number): string {
  if (h >= 5 && h < 11) return 'manhã';
  if (h >= 11 && h < 15) return 'almoço';
  if (h >= 15 && h < 18) return 'tarde';
  if (h >= 18 && h < 24) return 'noite';
  return 'madrugada';
}

/** Dias desde o último pedido (null = nunca pediu). */
export function daysSince(last: Date | null, now: Date): number | null {
  return last ? Math.floor((now.getTime() - last.getTime()) / DAY_MS) : null;
}

/** Sumido = já pediu e o último pedido foi há mais de X dias. */
export function isLapsed(last: Date | null, days: number, now: Date): boolean {
  const d = daysSince(last, now);
  return d !== null && d > days;
}

export interface RebuyHint {
  item: string;
  productId: string | null;
  times: number;
  daysSinceItem: number;
  /** Texto curto para a tela. */
  text: string;
}

/**
 * Sugestão de recompra: o item que o cliente mais pede. Se faz tempo que ele não pede esse item
 * (mais de 2x o intervalo médio entre os pedidos dele, ou mais de 30 dias), é um bom item para a promoção.
 */
export function rebuyHint(top: TopItem[], completedOrders: number, firstOrderAt: Date | null, now: Date): RebuyHint | null {
  const fav = top[0];
  if (!fav || fav.orders < 2) return null;
  const sinceItem = daysSince(new Date(fav.lastAt), now) ?? 0;
  const span = firstOrderAt ? Math.max(1, (now.getTime() - firstOrderAt.getTime()) / DAY_MS) : 0;
  const avgGap = completedOrders > 1 ? span / completedOrders : 30;
  const cold = sinceItem > Math.max(30, Math.ceil(avgGap * 2));
  const text = cold
    ? `Pedia ${fav.name} com frequência (${fav.orders}x) e não pede há ${sinceItem} dias. Boa aposta para uma oferta desse item.`
    : `O favorito é ${fav.name} (${fav.orders}x, último há ${sinceItem} dia${sinceItem === 1 ? '' : 's'}). Uma promoção dele tende a trazer de volta.`;
  return { item: fav.name, productId: fav.productId, times: fav.orders, daysSinceItem: sinceItem, text };
}

/** Mensagem pronta para mandar a oferta pelo WhatsApp (o dono revisa antes de enviar). */
export function rebuyMessage(customerName: string, item: string, storeName: string): string {
  const first = customerName.trim().split(/\s+/)[0] || '';
  return `Oi${first ? `, ${first}` : ''}! Faz tempo que você não pede ${item} por aqui. Hoje tem uma condição especial pra você. Quer aproveitar? (${storeName})`;
}

export interface CustomerInsightsSummary {
  lapsedDays: number;
  windowDays: number;
  /** Clientes que já tiveram pedido concluído. */
  customers: number;
  /** Pediram nos últimos X dias. */
  active: number;
  /** Sem pedir há mais de X dias. */
  lapsed: number;
  /** Sumidos que autorizaram receber ofertas. */
  lapsedWithConsent: number;
  topItems: TopItem[];
  hours: number[];
  peakHour: number | null;
  /** Pedidos concluídos na janela. */
  orders: number;
}

export interface CustomerOrderHistoryItem {
  name: string;
  quantity: number;
}
