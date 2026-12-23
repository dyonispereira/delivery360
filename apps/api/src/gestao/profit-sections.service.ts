import { Injectable } from '@nestjs/common';
import {
  CANCEL_CAUSE_LABELS,
  DEFAULT_LAPSED_DAYS,
  isLapsed,
  orderOrigin,
  ordersByHour,
  pdvPayLabel,
  PAYMENT_METHOD_LABELS,
  storeTimezone,
  type CancelCause,
  type ProfitBill,
  type ProfitPeriod,
  type ProfitSection,
  type ProfitSections,
} from '@delivery360/shared';
import { StockService } from '../estoque/stock.service';
import { PrismaService } from '../prisma/prisma.service';
import { addDays, brtParts, brtRange } from './indicators';
import { localDate, toDbDate } from './chart';
import { GestaoService } from './gestao.service';
import { IndicadoresService } from './indicadores.service';

/** Clientes "de sistema" (balcão, salão e totem sem cadastro): não contam como cliente. */
const HIDDEN_PHONES = ['balcao', 'salao', 'totem'];

type Loader<K extends ProfitSection> = (tenantId: string, period: ProfitPeriod) => Promise<ProfitSections[K]>;

/**
 * Busca os assuntos do Gerente de lucro nas mesmas fontes das telas (Estoque, Indicadores, Contas, DRE, Clientes).
 * Vendas: pedidos concluídos e valor dos produtos, a mesma base do "lucro dos pratos", para os números baterem na conversa.
 */
