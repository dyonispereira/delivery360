import { BadRequestException, Injectable } from '@nestjs/common';
import { multiStoreSummary, samePeriodLastMonth, type SalesCount, type StoreSales } from '@delivery360/shared';
import type { OrderStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { openState } from '../cardapio/opening-hours';
import { localDate } from '../gestao/chart';

/** Pedidos que contam como venda: tudo menos cancelado e esperando o pagamento. */
const NOT_SALE: OrderStatus[] = ['CANCELLED', 'AWAITING_PAYMENT'];
const IN_PROGRESS: OrderStatus[] = ['PAID', 'IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY'];

/** Início do dia em Brasília (UTC−3 fixo). */
const dayStart = (day: string) => new Date(`${day}T03:00:00.000Z`);
const nextDay = (day: string) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

/**
 * Várias lojas num painel: lojas em que a pessoa é dona ou gerente, com as vendas de hoje,
 * do mês e do mesmo período do mês passado (dias de Brasília), loja por loja e somadas.
 */
@Injectable()
export class MyStoresService {
  constructor(private readonly prisma: PrismaService) {}

  async summary(userId: string, now = new Date()) {
    const memberships = await this.prisma.membership.findMany({
      where: { userId, role: { in: ['OWNER', 'MANAGER'] }, tenant: { status: { in: ['ACTIVE', 'SUSPENDED'] } } },
      select: {
        tenant: {
          select: {
            id: true,
            name: true,
            store: {
              select: {
                isOpen: true,
                hoursEnabled: true,
                openingHours: true,
                hoursExceptions: true,
                closedUntil: true,
                timezone: true,
                city: true,
                digitalMenuPaused: true,
              },
            },
          },
        },
      },
    });
    if (!memberships.length) throw new BadRequestException('Você não é dono nem gerente de nenhuma loja ativa.');
    const ids = memberships.map((m) => m.tenant.id);

    const today = localDate(now);
    const monthFrom = `${today.slice(0, 8)}01`;
    const last = samePeriodLastMonth(today);
    const sumBy = async (from: string, to: string) => {
      const rows = await this.prisma.order.groupBy({
        by: ['tenantId'],
        where: { tenantId: { in: ids }, status: { notIn: NOT_SALE }, createdAt: { gte: dayStart(from), lt: dayStart(nextDay(to)) } },
        _count: { _all: true },
        _sum: { totalCents: true },
      });
      return new Map<string, SalesCount>(rows.map((r) => [r.tenantId, { orders: r._count._all, cents: r._sum.totalCents ?? 0 }]));
    };
    const where: Prisma.OrderWhereInput = { tenantId: { in: ids }, status: { in: IN_PROGRESS } };
    const [todayMap, monthMap, lastMap, progress] = await Promise.all([
      sumBy(today, today),
      sumBy(monthFrom, today),
      sumBy(last.from, last.to),
      this.prisma.order.groupBy({ by: ['tenantId'], where, _count: { _all: true } }),
    ]);
    const progressMap = new Map(progress.map((r) => [r.tenantId, r._count._all]));
    const zero = { orders: 0, cents: 0 };

    const stores: StoreSales[] = memberships.map(({ tenant }) => ({
      tenantId: tenant.id,
      name: tenant.name,
      open: tenant.store ? openState(tenant.store, now).open && !tenant.store.digitalMenuPaused : false,
      inProgress: progressMap.get(tenant.id) ?? 0,
      today: todayMap.get(tenant.id) ?? zero,
      month: monthMap.get(tenant.id) ?? zero,
      lastMonth: lastMap.get(tenant.id) ?? zero,
    }));
    return { today, monthFrom, lastMonth: last, ...multiStoreSummary(stores) };
  }
}
