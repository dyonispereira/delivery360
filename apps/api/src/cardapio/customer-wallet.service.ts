import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  COURIER_FEEDBACK_TAGS,
  customerScore,
  INSIGHTS_WINDOW_DAYS,
  isLapsed,
  ordersByHour,
  peakHour,
  rebuyHint,
  rebuyMessage,
  topItems,
  type CustomerInsightsSummary,
  fiadoBalance,
  localDay,
  orderOrigin,
  scoreWeights,
  storeTimezone,
  type CancelCause,
  type CustomerScoreWeights,
  type CustomerWalletDetail,
  type CustomerWalletRow,
  type ScoreBand,
} from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import type { CustomerScoreWeightsDto } from './cardapio.dto';

const DAY_MS = 86_400_000;
const NEGATIVE = new Set<string>(COURIER_FEEDBACK_TAGS.filter((t) => t.negative).map((t) => t.tag));
/** Clientes internos (venda sem cadastro no balcão, no salão e no totem) não entram na carteira. */
const HIDDEN_PHONES = ['balcao', 'salao', 'totem'];

interface Agg {
  completedOrders: number;
  spentCents: number;
  lastOrderAt: Date | null;
  customerCancels: number;
  storeCancels: number;
  complaints: number;
  praises: number;
  favoriteItem: string | null;
}
const emptyAgg = (): Agg => ({ completedOrders: 0, spentCents: 0, lastOrderAt: null, customerCancels: 0, storeCancels: 0, complaints: 0, praises: 0, favoriteItem: null });

/**
 * Carteira de clientes: quem compra, quanto, cancelamentos (separando os do cliente e os da loja),
 * o que o motoboy contou e o fiado. O score (0 a 100) usa os pesos que a loja escolhe.
 */
