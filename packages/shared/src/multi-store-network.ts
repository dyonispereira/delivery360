import { convertStockQty, stockAlert, type StockUnit } from './stock';

/**
 * Várias lojas num painel, segunda parte: comparar as lojas num período, somar o estoque e os clientes
 * e copiar produtos e preços de uma loja para as outras. Regras puras (a API só busca os dados).
 */

/** Nome sem acento, maiúscula e espaço sobrando: é por ele que as lojas se encontram. */
export const networkName = (v: string) =>
  v
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

export interface NetworkStore {
  tenantId: string;
  name: string;
}

// ---------- Comparar ----------

export interface StoreCompareRow extends NetworkStore {
  orders: number;
  cents: number;
  ticketCents: number;
  cancelled: number;
  /** Cancelados sobre o total de pedidos (pontos-base). */
  cancelBps: number;
  /** Hora do dia com mais pedidos (0 a 23, fuso da loja); null sem venda. */
  peakHour: number | null;
  /** Vendas por origem do pedido (cardápio digital, PDV, iFood...). */
  origins: Record<string, { orders: number; cents: number }>;
}

export interface NetworkTopItem {
  key: string;
  name: string;
  quantity: number;
  cents: number;
  /** Quantidade vendida em cada loja. */
  byStore: Record<string, number>;
}

/** Linha crua: pedidos somados por loja, origem, hora e se foi cancelado. */
export interface CompareLine {
  tenantId: string;
  origin: string;
  hour: number;
  cancelled: boolean;
  orders: number;
  cents: number;
}

export function compareStores(stores: NetworkStore[], lines: CompareLine[]) {
  const rows: StoreCompareRow[] = stores.map((s) => {
    const mine = lines.filter((l) => l.tenantId === s.tenantId);
    const sold = mine.filter((l) => !l.cancelled);
    const orders = sold.reduce((t, l) => t + l.orders, 0);
    const cents = sold.reduce((t, l) => t + l.cents, 0);
    const cancelled = mine.filter((l) => l.cancelled).reduce((t, l) => t + l.orders, 0);
    const origins: StoreCompareRow['origins'] = {};
    const hours = new Map<number, number>();
    for (const l of sold) {
      const o = (origins[l.origin] ??= { orders: 0, cents: 0 });
      o.orders += l.orders;
      o.cents += l.cents;
      hours.set(l.hour, (hours.get(l.hour) ?? 0) + l.orders);
    }
    const peak = [...hours].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    return {
      ...s,
      orders,
      cents,
      ticketCents: orders ? Math.round(cents / orders) : 0,
      cancelled,
      cancelBps: orders + cancelled ? Math.round((cancelled * 10_000) / (orders + cancelled)) : 0,
      peakHour: peak ? peak[0] : null,
      origins,
    };
  });
  rows.sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name, 'pt-BR'));
  const byOrigin = new Map<string, number>();
  for (const r of rows) for (const [o, v] of Object.entries(r.origins)) byOrigin.set(o, (byOrigin.get(o) ?? 0) + v.cents);
  return { rows, origins: [...byOrigin].sort((a, b) => b[1] - a[1]).map(([o]) => o) };
}

/** Mais vendidos da rede: o mesmo nome em lojas diferentes soma na mesma linha. */
export function networkTopItems(lines: { tenantId: string; name: string; quantity: number; cents: number }[], limit = 15): NetworkTopItem[] {
  const map = new Map<string, NetworkTopItem>();
  for (const l of lines) {
    const key = networkName(l.name);
    const item = map.get(key) ?? { key, name: l.name, quantity: 0, cents: 0, byStore: {} };
    item.quantity += l.quantity;
    item.cents += l.cents;
    item.byStore[l.tenantId] = (item.byStore[l.tenantId] ?? 0) + l.quantity;
    map.set(key, item);
  }
  return [...map.values()].sort((a, b) => b.quantity - a.quantity || b.cents - a.cents || a.name.localeCompare(b.name, 'pt-BR')).slice(0, limit);
}

// ---------- Resultado (DRE) ----------

export interface NetworkDreLine {
  key: string;
  label: string;
  total: boolean;
  byStore: Record<string, number>;
  valueCents: number;
  /** % sobre a receita bruta de todas as lojas. */
  pct: number | null;
}

