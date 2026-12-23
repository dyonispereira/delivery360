import { Injectable } from '@nestjs/common';
import {
  changeBps,
  isStuckOrder,
  orderOrigin,
  OWNER_LOW_RATING,
  ownerAlerts,
  stockAlert,
  storeTimezone,
  type ModuleCode,
  type OwnerSummary,
} from '@delivery360/shared';
import type { OrderStatus } from '@prisma/client';
import { isStaleCash } from '../cardapio/sales-lock.service';
import { releaseAt } from '../cardapio/schedule';
import { localDate, toDbDate } from '../gestao/chart';
import { FreePlanService } from '../comissao/free-plan.service';
import { GestaoService } from '../gestao/gestao.service';
import { PrismaService } from '../prisma/prisma.service';

/** Venda = tudo menos cancelado e esperando o pagamento (a mesma regra de Minhas lojas). */
const NOT_SALE: OrderStatus[] = ['CANCELLED', 'AWAITING_PAYMENT'];
const IN_PROGRESS: OrderStatus[] = ['PAID', 'IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY'];
const DAY_MS = 86_400_000;
/** Início do dia em Brasília (UTC−3 fixo), como os relatórios. */
const dayStart = (day: string) => new Date(`${day}T03:00:00.000Z`);

@Injectable()
export class DonoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gestao: GestaoService,
    private readonly freePlan: FreePlanService,
  ) {}

  async summary(tenantId: string, modules: ModuleCode[], now = new Date()): Promise<OwnerSummary> {
    const today = localDate(now);
    const start = dayStart(today);
    const yesterday = localDate(new Date(start.getTime() - DAY_MS));
    const hasGestao = modules.includes('gestao');
    const weekAgo = new Date(start.getTime() - 7 * DAY_MS);

    const [tenant, sales, open, cancelled, lowRatings, pendingCalls, whatsapp, cash, stock, payables, invoice, margin, marginYesterday, completed, freePlan, paymentDown] = await Promise.all([
      this.prisma.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: { name: true, store: { select: { estimatedMinutes: true, timezone: true, city: true } } },
      }),
      // Desde o mesmo dia da semana passada: serve para hoje, os 7 dias e a comparação.
      this.prisma.order.findMany({
        where: { tenantId, status: { notIn: NOT_SALE }, createdAt: { gte: weekAgo, lte: now } },
        select: { createdAt: true, totalCents: true, type: true, channel: true, totemId: true, viaPhone: true },
      }),
      this.prisma.order.findMany({
        where: { tenantId, status: { in: IN_PROGRESS } },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true, number: true, customerName: true, tableName: true, status: true, type: true, channel: true, totemId: true, viaPhone: true,
          totalCents: true, scheduledFor: true, createdAt: true, deliveryIssue: true,
          statusHistory: { orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true } },
        },
      }),
      this.prisma.order.aggregate({ where: { tenantId, status: 'CANCELLED', createdAt: { gte: start } }, _count: { _all: true }, _sum: { totalCents: true } }),
      this.prisma.order.findMany({ where: { tenantId, ratedAt: { gte: start }, ratingStore: { lte: OWNER_LOW_RATING } }, select: { number: true } }),
      this.prisma.deliveryCall.count({ where: { tenantId, status: 'PENDING' } }),
      this.prisma.whatsappAccount.findUnique({ where: { tenantId }, select: { status: true, connectedAt: true } }),
      this.prisma.cashSession.findFirst({ where: { tenantId, status: 'OPEN' }, select: { openedAt: true } }),
      // Só insumo que já teve movimento ou tem mínimo: cadastro novo zerado não é falta.
      this.prisma.stockItem.findMany({
        where: { tenantId, OR: [{ minQtyMilli: { not: null } }, { moves: { some: {} } }] },
        orderBy: { name: 'asc' },
        select: { name: true, qtyMilli: true, minQtyMilli: true },
      }),
      hasGestao
        ? this.prisma.financialEntry.findMany({
            where: { tenantId, type: 'PAYABLE', status: 'OPEN', memo: false, dueDate: { lte: toDbDate(today) } },
            select: { amountCents: true, dueDate: true },
          })
        : [],
      this.prisma.commissionInvoice.findFirst({ where: { tenantId, status: 'OPEN', kind: 'MONTHLY', dueDate: { lt: toDbDate(today) } }, select: { id: true } }),
      hasGestao ? this.gestao.productsMargin(tenantId, today, today) : null,
      hasGestao ? this.gestao.productsMargin(tenantId, yesterday, yesterday) : null,
      this.prisma.order.count({ where: { tenantId, status: 'COMPLETED', createdAt: { gte: start } } }),
      this.freePlan.status(tenantId),
      this.prisma.paymentAccount.count({ where: { tenantId, accessErrorAt: { not: null } } }),
    ]);

    const sum = (list: { totalCents: number }[]) => list.reduce((t, o) => t + o.totalCents, 0);
    const todays = sales.filter((o) => o.createdAt >= start);
    const cents = sum(todays);
    const sameTimeLastWeek = new Date(now.getTime() - 7 * DAY_MS);
    const lastWeekCents = sum(sales.filter((o) => o.createdAt <= sameTimeLastWeek));
    const week = Array.from({ length: 7 }, (_, i) => {
      const from = start.getTime() - (6 - i) * DAY_MS;
      const list = sales.filter((o) => o.createdAt.getTime() >= from && o.createdAt.getTime() < from + DAY_MS);
      return { day: localDate(new Date(from)), orders: list.length, cents: sum(list) };
    });
    const byOrigin = new Map<string, { label: string; orders: number; cents: number }>();
    for (const o of todays) {
      const label = orderOrigin(o.type, o.channel, !!o.totemId, o.viaPhone);
      const row = byOrigin.get(label) ?? { label, orders: 0, cents: 0 };
      row.orders += 1;
      row.cents += o.totalCents;
      byOrigin.set(label, row);
    }

    // Os pratos saem de todos os pedidos do dia (não só dos concluídos), para o app não ficar vazio no pico.
    const items = await this.prisma.orderItem.groupBy({
      by: ['name'],
      where: { order: { tenantId, status: { notIn: NOT_SALE }, createdAt: { gte: start } } },
      _sum: { quantity: true, totalCents: true },
      orderBy: { _sum: { totalCents: 'desc' } },
      take: 5,
    });

    const prepMinutes = tenant.store?.estimatedMinutes ?? 40;
    const openOrders = open.map((o) => {
      const since = o.statusHistory[0]?.createdAt ?? o.createdAt;
      const release = o.scheduledFor ? releaseAt(o.scheduledFor, prepMinutes) : null;
      const from = release && release > since ? release : since;
      const minutes = Math.max(0, Math.floor((now.getTime() - from.getTime()) / 60_000));
      return {
        id: o.id,
        number: o.number,
        customerName: o.tableName ?? o.customerName,
        status: o.status,
        type: o.type,
        origin: orderOrigin(o.type, o.channel, !!o.totemId, o.viaPhone),
        totalCents: o.totalCents,
        minutes,
        stuck: isStuckOrder({ number: o.number, status: o.status, type: o.type, minutes }, prepMinutes),
        scheduledFor: o.scheduledFor?.toISOString() ?? null,
      };
    });

    const due = (list: { amountCents: number }[]) => ({ count: list.length, cents: list.reduce((t, e) => t + e.amountCents, 0) });
    const overdue = due(payables.filter((e) => e.dueDate < toDbDate(today)));
    const dueToday = due(payables.filter((e) => e.dueDate >= toDbDate(today)));

    return {
      store: { name: tenant.name, hasMenu: modules.includes('cardapio'), hasGestao },
      today,
      sales: { orders: todays.length, cents, ticketCents: todays.length ? Math.round(cents / todays.length) : 0, lastWeekCents, changeBps: changeBps(cents, lastWeekCents) },
      profit:
        margin && marginYesterday
          ? { cents: margin.total.profitCents, revenueCents: margin.total.revenueCents, marginPct: margin.total.resultPct, orders: completed, yesterdayCents: marginYesterday.total.profitCents }
          : null,
      week,
      channels: [...byOrigin.values()].sort((a, b) => b.cents - a.cents),
      topProducts: items.map((i) => ({ name: i.name, quantity: i._sum.quantity ?? 0, cents: i._sum.totalCents ?? 0 })),
      openOrders,
      alerts: ownerAlerts({
        prepMinutes,
        openOrders,
        deliveryIssues: open.filter((o) => o.deliveryIssue).map((o) => o.number),
        pendingCalls,
        // Nunca conectou = ainda não usa; só avisa quem já usava e caiu.
        whatsappDown: !!whatsapp && whatsapp.status !== 'CONNECTED' && !!whatsapp.connectedAt,
        paymentDown: paymentDown > 0,
        staleCash: !!cash && isStaleCash(cash.openedAt, storeTimezone(tenant.store), now),
        cancelled: { orders: cancelled._count._all, cents: cancelled._sum.totalCents ?? 0 },
        lowRatings: lowRatings.map((o) => o.number),
        lowStock: stock.filter((s) => stockAlert(s)).map((s) => s.name),
        payables: { overdueCount: overdue.count, overdueCents: overdue.cents, todayCount: dueToday.count, todayCents: dueToday.cents },
        platformInvoiceOverdue: !!invoice,
        freePlan,
        missingCost: margin?.missingCost.length ?? 0,
      }),
    };
  }
}