@Injectable()
export class CustomerWalletService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async weights(tenantId: string): Promise<CustomerScoreWeights> {
    const s = await this.prisma.store.findUnique({ where: { tenantId }, select: { customerScoreWeights: true } });
    return scoreWeights(s?.customerScoreWeights);
  }

  async saveWeights(tenantId: string, userId: string, dto: CustomerScoreWeightsDto) {
    const before = await this.weights(tenantId);
    const next = scoreWeights({ ...before, ...dto });
    await this.prisma.store.update({ where: { tenantId }, data: { customerScoreWeights: next as unknown as Prisma.InputJsonValue } });
    await this.audit.log({ tenantId, userId, action: 'customers.score_weights', entity: 'store', entityId: tenantId, before, after: next });
    return next;
  }

  /** Números por cliente (pedidos, cancelamentos, motoboy, fiado) de uma lista de clientes. */
  private async aggregate(tenantId: string, ids: string[]) {
    const map = new Map<string, Agg>(ids.map((id) => [id, emptyAgg()]));
    if (!ids.length) return { map, fiado: new Map<string, { openCents: number; overdueCents: number }>() };
    const [done, cancels, attempts, charges, store] = await Promise.all([
      this.prisma.order.groupBy({
        by: ['customerId'],
        where: { tenantId, customerId: { in: ids }, status: 'COMPLETED' },
        _count: { _all: true },
        _sum: { totalCents: true },
        _max: { createdAt: true },
      }),
      this.prisma.order.groupBy({ by: ['customerId', 'cancelCause'], where: { tenantId, customerId: { in: ids }, status: 'CANCELLED' }, _count: { _all: true } }),
      this.prisma.deliveryAttempt.findMany({
        where: { order: { tenantId, customerId: { in: ids } }, NOT: { customerTags: { isEmpty: true } } },
        select: { customerTags: true, order: { select: { customerId: true } } },
      }),
      this.prisma.fiadoCharge.findMany({ where: { tenantId, customerId: { in: ids }, status: 'OPEN' } }),
      this.prisma.store.findUnique({ where: { tenantId }, select: { timezone: true, city: true } }),
    ]);
    // Último pedido de qualquer tipo (cancelado também mostra que o cliente apareceu).
    const last = await this.prisma.order.groupBy({ by: ['customerId'], where: { tenantId, customerId: { in: ids }, status: { not: 'CANCELLED' } }, _max: { createdAt: true } });
    for (const r of done) {
      const a = map.get(r.customerId!)!;
      a.completedOrders = r._count._all;
      a.spentCents = r._sum.totalCents ?? 0;
    }
    for (const r of last) map.get(r.customerId!)!.lastOrderAt = r._max.createdAt;
    for (const f of await this.favorites(tenantId, ids)) {
      const a = map.get(f.customer_id);
      if (a) a.favoriteItem = f.name;
    }
    for (const r of cancels) {
      const a = map.get(r.customerId!)!;
      if (r.cancelCause === 'CUSTOMER') a.customerCancels += r._count._all;
      else if (r.cancelCause === 'STORE') a.storeCancels += r._count._all;
    }
    for (const at of attempts) {
      const a = map.get(at.order.customerId!);
      if (!a) continue;
      a.complaints += at.customerTags.filter((t) => NEGATIVE.has(t)).length;
      a.praises += at.customerTags.includes('GOOD') ? 1 : 0;
    }
    const today = localDay(new Date(), storeTimezone(store));
    const byCustomer = new Map<string, typeof charges>();
    for (const c of charges) byCustomer.set(c.customerId, [...(byCustomer.get(c.customerId) ?? []), c]);
    const fiado = new Map<string, { openCents: number; overdueCents: number }>();
    for (const [id, list] of byCustomer) {
      const b = fiadoBalance(
        list.map((c) => ({ id: c.id, amountCents: c.amountCents, paidCents: c.paidCents, dueDate: c.dueDate.toISOString().slice(0, 10) })),
        today,
      );
      fiado.set(id, { openCents: b.openCents, overdueCents: b.overdueCents });
    }
    return { map, fiado };
  }

  /** Item mais pedido de cada cliente (soma das quantidades nos pedidos concluídos). */
  private favorites(tenantId: string, ids: string[]) {
    return this.prisma.$queryRaw<{ customer_id: string; name: string }[]>`
      SELECT DISTINCT ON (customer_id) customer_id, name FROM (
        SELECT o.customer_id, COALESCE(oi.product_id::text, lower(oi.name)) AS k, max(oi.name) AS name,
               sum(oi.quantity) AS q, count(DISTINCT o.id) AS n
        FROM order_items oi JOIN orders o ON o.id = oi.order_id
        WHERE o.tenant_id = ${tenantId}::uuid AND o.status = 'COMPLETED' AND o.customer_id = ANY(${ids}::uuid[])
        GROUP BY o.customer_id, k
      ) t
      ORDER BY customer_id, q DESC, n DESC, name`;
  }

  private row(c: { id: string; name: string; phone: string }, a: Agg, f: { openCents: number; overdueCents: number } | undefined, w: CustomerScoreWeights, now: number) {
    const daysSince = a.lastOrderAt ? Math.floor((now - a.lastOrderAt.getTime()) / DAY_MS) : null;
    const s = customerScore(
      { completedOrders: a.completedOrders, customerCancels: a.customerCancels, storeCancels: a.storeCancels, complaints: a.complaints, praises: a.praises, fiadoOverdueCents: f?.overdueCents ?? 0, daysSinceLastOrder: daysSince },
      w,
    );
    const row: CustomerWalletRow = {
      id: c.id,
      name: c.name,
      phone: c.phone,
      score: s.score,
      band: s.band,
      completedOrders: a.completedOrders,
      spentCents: a.spentCents,
      avgTicketCents: a.completedOrders ? Math.round(a.spentCents / a.completedOrders) : 0,
      lastOrderAt: a.lastOrderAt?.toISOString() ?? null,
      customerCancels: a.customerCancels,
      storeCancels: a.storeCancels,
      complaints: a.complaints,
      fiadoOpenCents: f?.openCents ?? 0,
      fiadoOverdueCents: f?.overdueCents ?? 0,
      favoriteItem: a.favoriteItem,
    };
    return { row, factors: s.factors };
  }

  /** Clientes que já pediram (ou têm fiado), com o score. Busca por nome ou telefone; filtro por faixa. */
  async list(tenantId: string, search?: string, band?: ScoreBand, filters: { lapsedDays?: number; productId?: string } = {}): Promise<CustomerWalletRow[]> {
    const q = search?.trim();
    const now = new Date();
    const digits = q?.replace(/\D/g, '');
    const customers = await this.prisma.customer.findMany({
      where: {
        tenantId,
        phone: { notIn: HIDDEN_PHONES },
        OR: [{ orders: { some: {} } }, { fiadoCharges: { some: {} } }],
        ...(filters.productId ? { orders: { some: { status: 'COMPLETED' as const, items: { some: { productId: filters.productId } } } } } : {}),
        ...(q ? { AND: [{ OR: [{ name: { contains: q, mode: 'insensitive' as const } }, ...(digits ? [{ phone: { contains: digits } }] : [])] }] } : {}),
      },
      select: { id: true, name: true, phone: true },
      orderBy: { createdAt: 'desc' },
      take: 1000,
    });
    const [w, { map, fiado }] = await Promise.all([this.weights(tenantId), this.aggregate(tenantId, customers.map((c) => c.id))]);
    const lapsed = filters.lapsedDays;
    return customers
      .map((c) => this.row(c, map.get(c.id)!, fiado.get(c.id), w, now.getTime()).row)
      .filter((r) => !band || r.band === band)
      .filter((r) => !lapsed || (r.completedOrders > 0 && isLapsed(r.lastOrderAt ? new Date(r.lastOrderAt) : null, lapsed, now)))
      .sort((a, b) => b.spentCents - a.spentCents || b.score - a.score);
  }

  async detail(tenantId: string, id: string): Promise<CustomerWalletDetail> {
    const c = await this.prisma.customer.findFirst({ where: { id, tenantId }, select: { id: true, name: true, phone: true, createdAt: true, marketingConsent: true } });
    if (!c) throw new NotFoundException('Cliente não encontrado.');
    const [w, { map, fiado }, orders, attempts, ordersTotal, lines, store] = await Promise.all([
      this.weights(tenantId),
      this.aggregate(tenantId, [id]),
      this.prisma.order.findMany({
        where: { tenantId, customerId: id },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: {
          items: { select: { name: true, quantity: true } },
          id: true,
          number: true,
          createdAt: true,
          status: true,
          totalCents: true,
          type: true,
          channel: true,
          totemId: true,
          viaPhone: true,
          cancelCause: true,
          statusHistory: { where: { status: 'CANCELLED' }, select: { note: true }, take: 1 },
        },
      }),
      this.prisma.deliveryAttempt.findMany({
        where: { order: { tenantId, customerId: id }, NOT: { customerTags: { isEmpty: true } } },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { createdAt: true, customerTags: true, customerNote: true, courierName: true, order: { select: { number: true } } },
      }),
      this.prisma.order.count({ where: { tenantId, customerId: id } }),
      this.prisma.orderItem.findMany({
        where: { order: { tenantId, customerId: id, status: 'COMPLETED' } },
        select: { productId: true, name: true, quantity: true, orderId: true, order: { select: { createdAt: true } } },
      }),
      this.prisma.store.findUnique({ where: { tenantId }, select: { timezone: true, city: true, displayName: true } }),
    ]);
    const now = new Date();
    const { row, factors } = this.row(c, map.get(id)!, fiado.get(id), w, now.getTime());
    const top = topItems(
      lines.map((l) => ({ productId: l.productId, name: l.name, quantity: l.quantity, orderId: l.orderId, createdAt: l.order.createdAt })),
      8,
    );
    const doneDates = [...new Map(lines.map((l) => [l.orderId, l.order.createdAt])).values()];
    const first = doneDates.length ? new Date(Math.min(...doneDates.map((d) => d.getTime()))) : null;
    const rebuy = rebuyHint(top, row.completedOrders, first, now);
    const consent = c.marketingConsent === 'GRANTED';
    return {
      ...row,
      factors,
      createdAt: c.createdAt.toISOString(),
      orders: orders.map((o) => ({
        id: o.id,
        number: o.number,
        createdAt: o.createdAt.toISOString(),
        status: o.status,
        totalCents: o.totalCents,
        origin: orderOrigin(o.type, o.channel, !!o.totemId, o.viaPhone),
        cancelCause: (o.cancelCause as CancelCause | null) ?? null,
        cancelNote: o.statusHistory[0]?.note ?? null,
        // Mesmo item com adicionais diferentes vira uma linha só (2x Pizza em vez de 1x Pizza, 1x Pizza).
        items: [...o.items.reduce((m, i) => m.set(i.name, (m.get(i.name) ?? 0) + i.quantity), new Map<string, number>())].map(([name, quantity]) => ({ name, quantity })),
      })),
      ordersTotal,
      topItems: top,
      rebuy,
      peakHour: peakHour(ordersByHour(doneDates, storeTimezone(store))),
      marketingConsent: consent,
      rebuyMessage: consent && rebuy ? rebuyMessage(c.name, rebuy.item, store?.displayName ?? 'restaurante') : null,
      feedbacks: attempts.map((a) => ({ orderNumber: a.order.number, createdAt: a.createdAt.toISOString(), courierName: a.courierName, tags: a.customerTags, note: a.customerNote })),
    };
  }

  /**
   * Resumão da tela de clientes: quantos sumiram há mais de X dias, os itens mais pedidos
   * e o horário que mais sai pedido (últimos 90 dias, pedidos concluídos, fuso da loja).
   */
  async summary(tenantId: string, days: number): Promise<CustomerInsightsSummary> {
    const now = new Date();
    const since = new Date(now.getTime() - INSIGHTS_WINDOW_DAYS * DAY_MS);
    const [last, consented, orders, lines, store] = await Promise.all([
      this.prisma.order.groupBy({
        by: ['customerId'],
        where: { tenantId, status: 'COMPLETED', customer: { phone: { notIn: HIDDEN_PHONES } } },
        _max: { createdAt: true },
      }),
      this.prisma.customer.findMany({ where: { tenantId, marketingConsent: 'GRANTED' }, select: { id: true } }),
      this.prisma.order.findMany({ where: { tenantId, status: 'COMPLETED', createdAt: { gte: since } }, select: { createdAt: true } }),
      this.prisma.orderItem.findMany({
        where: { order: { tenantId, status: 'COMPLETED', createdAt: { gte: since } } },
        select: { productId: true, name: true, quantity: true, orderId: true, order: { select: { createdAt: true, customerId: true } } },
      }),
      this.prisma.store.findUnique({ where: { tenantId }, select: { timezone: true, city: true } }),
    ]);
    const ok = new Set(consented.map((c) => c.id));
    const lapsedIds = last.filter((r) => isLapsed(r._max.createdAt, days, now)).map((r) => r.customerId);
    const hours = ordersByHour(
      orders.map((o) => o.createdAt),
      storeTimezone(store),
    );
    return {
      lapsedDays: days,
      windowDays: INSIGHTS_WINDOW_DAYS,
      customers: last.length,
      active: last.length - lapsedIds.length,
      lapsed: lapsedIds.length,
      lapsedWithConsent: lapsedIds.filter((id) => ok.has(id)).length,
      topItems: topItems(
        lines.map((l) => ({ productId: l.productId, name: l.name, quantity: l.quantity, orderId: l.orderId, createdAt: l.order.createdAt, customerId: l.order.customerId })),
        10,
      ),
      hours,
      peakHour: peakHour(hours),
      orders: orders.length,
    };
  }
}
