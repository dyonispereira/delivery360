import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  cardWithCourier,
  cashWithCourier,
  type CourierSettlementDelivery,
  type CourierSettlementDone,
  type CourierSettlementView,
  drawerMoves,
  feeOwed,
  nothingToSettle,
  SETTLEMENT_WINDOW_DAYS,
  type SettlementPayout,
  settlementTotals,
  settlePayments,
  type WalletBalance,
} from '@delivery360/shared';
import { PdvPhoneService } from '../cardapio/pdv-phone.service';
import { PdvService } from '../cardapio/pdv.service';
import { AuditService } from '../core/audit.service';
import { EventsService } from '../core/events.service';
import { GestaoSyncService } from '../gestao/gestao-sync.service';
import { PrismaService } from '../prisma/prisma.service';
import { CourierPushService } from './courier-push.service';
import { CourierSettlementDto } from './entregas.dto';

type Db = Prisma.TransactionClient | PrismaService;
type CourierRef = { id: string; settleFrom: Date };

const brl = (c: number) => `R$ ${(c / 100).toFixed(2).replace('.', ',')}`;

/** Entrega ainda não acertada, com o que falta para receber o pedido por telefone no caixa. */
type Delivery = CourierSettlementDelivery & { status: Prisma.OrderGetPayload<object>['status']; customerId: string; pendingPaymentId: string | null };

/**
 * Acerto do motoboy: quanto ele recebeu em dinheiro e precisa devolver, menos o que ganhou, com baixa de uma vez.
 *
 * De onde sai cada número:
 * - entregas e valor por entrega: evento `entrega.concluida` (congelado na conclusão, com acréscimo);
 * - o que a loja ainda deve: o lançamento 6.1 do financeiro, quando já existe (pago à mão não conta de novo);
 * - gorjetas: as que ainda não foram repassadas.
 *
 * O dinheiro não conta duas vezes: a venda do site já foi para o financeiro na entrega, então entra na gaveta como
 * suprimento; a do telefone só vira recebida aqui, pelo mesmo caminho do "Receber" do caixa.
 */
@Injectable()
export class CourierSettlementService {
  private readonly log = new Logger(CourierSettlementService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pdv: PdvService,
    private readonly phone: PdvPhoneService,
    private readonly events: EventsService,
    private readonly audit: AuditService,
    private readonly sync: GestaoSyncService,
    private readonly push: CourierPushService,
  ) {}

