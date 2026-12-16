import { BadRequestException, Injectable } from '@nestjs/common';
import { orderOrigin } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { GestaoService } from './gestao.service';
import {
  abcCurve,
  brtRange,
  byCourier,
  byDay,
  byHour,
  byOrigin,
  byWeekday,
  byZone,
  daysBetween,
  deliveriesByDay,
  deliveryTotals,
  deltaPct,
  previousPeriod,
  rollup,
  totals,
  type SaleFact,
} from './indicators';

/** Pedidos que não contam como venda: cancelado e "aguardando pagamento" (Pix não pago, totem sem passar no caixa). */
const NOT_SALE = ['CANCELLED', 'AWAITING_PAYMENT'] as const;

/**
 * Indicadores para decisão: vendas (origem, ticket, horários, dias), resultado (da DRE) e curva ABC.
 * Só lê o que já existe (pedidos e DRE); não cria regra de dinheiro nova.
 */
@Injectable()
export class IndicadoresService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gestao: GestaoService,
  ) {}

  /** Vendas do período. No salão, a conta da mesa é uma venda (várias rodadas não viram vários pedidos). */
  private async sales(tenantId: string, from: string, to: string): Promise<SaleFact[]> {
    const { start, end } = brtRange(from, to);
    const orders = await this.prisma.order.findMany({
      where: { tenantId, status: { notIn: [...NOT_SALE] }, createdAt: { gte: start, lt: end } },
      select: {
        id: true,
        type: true,
        channel: true,
        totemId: true,
        viaPhone: true,
        tabId: true,
        createdAt: true,
        totalCents: true,
        discountCents: true,
        promoDiscountCents: true,
        loyaltyDiscountCents: true,
        platformDiscountCents: true,
      },
      orderBy: { createdAt: 'asc' },
    });
    const byKey = new Map<string, SaleFact>();
    for (const o of orders) {
      const key = o.tabId ?? o.id;
      const discount = o.discountCents + o.promoDiscountCents + o.loyaltyDiscountCents + o.platformDiscountCents;
      const prev = byKey.get(key);
      if (prev) {
        prev.totalCents += o.totalCents;
        prev.discountCents += discount;
      } else {
        byKey.set(key, { createdAt: o.createdAt, origin: orderOrigin(o.type, o.channel, !!o.totemId, !!o.viaPhone), totalCents: o.totalCents, discountCents: discount });
      }
    }
    return [...byKey.values()];
  }

  async indicators(tenantId: string, from: string, to: string) {
    if (from > to) throw new BadRequestException('A data inicial é depois da final.');
    if (daysBetween(from, to) > 366) throw new BadRequestException('Escolha um período de até 1 ano.');
    const prev = previousPeriod(from, to);
    const { start, end } = brtRange(from, to);
    const [sales, prevSales, cancelled, items, dre] = await Promise.all([
      this.sales(tenantId, from, to),
      this.sales(tenantId, prev.from, prev.to),
      this.prisma.order.aggregate({ where: { tenantId, status: 'CANCELLED', createdAt: { gte: start, lt: end } }, _count: true, _sum: { totalCents: true } }),
      this.prisma.orderItem.findMany({
        where: { order: { tenantId, status: { notIn: [...NOT_SALE] }, createdAt: { gte: start, lt: end } } },
        select: { productId: true, name: true, quantity: true, totalCents: true, unitCostCents: true },
      }),
      this.gestao.dre(tenantId, from, to),
    ]);
    const now = totals(sales);
    const before = totals(prevSales);
    const line = (k: string) => dre.lines.find((l) => l.key === k);
    const daily = byDay(sales, from, to);
    const abc = abcCurve(items.map((i) => ({ key: i.productId ?? i.name, name: i.name, quantity: i.quantity, revenueCents: i.totalCents, cmvCents: i.unitCostCents * i.quantity })));
    return {
      from,
      to,
      previous: { ...prev, ...before },
      sales: {
        ...now,
        delta: { orders: deltaPct(now.orders, before.orders), revenueCents: deltaPct(now.revenueCents, before.revenueCents), ticketCents: deltaPct(now.ticketCents, before.ticketCents) },
        cancelled: { orders: cancelled._count, cents: cancelled._sum.totalCents ?? 0 },
      },
      // Resultado pela DRE (competência): o mesmo número da aba DRE.
      result: {
        grossCents: line('g1')?.valueCents ?? 0,
        netCents: line('net')?.valueCents ?? 0,
        grossProfitCents: line('grossProfit')?.valueCents ?? 0,
        netProfitCents: line('netProfit')?.valueCents ?? 0,
        netProfitPct: line('netProfit')?.pct ?? null,
        cmvPct: dre.cmv.theoreticalPct,
      },
      byOrigin: byOrigin(sales),
      byHour: byHour(sales),
      byWeekday: byWeekday(sales, from, to),
      byDay: daily,
      byWeek: rollup(daily, 'week', from, to),
      byMonth: rollup(daily, 'month', from, to),
      abc,
    };
  }

  /** Entregas concluídas no período (pela hora da entrega): por dia, semana e mês, por motoboy e por bairro. */
  async deliveries(tenantId: string, from: string, to: string) {
    if (from > to) throw new BadRequestException('A data inicial é depois da final.');
    if (daysBetween(from, to) > 366) throw new BadRequestException('Escolha um período de até 1 ano.');
    const { start, end } = brtRange(from, to);
    const [orders, couriers, failed] = await Promise.all([
      this.prisma.order.findMany({
        where: { tenantId, type: 'DELIVERY', status: 'COMPLETED', deliveredAt: { gte: start, lt: end } },
        select: { createdAt: true, deliveredAt: true, deliveryZoneName: true, deliveryFeeCents: true, ratingDelivery: true, batch: { select: { courierId: true } } },
      }),
      this.prisma.courier.findMany({ where: { tenantId }, select: { id: true, name: true, feeCents: true, active: true } }),
      // Ocorrências: o motoboy saiu e não conseguiu entregar.
      this.prisma.deliveryAttempt.groupBy({ by: ['courierId'], where: { tenantId, outcome: 'FAILED', createdAt: { gte: start, lt: end } }, _count: true }),
    ]);
    const facts = orders.map((o) => ({
      createdAt: o.createdAt,
      deliveredAt: o.deliveredAt!,
      courierId: o.batch?.courierId ?? null,
      courierName: null,
      zone: o.deliveryZoneName,
      feeCents: o.deliveryFeeCents,
      rating: o.ratingDelivery,
    }));
    const daily = deliveriesByDay(facts, from, to);
    const withAvg = <T extends { deliveries: number; minutesSum: number }>(rows: T[]) =>
      rows.map(({ minutesSum, ...r }) => ({ ...r, avgMinutes: r.deliveries ? Math.round(minutesSum / r.deliveries) : null }));
    // Motoboy desativado só aparece se entregou no período.
    const used = new Set(facts.map((f) => f.courierId));
    return {
      from,
      to,
      totals: { ...deliveryTotals(facts), issues: failed.reduce((s, f) => s + f._count, 0) },
      byDay: withAvg(daily),
      byWeek: withAvg(rollup(daily, 'week', from, to)),
      byMonth: withAvg(rollup(daily, 'month', from, to)),
      byCourier: byCourier(
        facts,
        couriers.filter((c) => c.active || used.has(c.id)),
        new Map(failed.map((f) => [f.courierId, f._count])),
      ),
      byZone: byZone(facts),
    };
  }
}
