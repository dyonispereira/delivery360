import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  COURIER_FEEDBACK_TAGS,
  customerScore,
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
/** Cliente "Balcão" (venda sem cadastro do PDV) não entra na carteira. */
const HIDDEN_PHONES = ['balcao'];

interface Agg {
  completedOrders: number;
  spentCents: number;
  lastOrderAt: Date | null;
  customerCancels: number;
  storeCancels: number;
  complaints: number;
  praises: number;
}
const emptyAgg = (): Agg => ({ completedOrders: 0, spentCents: 0, lastOrderAt: null, customerCancels: 0, storeCancels: 0, complaints: 0, praises: 0 });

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
    };
    return { row, factors: s.factors };
  }

  /** Clientes que já pediram (ou têm fiado), com o score. Busca por nome ou telefone; filtro por faixa. */
  async list(tenantId: string, search?: string, band?: ScoreBand): Promise<CustomerWalletRow[]> {
    const q = search?.trim();
    const digits = q?.replace(/\D/g, '');
    const customers = await this.prisma.customer.findMany({
      where: {
        tenantId,
        phone: { notIn: HIDDEN_PHONES },
        OR: [{ orders: { some: {} } }, { fiadoCharges: { some: {} } }],
        ...(q ? { AND: [{ OR: [{ name: { contains: q, mode: 'insensitive' as const } }, ...(digits ? [{ phone: { contains: digits } }] : [])] }] } : {}),
      },
      select: { id: true, name: true, phone: true },
      orderBy: { createdAt: 'desc' },
      take: 1000,
    });
    const [w, { map, fiado }] = await Promise.all([this.weights(tenantId), this.aggregate(tenantId, customers.map((c) => c.id))]);
    const now = Date.now();
    return customers
      .map((c) => this.row(c, map.get(c.id)!, fiado.get(c.id), w, now).row)
      .filter((r) => !band || r.band === band)
      .sort((a, b) => b.spentCents - a.spentCents || b.score - a.score);
  }

  async detail(tenantId: string, id: string): Promise<CustomerWalletDetail> {
    const c = await this.prisma.customer.findFirst({ where: { id, tenantId }, select: { id: true, name: true, phone: true, createdAt: true } });
    if (!c) throw new NotFoundException('Cliente não encontrado.');
    const [w, { map, fiado }, orders, attempts] = await Promise.all([
      this.weights(tenantId),
      this.aggregate(tenantId, [id]),
      this.prisma.order.findMany({
        where: { tenantId, customerId: id },
        orderBy: { createdAt: 'desc' },
        take: 30,
        select: {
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
    ]);
    const { row, factors } = this.row(c, map.get(id)!, fiado.get(id), w, Date.now());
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
      })),
      feedbacks: attempts.map((a) => ({ orderNumber: a.order.number, createdAt: a.createdAt.toISOString(), courierName: a.courierName, tags: a.customerTags, note: a.customerNote })),
    };
  }
}