  async view(tenantId: string): Promise<CourierSettlementView> {
    const [couriers, session, recent] = await Promise.all([
      this.prisma.courier.findMany({ where: { tenantId }, orderBy: { name: 'asc' }, select: { id: true, name: true, pixKey: true, active: true, settleFrom: true } }),
      this.prisma.cashSession.findUnique({ where: { openKey: tenantId }, select: { id: true } }),
      this.prisma.courierSettlement.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'desc' },
        take: 20,
        include: { courier: { select: { name: true } }, _count: { select: { items: true } } },
      }),
    ]);
    const [deliveries, tips] = await Promise.all([
      this.openDeliveries(this.prisma, tenantId, couriers),
      this.prisma.tip.groupBy({ by: ['courierId'], where: { tenantId, status: 'PAID', paidOutAt: null }, _sum: { amountCents: true }, _count: { _all: true } }),
    ]);
    const tipsOf = new Map(tips.map((t) => [t.courierId, { cents: t._sum.amountCents ?? 0, count: t._count._all }]));
    return {
      cashOpen: !!session,
      couriers: couriers
        .map(({ settleFrom, ...courier }) => {
          const mine = deliveries.get(courier.id) ?? [];
          const tip = tipsOf.get(courier.id);
          return {
            courier,
            since: this.since(settleFrom).toISOString(),
            ...settlementTotals(mine, tip?.cents ?? 0),
            tipsCount: tip?.count ?? 0,
            deliveries: mine.map(({ status: _s, customerId: _c, pendingPaymentId: _p, ...d }) => d),
          };
        })
        .filter((r) => r.courier.active || !nothingToSettle(r)),
      recent: recent.map(({ courier, _count, ...s }) => this.done(s, courier.name, _count.items)),
    };
  }

  /** Dá baixa em tudo o que está em aberto com o motoboy. Tudo ou nada; duas telas ao mesmo tempo, só uma vence. */
  async settle(tenantId: string, userId: string, courierId: string, dto: CourierSettlementDto): Promise<CourierSettlementDone> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    const who = user?.name.trim().split(/\s+/).slice(0, 2).join(' ') || null;
    const done = await this.prisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM couriers WHERE id = ${courierId}::uuid AND tenant_id = ${tenantId}::uuid FOR NO KEY UPDATE`;
        if (!locked.length) throw new NotFoundException('Motoboy não encontrado.');
        const courier = await tx.courier.findUniqueOrThrow({ where: { id: courierId }, select: { id: true, name: true, settleFrom: true } });
        const session = await this.pdv.lockForSaleIfAny(tx, tenantId);
        const deliveries = (await this.openDeliveries(tx, tenantId, [courier])).get(courierId) ?? [];
        const tips = await tx.tip.findMany({ where: { tenantId, courierId, status: 'PAID', paidOutAt: null }, select: { id: true, amountCents: true } });
        const totals = settlementTotals(deliveries, tips.reduce((s, t) => s + t.amountCents, 0));

        if (nothingToSettle(totals)) throw new ConflictException(`Não há nada a acertar com ${courier.name}.`);
        if (totals.netCents !== dto.netCents || totals.cashCents !== dto.cashCents || deliveries.length !== dto.deliveriesCount) {
          throw new ConflictException('Os valores mudaram desde que a tela abriu. Confira de novo antes de dar baixa.');
        }
        if (!!session !== dto.cashOpen) {
          throw new ConflictException(`O caixa ${session ? 'foi aberto' : 'foi fechado'} depois que a tela abriu. Confira de novo antes de dar baixa.`);
        }
        const payout: SettlementPayout | null = totals.netCents < 0 ? (dto.payout ?? null) : null;
        if (totals.netCents < 0 && !payout) throw new BadRequestException('Escolha como a loja paga o motoboy: dinheiro ou Pix.');
        const phoneCash = deliveries.filter((d) => d.viaPhone && d.cashCents > 0);
        if (phoneCash.length && !session) {
          throw new ConflictException('Abra o caixa antes: há pedidos por telefone pagos em dinheiro para receber.');
        }

        if (session) await this.moveDrawer(tx, { tenantId, userId, who, session, courier, totals, phoneCash, payout: payout ?? 'DINHEIRO', deliveries });

        const settlement = await tx.courierSettlement.create({
          data: {
            tenantId,
            courierId,
            ...totals,
            payout,
            sessionId: session?.id ?? null,
            userId,
            userName: who,
            items: { create: deliveries.map((d) => ({ orderId: d.orderId, cashCents: d.cashCents, feeCents: d.feeCents })) },
          },
        });
        const tipIds = tips.map((t) => t.id);
        if (tipIds.length) {
          const { count } = await tx.tip.updateMany({ where: { id: { in: tipIds }, paidOutAt: null }, data: { paidOutAt: new Date(), paidOutBy: userId, settlementId: settlement.id } });
          if (count !== tipIds.length) throw new ConflictException('As gorjetas acabaram de ser repassadas em outra tela. Confira de novo antes de dar baixa.');
          await this.events.publish(tenantId, 'gorjeta.repassada', { courierId, tipIds, amountCents: totals.tipsCents }, tx);
        }
        const paid = deliveries.filter((d) => d.feeCents > 0).map((d) => d.orderId);
        if (paid.length) {
          await this.events.publish(tenantId, 'acerto.motoboy', { settlementId: settlement.id, courierId, orderIds: paid, amountCents: totals.feesCents, method: payout ?? 'DINHEIRO', userName: who }, tx);
        }
        await this.audit.log(
          { tenantId, userId, action: 'courier.settle', entity: 'courier', entityId: courierId, after: { settlementId: settlement.id, ...totals, payout, sessionId: session?.id ?? null, orders: deliveries.map((d) => d.number), tipIds } },
          tx,
        );
        return this.done(settlement, courier.name, deliveries.length);
      },
      { timeout: 30_000 },
    );
    // Baixa o 6.1 já, sem esperar a rotina: nesse meio tempo Contas a pagar deixaria pagar a mesma entrega de novo.
    // Se falhar, o acerto vale e a rotina do financeiro tenta de novo.
    await this.sync.processPending(tenantId).catch((e) => this.log.warn(`Financeiro do acerto fica para a próxima rodada: ${(e as Error).message}`));
    void this.push.settled(tenantId, courierId, done).catch(() => 0);
    return done;
  }

  /** Saldo do motoboy com a loja, para a carteira do app: a mesma conta que a loja vê aqui. */
  async balance(tenantId: string, courier: CourierRef): Promise<WalletBalance> {
    const [deliveries, tips] = await Promise.all([
      this.openDeliveries(this.prisma, tenantId, [courier]).then((m) => m.get(courier.id) ?? []),
      this.prisma.tip.aggregate({ where: { tenantId, courierId: courier.id, status: 'PAID', paidOutAt: null }, _sum: { amountCents: true }, _count: { _all: true } }),
    ]);
    // Entrega já paga em Contas a pagar segue na lista até o acerto, mas não é mais valor a receber.
    const feeOf = new Map(deliveries.filter((d) => d.feeCents > 0).map((d) => [d.orderId, d.feeCents]));
    const bonus = await this.prisma.order.findMany({ where: { id: { in: [...feeOf.keys()] } }, select: { id: true, courierBonusCents: true } });
    return {
      ...settlementTotals(deliveries, tips._sum.amountCents ?? 0),
      since: this.since(courier.settleFrom).toISOString(),
      deliveries: feeOf.size,
      // Valor corrigido para menos em Contas a pagar: o acréscimo nunca passa do que ele tem a receber.
      bonusCents: bonus.reduce((s, o) => s + Math.min(o.courierBonusCents ?? 0, feeOf.get(o.id)!), 0),
      tipsCount: tips._count._all,
      cashOrders: deliveries.filter((d) => d.cashCents > 0).length,
    };
  }

  /** Lança o acerto no caixa aberto: recebe os pedidos por telefone e registra o suprimento e a sangria. */
  private async moveDrawer(
    tx: Prisma.TransactionClient,
    a: {
      tenantId: string;
      userId: string;
      who: string | null;
      session: Prisma.CashSessionGetPayload<object>;
      courier: { name: string };
      totals: ReturnType<typeof settlementTotals>;
      phoneCash: Delivery[];
      deliveries: Delivery[];
      payout: SettlementPayout;
    },
  ) {
    for (const d of a.phoneCash) {
      await this.phone.registerReceipt(tx, {
        tenantId: a.tenantId,
        userId: a.userId,
        who: a.who,
        sessionId: a.session.id,
        order: { id: d.orderId, number: d.number, status: d.status, customerId: d.customerId },
        paymentId: d.pendingPaymentId!,
        courier: a.courier.name,
        settled: settlePayments(d.cashCents, [{ key: 'CASH', amountCents: d.cashCents }]),
        main: 'CASH_ON_DELIVERY',
      });
    }
    const { supplyCents, withdrawCents } = drawerMoves(a.totals, a.phoneCash.reduce((s, d) => s + d.cashCents, 0), a.payout);
    const move = (kind: 'SUPRIMENTO' | 'SANGRIA', amountCents: number, reason: string) =>
      tx.cashMovement.create({ data: { tenantId: a.tenantId, sessionId: a.session.id, kind, amountCents, reason, userId: a.userId, userName: a.who } });
    if (supplyCents > 0) {
      const orders = a.deliveries.filter((d) => !d.viaPhone && d.cashCents > 0).length;
      await move('SUPRIMENTO', supplyCents, `Acerto do motoboy ${a.courier.name}: dinheiro de ${orders} pedido(s)`);
    }
    if (withdrawCents > 0) {
      const drawer = await this.pdv.expectedCash(tx, a.session);
      if (withdrawCents > drawer) {
        throw new ConflictException(`A gaveta deveria ter ${brl(drawer)} em dinheiro e o motoboy tem ${brl(withdrawCents)} a receber. Pague a diferença por Pix ou coloque dinheiro no caixa antes.`);
      }
      await move('SANGRIA', withdrawCents, `Acerto do motoboy ${a.courier.name}: entregas e gorjetas`);
    }
  }

  since(settleFrom: Date) {
    const oldest = new Date(Date.now() - SETTLEMENT_WINDOW_DAYS * 86_400_000);
    return settleFrom > oldest ? settleFrom : oldest;
  }

  /** Entregas concluídas de cada motoboy que ainda não entraram em nenhum acerto, da mais antiga para a mais nova. */
  private async openDeliveries(db: Db, tenantId: string, couriers: CourierRef[]): Promise<Map<string, Delivery[]>> {
    const result = new Map<string, Delivery[]>();
    if (!couriers.length) return result;
    const since = new Map(couriers.map((c) => [c.id, this.since(c.settleFrom)]));
    const oldest = new Date(Math.min(...[...since.values()].map((d) => d.getTime())));
    const events = await db.domainEvent.findMany({
      where: {
        tenantId,
        type: 'entrega.concluida',
        createdAt: { gte: oldest },
        ...(couriers.length === 1 ? { payload: { path: ['courierId'], equals: couriers[0].id } } : {}),
      },
      orderBy: { createdAt: 'asc' },
      select: { payload: true, createdAt: true },
    });
    // Uma vez por pedido (a última conclusão vale), como a chave do 6.1 no financeiro.
    const byOrder = new Map<string, { courierId: string; feeCents: number; at: Date }>();
    for (const { payload, createdAt } of events) {
      const p = payload as { orderId?: string; courierId?: string; courierFeeCents?: number };
      const from = p.courierId ? since.get(p.courierId) : undefined;
      if (!p.orderId || !p.courierId || !from || createdAt < from) continue;
      byOrder.set(p.orderId, { courierId: p.courierId, feeCents: Number(p.courierFeeCents ?? 0), at: createdAt });
    }
    const ids = [...byOrder.keys()];
    if (!ids.length) return result;
    const [orders, entries] = await Promise.all([
      db.order.findMany({
        where: { tenantId, id: { in: ids }, courierSettlementItem: null },
        select: {
          id: true, number: true, status: true, customerId: true, customerName: true, paymentMethod: true, totalCents: true, viaPhone: true,
          payments: { where: { provider: 'offline', status: 'PENDING' }, orderBy: { createdAt: 'desc' }, take: 1, select: { id: true } },
        },
      }),
      db.financialEntry.findMany({
        where: { tenantId, externalKey: { in: [...byOrder].map(([id, d]) => `delivery:${id}:${d.courierId}`) } },
        select: { externalKey: true, status: true, amountCents: true },
      }),
    ]);
    const entryOf = new Map(entries.map((e) => [e.externalKey, e]));
    for (const o of orders) {
      const d = byOrder.get(o.id)!;
      const pendingPaymentId = o.payments[0]?.id ?? null;
      const situation = { ...o, paymentPending: !!pendingPaymentId };
      const list = result.get(d.courierId) ?? [];
      list.push({
        orderId: o.id,
        number: o.number,
        deliveredAt: d.at.toISOString(),
        customerName: o.customerName,
        paymentMethod: o.paymentMethod,
        viaPhone: o.viaPhone,
        cashCents: cashWithCourier(situation),
        cardCents: cardWithCourier(situation),
        feeCents: feeOwed(d.feeCents, entryOf.get(`delivery:${o.id}:${d.courierId}`)),
        status: o.status,
        customerId: o.customerId,
        pendingPaymentId,
      });
      result.set(d.courierId, list);
    }
    for (const list of result.values()) list.sort((a, b) => a.deliveredAt.localeCompare(b.deliveredAt));
    return result;
  }

  private done(s: Prisma.CourierSettlementGetPayload<object>, courierName: string, deliveriesCount: number): CourierSettlementDone {
    return {
      id: s.id,
      courierName,
      deliveriesCount,
      cashCents: s.cashCents,
      cardCents: s.cardCents,
      feesCents: s.feesCents,
      tipsCents: s.tipsCents,
      netCents: s.netCents,
      payout: s.payout as SettlementPayout | null,
      inCashSession: !!s.sessionId,
      userName: s.userName,
      createdAt: s.createdAt.toISOString(),
    };
  }
}
