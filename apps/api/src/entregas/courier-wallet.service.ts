import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  CASH_TIP_DAYS,
  type CourierWallet,
  localAt,
  localDay,
  type SettlementPayout,
  storeTimezone,
  walletPeriod,
  walletRange,
  walletSum,
  type WalletDayView,
  type WalletDelivery,
  type WalletReceipt,
} from '@delivery360/shared';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CourierSettlementService } from './courier-settlement.service';

type CourierRef = { id: string; tenantId: string; settleFrom: Date };
/** O dia aberto na carteira vai até o começo do mês; a folga cobre a virada. */
const MAX_DAYS_BACK = 62;

/**
 * Entregas do motoboy desde `from`, uma por pedido (a última conclusão vale, como no financeiro).
 *
 * O valor sai do lançamento 6.1 quando ele existe (corrigido em Contas a pagar vale o corrigido; cancelado vale zero);
 * antes disso, do evento da conclusão. Mudar o valor por entrega no cadastro não muda o que já foi feito.
 */
export async function courierEarnings(prisma: PrismaService, courier: { id: string; tenantId: string }, from: Date, tz: string, settleSince: Date): Promise<WalletDelivery[]> {
  const events = await prisma.domainEvent.findMany({
    where: { tenantId: courier.tenantId, type: 'entrega.concluida', createdAt: { gte: from }, payload: { path: ['courierId'], equals: courier.id } },
    orderBy: { createdAt: 'asc' },
    select: { payload: true, createdAt: true },
  });
  const byOrder = new Map<string, { feeCents: number; at: Date; byStore: boolean }>();
  for (const { payload, createdAt } of events) {
    const p = payload as { orderId?: string; courierFeeCents?: number; manual?: boolean };
    if (p.orderId) byOrder.set(p.orderId, { feeCents: Number(p.courierFeeCents ?? 0), at: createdAt, byStore: !!p.manual });
  }
  const ids = [...byOrder.keys()];
  if (!ids.length) return [];
  const [orders, entries] = await Promise.all([
    prisma.order.findMany({
      where: { tenantId: courier.tenantId, id: { in: ids } },
      select: {
        id: true, number: true, deliveryZoneName: true, paymentMethod: true, courierBonusCents: true,
        tip: { select: { courierId: true, status: true, amountCents: true, paidOutAt: true } },
        courierCashTips: { where: { courierId: courier.id }, select: { amountCents: true } },
        courierSettlementItem: { select: { settlement: { select: { courierId: true } } } },
      },
    }),
    prisma.financialEntry.findMany({
      where: { tenantId: courier.tenantId, externalKey: { in: ids.map((id) => `delivery:${id}:${courier.id}`) } },
      select: { externalKey: true, status: true, amountCents: true },
    }),
  ]);
  const entryOf = new Map(entries.map((e) => [e.externalKey, e]));
  return orders
    .map((o): WalletDelivery => {
      const d = byOrder.get(o.id)!;
      const entry = entryOf.get(`delivery:${o.id}:${courier.id}`);
      const feeCents = entry?.status === 'CANCELLED' ? 0 : (entry?.amountCents ?? d.feeCents);
      const tip = o.tip?.status === 'PAID' && o.tip.courierId === courier.id ? o.tip : null;
      const paid = feeCents === 0 || entry?.status === 'PAID' || o.courierSettlementItem?.settlement.courierId === courier.id;
      return {
        orderId: o.id,
        number: o.number,
        zone: o.deliveryZoneName,
        at: d.at.toISOString(),
        day: localDay(d.at, tz),
        feeCents,
        bonusCents: Math.min(o.courierBonusCents ?? 0, feeCents),
        feeState: paid ? 'PAID' : d.at >= settleSince ? 'OPEN' : 'OUTSIDE',
        tipPixCents: tip?.amountCents ?? 0,
        tipPixPaid: !!tip?.paidOutAt,
        tipCashCents: o.courierCashTips[0]?.amountCents ?? 0,
        paidInCash: o.paymentMethod === 'CASH_ON_DELIVERY',
        byStore: d.byStore,
      };
    })
    .sort((a, b) => b.at.localeCompare(a.at));
}