@Injectable()
export class ProfitSectionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gestao: GestaoService,
    private readonly indicadores: IndicadoresService,
    private readonly stock: StockService,
  ) {}

  private readonly loaders: { [K in Exclude<ProfitSection, 'previous'>]: Loader<K> } = {
    days: (t, p) => this.days(t, p),
    hours: (t, p) => this.hours(t, p),
    origins: (t, p) => this.origins(t, p),
    payments: (t, p) => this.payments(t, p),
    stock: (t, p) => this.stockNow(t, p),
    losses: (t, p) => this.losses(t, p),
    customers: (t, p) => this.customers(t, p),
    deliveries: (t, p) => this.deliveries(t, p),
    bills: (t) => this.bills(t),
    dre: (t, p) => this.dre(t, p),
    cancelled: (t, p) => this.cancelled(t, p),
    discounts: (t, p) => this.discounts(t, p),
    ratings: (t, p) => this.ratings(t, p),
    costGaps: (t, p) => this.costGaps(t, p),
  };

  /** Só os assuntos pedidos. Um por vez: a pergunta livre usa todos e o banco tem poucas conexões. */
  async load(tenantId: string, period: ProfitPeriod, wanted: ProfitSection[]): Promise<ProfitSections> {
    const out: Record<string, unknown> = {};
    for (const key of wanted) if (key !== 'previous') out[key] = await this.loaders[key](tenantId, period);
    return out as ProfitSections;
  }

  private sold(tenantId: string, p: ProfitPeriod) {
    const { start, end } = brtRange(p.from, p.to);
    return { tenantId, status: 'COMPLETED' as const, createdAt: { gte: start, lt: end } };
  }

  private async days(tenantId: string, p: ProfitPeriod): Promise<ProfitSections['days']> {
    const [orders, first] = await Promise.all([
      this.prisma.order.findMany({ where: this.sold(tenantId, p), select: { createdAt: true, items: { select: { totalCents: true } } } }),
      this.prisma.order.findFirst({ where: { tenantId, status: 'COMPLETED' }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
    ]);
    // Dia antes da primeira venda da loja não é dia fraco.
    const opened = first ? brtParts(first.createdAt).day : p.from;
    const map = new Map<string, { day: string; orders: number; revenueCents: number }>();
    for (let d = opened > p.from ? opened : p.from; d <= p.to; d = addDays(d, 1)) map.set(d, { day: d, orders: 0, revenueCents: 0 });
    for (const o of orders) {
      const row = map.get(brtParts(o.createdAt).day);
      if (!row) continue;
      row.orders++;
      row.revenueCents += o.items.reduce((s, i) => s + i.totalCents, 0);
    }
    return { today: localDate(new Date()), rows: [...map.values()] };
  }

  private async hours(tenantId: string, p: ProfitPeriod) {
    const [orders, store] = await Promise.all([
      this.prisma.order.findMany({ where: this.sold(tenantId, p), select: { createdAt: true } }),
      this.prisma.store.findUnique({ where: { tenantId }, select: { timezone: true, city: true } }),
    ]);
    return ordersByHour(orders.map((o) => o.createdAt), storeTimezone(store));
  }

  private async origins(tenantId: string, p: ProfitPeriod) {
    const orders = await this.prisma.order.findMany({
      where: this.sold(tenantId, p),
      select: { type: true, channel: true, totemId: true, viaPhone: true, items: { select: { totalCents: true } } },
    });
    const map = new Map<string, { label: string; orders: number; revenueCents: number }>();
    for (const o of orders) {
      const label = orderOrigin(o.type, o.channel, !!o.totemId, o.viaPhone);
      const row = map.get(label) ?? { label, orders: 0, revenueCents: 0 };
      row.orders++;
      row.revenueCents += o.items.reduce((s, i) => s + i.totalCents, 0);
      map.set(label, row);
    }
    return [...map.values()].sort((a, b) => b.revenueCents - a.revenueCents);
  }

  /** O que o cliente pagou: divisão do caixa e da mesa quando existe; senão, a forma e o total do pedido. */
  private async payments(tenantId: string, p: ProfitPeriod) {
    const orders = await this.prisma.order.findMany({
      where: this.sold(tenantId, p),
      select: { tabId: true, paymentMethod: true, totalCents: true, counterPayments: { select: { method: true, cardKind: true, amountCents: true } } },
    });
    const tabIds = [...new Set(orders.map((o) => o.tabId).filter((x): x is string => !!x))];
    const tabs = tabIds.length ? await this.prisma.tabPayment.findMany({ where: { tenantId, tabId: { in: tabIds } }, select: { tabId: true, method: true, amountCents: true } }) : [];
    const split = new Set(tabs.map((t) => t.tabId));
    const map = new Map<string, { label: string; count: number; cents: number }>();
    const add = (label: string, cents: number) => {
      const row = map.get(label) ?? { label, count: 0, cents: 0 };
      row.count++;
      row.cents += cents;
      map.set(label, row);
    };
    for (const t of tabs) add(pdvPayLabel(t.method), t.amountCents);
    for (const o of orders) {
      if (o.tabId && split.has(o.tabId)) continue;
      if (o.counterPayments.length) for (const c of o.counterPayments) add(pdvPayLabel(c.method, c.cardKind), c.amountCents);
      else add(o.tabId ? pdvPayLabel(o.paymentMethod) : PAYMENT_METHOD_LABELS[o.paymentMethod], o.totalCents);
    }
    return [...map.values()].filter((r) => r.cents > 0).sort((a, b) => b.cents - a.cents);
  }

  private async stockNow(tenantId: string, p: ProfitPeriod) {
    const [items, alerts, report, purchases] = await Promise.all([
      this.stock.listItems(tenantId),
      this.stock.alerts(tenantId),
      this.stock.report(tenantId, p.from, p.to),
      this.prisma.stockPurchase.aggregate({ where: { tenantId, cancelledAt: null, date: { gte: toDbDate(p.from), lte: toDbDate(p.to) } }, _count: true, _sum: { totalCents: true } }),
    ]);
    const of = (kind: string) => alerts.items.filter((i) => i.alert === kind).map(({ name, balance }) => ({ name, balance }));
    return {
      items: items.length,
      inventoryCents: report.inventoryCents,
      unpriced: report.unpricedItems,
      out: of('SEM_ESTOQUE'),
      low: of('BAIXO'),
      withoutMin: items.filter((i) => i.minQtyMilli === null).length,
      blocked: alerts.products.map((x) => ({ name: x.name, limitedBy: x.limitedBy })),
      purchasesCents: purchases._sum.totalCents ?? 0,
      purchases: purchases._count,
    };
  }

  private async losses(tenantId: string, p: ProfitPeriod) {
    const r = await this.stock.writeOffReport(tenantId, p.from, p.to);
    return { lossCents: r.totals.PERDA, useCents: r.totals.USO_CONSUMO, reasons: r.byReason.map((x) => ({ label: x.label, cents: x.totalCents })) };
  }

  private async customers(tenantId: string, p: ProfitPeriod) {
    const { start } = brtRange(p.from, p.to);
    const customer = { phone: { notIn: HIDDEN_PHONES } };
    const [all, inPeriod] = await Promise.all([
      this.prisma.order.groupBy({ by: ['customerId'], where: { tenantId, status: 'COMPLETED', customer }, _min: { createdAt: true }, _max: { createdAt: true } }),
      this.prisma.order.groupBy({ by: ['customerId'], where: { ...this.sold(tenantId, p), customer }, _count: { _all: true }, _sum: { totalCents: true } }),
    ]);
    const first = new Map(all.map((c) => [c.customerId, c._min.createdAt!]));
    const fresh = inPeriod.filter((c) => first.get(c.customerId)! >= start).length;
    const best = [...inPeriod].sort((a, b) => (b._sum.totalCents ?? 0) - (a._sum.totalCents ?? 0)).slice(0, 3);
    const named = new Map((await this.prisma.customer.findMany({ where: { tenantId, id: { in: best.map((b) => b.customerId) } }, select: { id: true, name: true } })).map((c) => [c.id, c.name]));
    const now = new Date();
    return {
      total: all.length,
      buyers: inPeriod.length,
      fresh,
      returning: inPeriod.length - fresh,
      lapsed: all.filter((c) => isLapsed(c._max.createdAt, DEFAULT_LAPSED_DAYS, now)).length,
      lapsedDays: DEFAULT_LAPSED_DAYS,
      top: best.map((b) => ({ name: named.get(b.customerId) ?? 'Cliente', orders: b._count._all, cents: b._sum.totalCents ?? 0 })),
    };
  }

  private async deliveries(tenantId: string, p: ProfitPeriod) {
    const d = await this.indicadores.deliveries(tenantId, p.from, p.to);
    return {
      count: d.totals.deliveries,
      avgMinutes: d.totals.avgMinutes,
      feeCents: d.totals.feeCents,
      issues: d.totals.issues,
      couriers: d.byCourier.filter((c) => c.deliveries > 0).map((c) => ({ name: c.name, deliveries: c.deliveries, avgMinutes: c.avgMinutes })),
      zones: d.byZone.map((z) => ({ name: z.name, deliveries: z.deliveries })),
    };
  }

  /** Contas em aberto agora e o caixa do mês (não dependem do período da pergunta). */
  private async bills(tenantId: string) {
    const s = await this.gestao.summary(tenantId);
    const [next, fiado] = await Promise.all([
      this.prisma.financialEntry.findMany({
        where: { tenantId, type: 'PAYABLE', status: 'OPEN', memo: false },
        orderBy: [{ dueDate: 'asc' }, { amountCents: 'desc' }],
        take: 5,
        select: { description: true, dueDate: true, amountCents: true },
      }),
      this.prisma.fiadoCharge.findMany({ where: { tenantId, status: 'OPEN' }, select: { amountCents: true, paidCents: true, dueDate: true } }),
    ]);
    const today = toDbDate(s.today);
    const owed = (l: typeof fiado) => l.reduce((t, c) => t + c.amountCents - c.paidCents, 0);
    return {
      payable: s.payable as ProfitBill,
      receivable: s.receivable as ProfitBill,
      next: next.map((n) => ({ description: n.description, due: n.dueDate.toISOString().slice(0, 10), cents: n.amountCents })),
      cashInCents: s.month.cashInCents,
      cashOutCents: s.month.cashOutCents,
      fiadoCents: owed(fiado),
      fiadoOverdueCents: owed(fiado.filter((c) => c.dueDate < today)),
    };
  }

  private async dre(tenantId: string, p: ProfitPeriod) {
    const { lines } = await this.gestao.dre(tenantId, p.from, p.to);
    const line = (k: string) => lines.find((l) => l.key === k);
    const groups = lines.filter((l) => !l.total && l.key !== 'g1');
    // Despesa fixa = pessoal, ocupação, marketing e administrativas (entrega e CMV andam com a venda).
    const fixed = groups.filter((l) => ['g4', 'g5', 'g7', 'g8'].includes(l.key));
    const expenses = groups.filter((l) => ['g4', 'g5', 'g6', 'g7', 'g8'].includes(l.key));
    return {
      grossCents: line('g1')?.valueCents ?? 0,
      netProfitCents: line('netProfit')?.valueCents ?? 0,
      netProfitPct: line('netProfit')?.pct ?? null,
      groups: groups.map((l) => ({ label: l.label, cents: l.valueCents })),
      expensesCents: -fixed.reduce((s, l) => s + l.valueCents, 0),
      topExpenses: expenses
        .flatMap((l) => l.accounts ?? [])
        .map((a) => ({ name: a.name, cents: -a.valueCents }))
        .filter((a) => a.cents > 0)
        .sort((a, b) => b.cents - a.cents)
        .slice(0, 5),
    };
  }

  private async cancelled(tenantId: string, p: ProfitPeriod) {
    const rows = await this.prisma.order.groupBy({ by: ['cancelCause'], where: { ...this.sold(tenantId, p), status: 'CANCELLED' }, _count: { _all: true }, _sum: { totalCents: true } });
    return {
      count: rows.reduce((s, r) => s + r._count._all, 0),
      cents: rows.reduce((s, r) => s + (r._sum.totalCents ?? 0), 0),
      causes: rows.map((r) => ({ label: CANCEL_CAUSE_LABELS[r.cancelCause as CancelCause] ?? 'Sem motivo informado', count: r._count._all })).sort((a, b) => b.count - a.count),
    };
  }

  private async discounts(tenantId: string, p: ProfitPeriod) {
    const rows = await this.prisma.order.findMany({ where: this.sold(tenantId, p), select: { discountCents: true, couponPlatformCents: true, promoDiscountCents: true, loyaltyDiscountCents: true } });
    // A parte do cupom bancada pela Restora360 não sai do bolso do restaurante.
    const each = rows.map((r) => r.discountCents - r.couponPlatformCents + r.promoDiscountCents + r.loyaltyDiscountCents).filter((c) => c > 0);
    return { cents: each.reduce((s, c) => s + c, 0), orders: each.length };
  }

  private async ratings(tenantId: string, p: ProfitPeriod) {
    const r = await this.prisma.order.aggregate({ where: { ...this.sold(tenantId, p), ratedAt: { not: null } }, _count: true, _avg: { ratingStore: true, ratingDelivery: true } });
    const one = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);
    return { count: r._count, store: one(r._avg.ratingStore), delivery: one(r._avg.ratingDelivery) };
  }

  /** Vendidos com custo zero: separa quem segue sem ficha de quem ganhou a ficha depois da venda. */
  private async costGaps(tenantId: string, p: ProfitPeriod) {
    const lines = await this.prisma.orderItem.findMany({
      where: { unitCostCents: 0, order: this.sold(tenantId, p) },
      select: { productId: true, name: true },
      distinct: ['productId', 'name'],
      orderBy: { name: 'asc' },
    });
    const ids = lines.map((l) => l.productId).filter((x): x is string => !!x);
    const products = await this.prisma.product.findMany({
      where: { tenantId, id: { in: ids } },
      select: { id: true, name: true, costItems: true, optionGroups: { select: { options: { select: { costCents: true, linkedProduct: { select: { costItems: true } } } } } } },
    });
    const hasCost = (v: unknown) => Array.isArray(v) && v.some((i) => (i as { costCents?: number }).costCents);
    // Combo: o custo pode estar nas opções (ou na ficha do produto que a opção usa).
    const ready = new Map(products.map((x) => [x.id, hasCost(x.costItems) || x.optionGroups.some((g) => g.options.some((o) => o.costCents > 0 || hasCost(o.linkedProduct?.costItems)))]));
    const current = new Map(products.map((x) => [x.id, x.name]));
    const list = (ok: boolean) => [...new Set(lines.filter((l) => (l.productId ? (ready.get(l.productId) ?? false) : false) === ok).map((l) => (l.productId && current.get(l.productId)) || l.name))];
    return { noSheet: list(false), oldSales: list(true) };
  }
}