/** Soma a DRE das lojas, linha por linha. As lojas usam a mesma estrutura de linhas. */
export function mergeDre(stores: { tenantId: string; lines: { key: string; label: string; total?: boolean; valueCents: number }[] }[]): NetworkDreLine[] {
  if (!stores.length) return [];
  const gross = stores.reduce((t, s) => t + (s.lines.find((l) => l.key === 'g1')?.valueCents ?? 0), 0);
  return stores[0].lines.map(({ key, label, total }) => {
    const byStore = Object.fromEntries(stores.map((s) => [s.tenantId, s.lines.find((l) => l.key === key)?.valueCents ?? 0]));
    const valueCents = Object.values(byStore).reduce((t, v) => t + v, 0);
    return { key, label, total: !!total, byStore, valueCents, pct: gross ? Math.round((valueCents / gross) * 1000) / 10 : null };
  });
}

// ---------- Estoque ----------

export interface NetworkStockCell {
  qtyMilli: number;
  unitCostCents: number;
  alert: 'SEM_ESTOQUE' | 'BAIXO' | null;
}
export interface NetworkStockRow {
  key: string;
  name: string;
  unit: StockUnit;
  /** Saldo somado das lojas (saldo negativo conta como zero). */
  totalMilli: number;
  valueCents: number;
  byStore: Record<string, NetworkStockCell>;
  alerts: number;
  /** Loja que paga mais caro contra a mais barata (pontos-base); null quando só uma loja tem custo. */
  costGapBps: number | null;
  cheapestTenantId: string | null;
}

/** Medida em que as lojas são comparadas: g vira kg e ml vira L. */
const BIG_UNIT: Record<StockUnit, StockUnit> = { KG: 'KG', G: 'KG', L: 'L', ML: 'L', UN: 'UN' };

export function mergeStock(items: { tenantId: string; name: string; unit: StockUnit; qtyMilli: number; avgCostCents: number; minQtyMilli: number | null }[]): NetworkStockRow[] {
  const map = new Map<string, NetworkStockRow>();
  for (const i of items) {
    const unit = BIG_UNIT[i.unit];
    const factor = convertStockQty(1, i.unit, unit);
    const key = `${networkName(i.name)}|${unit}`;
    const row = map.get(key) ?? { key, name: i.name, unit, totalMilli: 0, valueCents: 0, byStore: {}, alerts: 0, costGapBps: null, cheapestTenantId: null };
    const positive = Math.max(0, i.qtyMilli);
    const alert = stockAlert(i);
    const cell: NetworkStockCell = { qtyMilli: Math.round(i.qtyMilli * factor), unitCostCents: i.avgCostCents / factor, alert };
    const same = row.byStore[i.tenantId];
    // Dois cadastros do mesmo item na loja (ex.: "Queijo" e "queijo"): soma o saldo e pondera o custo.
    if (same) {
      const a = Math.max(0, same.qtyMilli);
      const b = Math.max(0, cell.qtyMilli);
      cell.unitCostCents = a + b ? (a * same.unitCostCents + b * cell.unitCostCents) / (a + b) : Math.max(same.unitCostCents, cell.unitCostCents);
      cell.qtyMilli += same.qtyMilli;
      cell.alert = same.alert && alert ? alert : null;
    }
    row.byStore[i.tenantId] = cell;
    row.totalMilli += Math.round(positive * factor);
    row.valueCents += Math.round((positive * i.avgCostCents) / 1000);
    map.set(key, row);
  }
  for (const row of map.values()) {
    const cells = Object.entries(row.byStore);
    row.alerts = cells.filter(([, c]) => c.alert).length;
    const costs = cells.filter(([, c]) => c.unitCostCents > 0).sort((a, b) => a[1].unitCostCents - b[1].unitCostCents);
    if (costs.length > 1) {
      const low = costs[0][1].unitCostCents;
      row.costGapBps = Math.round(((costs[costs.length - 1][1].unitCostCents - low) * 10_000) / low);
      row.cheapestTenantId = costs[0][0];
    }
  }
  return [...map.values()].sort((a, b) => b.alerts - a.alerts || a.name.localeCompare(b.name, 'pt-BR'));
}

// ---------- Clientes ----------

export interface NetworkCustomer {
  phone: string;
  name: string;
  orders: number;
  spentCents: number;
  lastOrderAt: string;
  byStore: { tenantId: string; orders: number; cents: number }[];
}

// ---------- Copiar cardápio ----------

export interface NetworkOption {
  id: string;
  name: string;
  priceCents: number;
}
export interface NetworkProduct {
  id: string;
  name: string;
  category: string;
  pdvCode: string | null;
  priceCents: number;
  promoPriceCents: number | null;
  isCombo: boolean;
  groups: { name: string; options: NetworkOption[] }[];
}

export interface PriceChange {
  /** Vazio = o próprio produto; senão, "Borda: Catupiry". */
  option: string | null;
  /** Id do produto ou do adicional na loja de destino. */
  targetId: string;
  fromCents: number;
  toCents: number;
}

