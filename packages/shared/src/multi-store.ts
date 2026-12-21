/**
 * Várias lojas num painel: o dono (ou gerente) com mais de uma loja vê as vendas de todas juntas,
 * loja por loja e somadas. Vendas = pedidos que não foram cancelados nem ficaram esperando o Pix.
 * Dias no horário de Brasília.
 */

export interface SalesCount {
  orders: number;
  cents: number;
}

export interface StoreSales {
  tenantId: string;
  name: string;
  /** Loja aberta agora (horário ou botão). */
  open: boolean;
  /** Pedidos em andamento agora (pagos, na cozinha, prontos ou na rua). */
  inProgress: number;
  today: SalesCount;
  month: SalesCount;
  /** Mesmo período do mês passado (do dia 1 até o mesmo dia). */
  lastMonth: SalesCount;
}

export interface StoreSalesRow extends StoreSales {
  ticketCents: number;
  /** Parte da loja nas vendas do mês (pontos-base). */
  shareBps: number;
  /** Variação contra o mesmo período do mês passado (pontos-base); null sem base. */
  growthBps: number | null;
}

const ticket = (s: SalesCount) => (s.orders ? Math.round(s.cents / s.orders) : 0);
const growth = (now: number, before: number) => (before > 0 ? Math.round(((now - before) * 10_000) / before) : null);
const add = (a: SalesCount, b: SalesCount): SalesCount => ({ orders: a.orders + b.orders, cents: a.cents + b.cents });

export function multiStoreSummary(stores: StoreSales[]) {
  const zero = { orders: 0, cents: 0 };
  const total = stores.reduce(
    (t, s) => ({ today: add(t.today, s.today), month: add(t.month, s.month), lastMonth: add(t.lastMonth, s.lastMonth), inProgress: t.inProgress + s.inProgress, open: t.open + (s.open ? 1 : 0) }),
    { today: zero, month: zero, lastMonth: zero, inProgress: 0, open: 0 },
  );
  const rows: StoreSalesRow[] = stores
    .map((s) => ({
      ...s,
      ticketCents: ticket(s.month),
      shareBps: total.month.cents ? Math.round((s.month.cents * 10_000) / total.month.cents) : 0,
      growthBps: growth(s.month.cents, s.lastMonth.cents),
    }))
    .sort((a, b) => b.month.cents - a.month.cents || a.name.localeCompare(b.name, 'pt-BR'));
  return {
    rows,
    total: { ...total, stores: stores.length, ticketCents: ticket(total.month), growthBps: growth(total.month.cents, total.lastMonth.cents) },
  };
}

/** Do dia 1 do mês passado até o mesmo dia (ou o último dia, se o mês passado for menor). `today` = AAAA-MM-DD. */
export function samePeriodLastMonth(today: string): { from: string; to: string } {
  const [y, m, d] = today.split('-').map(Number);
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
  const mm = String(pm).padStart(2, '0');
  return { from: `${py}-${mm}-01`, to: `${py}-${mm}-${String(Math.min(d, last)).padStart(2, '0')}` };
}