/** Carteira do motoboy no app: saldo com a loja, ganhos por período, acertos e a gorjeta em dinheiro que ele anota. */
@Injectable()
export class CourierWalletService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settlements: CourierSettlementService,
  ) {}

  async wallet(courier: CourierRef): Promise<CourierWallet> {
    const tz = await this.timezone(courier.tenantId);
    const today = localDay(new Date(), tz);
    const tipFrom = this.tipFrom();
    const week = localAt(walletRange('semana', today).from, 0, tz);
    const month = localAt(walletRange('mes', today).from, 0, tz);
    const from = new Date(Math.min(week.getTime(), month.getTime(), tipFrom.getTime()));
    const [balance, items, settlements] = await Promise.all([
      this.settlements.balance(courier.tenantId, courier),
      courierEarnings(this.prisma, courier, from, tz, this.settlements.since(courier.settleFrom)),
      this.prisma.courierSettlement.findMany({ where: { tenantId: courier.tenantId, courierId: courier.id }, orderBy: { createdAt: 'desc' }, take: 60, include: { _count: { select: { items: true } } } }),
    ]);
    return {
      today,
      balance,
      periods: { dia: walletPeriod('dia', today, items), semana: walletPeriod('semana', today, items), mes: walletPeriod('mes', today, items) },
      settlements: settlements.map(({ _count, ...s }) => settlementView(s, _count.items)),
      tippable: items.filter((d) => new Date(d.at) >= tipFrom).map(({ orderId, number, zone, at, tipCashCents }) => ({ orderId, number, zone, at, tipCashCents })),
    };
  }

  /** As entregas de um dia (no fuso da loja). */
  async day(courier: CourierRef, day: string): Promise<WalletDayView> {
    const tz = await this.timezone(courier.tenantId);
    const from = localAt(day, 0, tz);
    if (Number.isNaN(from.getTime()) || localDay(from, tz) !== day) throw new BadRequestException('Dia inválido.');
    if (Date.now() - from.getTime() > MAX_DAYS_BACK * 86_400_000) throw new BadRequestException('Este dia é antigo demais para abrir aqui.');
    const items = (await courierEarnings(this.prisma, courier, from, tz, this.settlements.since(courier.settleFrom))).filter((d) => d.day === day);
    return { day, ...walletSum(items), items };
  }

  /** Comprovante de um acerto. Só do próprio motoboy. */
  async receipt(courier: CourierRef, id: string): Promise<WalletReceipt> {
    const found = await this.prisma.courierSettlement.findFirst({
      where: { id, courierId: courier.id, tenantId: courier.tenantId },
      include: {
        items: { include: { order: { select: { number: true, deliveryZoneName: true, deliveredAt: true } } } },
        tips: { select: { orderId: true, amountCents: true, order: { select: { number: true } } } },
      },
    });
    if (!found) throw new NotFoundException('Acerto não encontrado.');
    const { items, tips, ...s } = found;
    const tipOf = new Map(tips.map((t) => [t.orderId, t.amountCents]));
    const inside = new Set(items.map((i) => i.orderId));
    return {
      ...settlementView(s, items.length),
      items: items
        .map((i) => ({ orderId: i.orderId, number: i.order.number, zone: i.order.deliveryZoneName, at: i.order.deliveredAt?.toISOString() ?? null, feeCents: i.feeCents, cashCents: i.cashCents, tipCents: tipOf.get(i.orderId) ?? 0 }))
        .sort((a, b) => b.number - a.number),
      otherTips: tips.filter((t) => !inside.has(t.orderId)).map((t) => ({ number: t.order.number, amountCents: t.amountCents })),
    };
  }

  /** Anota (ou corrige) a gorjeta em dinheiro de uma entrega dele. Uma por entrega; não mexe no acerto nem no financeiro. */
  async setCashTip(courier: CourierRef, orderId: string, amountCents: number) {
    const done = await this.prisma.domainEvent.findFirst({
      where: {
        tenantId: courier.tenantId,
        type: 'entrega.concluida',
        createdAt: { gte: this.tipFrom() },
        AND: [{ payload: { path: ['courierId'], equals: courier.id } }, { payload: { path: ['orderId'], equals: orderId } }],
      },
      select: { id: true },
    });
    if (!done) throw new NotFoundException(`Só dá para anotar gorjeta de uma entrega sua dos últimos ${CASH_TIP_DAYS} dias.`);
    await this.prisma.courierCashTip.upsert({
      where: { courierId_orderId: { courierId: courier.id, orderId } },
      create: { courierId: courier.id, orderId, amountCents },
      update: { amountCents },
    });
    return { ok: true };
  }

  async removeCashTip(courier: CourierRef, orderId: string) {
    await this.prisma.courierCashTip.deleteMany({ where: { courierId: courier.id, orderId } });
    return { ok: true };
  }

  private tipFrom() {
    return new Date(Date.now() - CASH_TIP_DAYS * 86_400_000);
  }

  private async timezone(tenantId: string) {
    return storeTimezone(await this.prisma.store.findUnique({ where: { tenantId }, select: { city: true, timezone: true } }));
  }
}

function settlementView(s: Prisma.CourierSettlementGetPayload<object>, deliveries: number) {
  return {
    id: s.id,
    createdAt: s.createdAt.toISOString(),
    deliveries,
    cashCents: s.cashCents,
    cardCents: s.cardCents,
    feesCents: s.feesCents,
    tipsCents: s.tipsCents,
    netCents: s.netCents,
    payout: s.payout as SettlementPayout | null,
    userName: s.userName,
  };
}