export interface CatalogDiffRow {
  /** Produto da loja de origem. */
  productId: string;
  name: string;
  category: string;
  /** NEW = não existe na loja de destino; PRICE = existe com preço diferente. */
  kind: 'NEW' | 'PRICE';
  priceCents: number;
  /** Produto correspondente na loja de destino (só no PRICE). */
  targetId: string | null;
  changes: PriceChange[];
  /** Por que não dá para copiar por aqui; null = pode copiar. */
  blocked: string | null;
  /** Muda quando qualquer preço da linha muda: garante que só vale o que a pessoa conferiu na tela. */
  signature: string;
}

/** Só os que têm nome único na lista (nome repetido não dá para casar com segurança). */
function uniqueByName<T>(list: T[], name: (t: T) => string): Map<string, T> {
  const count = new Map<string, number>();
  for (const t of list) count.set(networkName(name(t)), (count.get(networkName(name(t))) ?? 0) + 1);
  return new Map(list.filter((t) => count.get(networkName(name(t))) === 1).map((t) => [networkName(name(t)), t]));
}

const flatOptions = (p: NetworkProduct) => p.groups.flatMap((g) => g.options.map((o) => ({ ...o, label: `${g.name}: ${o.name}` })));

/**
 * O que falta na loja de destino para ficar igual à de origem: produtos que não existem e preços diferentes.
 * O produto casa pelo código PDV e, sem ele, pelo nome (com nome repetido, pelo nome dentro da categoria).
 * O que só existe no destino fica como está.
 */
export function catalogDiff(source: NetworkProduct[], target: NetworkProduct[]): CatalogDiffRow[] {
  const byCode = new Map(target.filter((t) => t.pdvCode).map((t) => [t.pdvCode!, t]));
  const matched = new Map<string, NetworkProduct>();
  const used = new Set<string>();
  for (const s of source) {
    const t = s.pdvCode ? byCode.get(s.pdvCode) : undefined;
    if (t) {
      matched.set(s.id, t);
      used.add(t.id);
    }
  }
  const pending = source.filter((s) => !matched.has(s.id));
  const free = target.filter((t) => !used.has(t.id));
  const sameName = (list: NetworkProduct[], s: NetworkProduct) => list.filter((x) => networkName(x.name) === networkName(s.name));
  const sameCategory = (list: NetworkProduct[], s: NetworkProduct) => list.filter((x) => networkName(x.category) === networkName(s.category));

  const rows: CatalogDiffRow[] = [];
  for (const s of source) {
    let t = matched.get(s.id);
    let blocked: string | null = null;
    if (!t) {
      let mine = sameName(pending, s);
      let theirs = sameName(free, s);
      if (mine.length > 1 || theirs.length > 1) {
        mine = sameCategory(mine, s);
        theirs = sameCategory(theirs, s);
      }
      if (mine.length > 1 || theirs.length > 1) blocked = 'Há mais de um produto com este nome. Dê um código PDV a cada um.';
      else t = theirs[0];
    }
    const base = { productId: s.id, name: s.name, category: s.category, priceCents: s.priceCents };
    if (!t) {
      blocked ??= s.isCombo ? 'Combo usa os produtos da própria loja: monte na loja de destino.' : null;
      const signature = `NEW|${s.priceCents}|${flatOptions(s).map((o) => o.priceCents).join(',')}`;
      rows.push({ ...base, kind: 'NEW', targetId: null, changes: [], blocked, signature });
      continue;
    }
    const changes: PriceChange[] = [];
    if (s.priceCents !== t.priceCents) changes.push({ option: null, targetId: t.id, fromCents: t.priceCents, toCents: s.priceCents });
    const theirs = uniqueByName(flatOptions(t), (o) => o.label);
    for (const o of uniqueByName(flatOptions(s), (x) => x.label).values()) {
      const match = theirs.get(networkName(o.label));
      if (match && match.priceCents !== o.priceCents) changes.push({ option: o.label, targetId: match.id, fromCents: match.priceCents, toCents: o.priceCents });
    }
    if (!changes.length) continue;
    if (changes[0].option === null && t.promoPriceCents !== null && t.promoPriceCents >= s.priceCents) {
      blocked = 'A promoção da loja de destino ficaria maior que o preço novo. Tire a promoção antes.';
    }
    const signature = `PRICE|${t.id}|${changes.map((c) => `${c.targetId}:${c.fromCents}>${c.toCents}`).join(',')}`;
    rows.push({ ...base, kind: 'PRICE', targetId: t.id, changes, blocked, signature });
  }
  return rows;
}
