import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CALL_OFFER_MS,
  CALL_OFFER_PUSH_MS,
  CALL_PENDING_MS,
  callPhase,
  COURIER_PUSH_REACH_MS,
  nextCallCourier,
  splitBonus,
  type CallStatus,
  type OfferResponse,
} from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { EntregasService } from './entregas.service';
import { CourierPushService } from './courier-push.service';
import { backgroundJobsEnabled } from '../config/background-jobs';

type Tx = Prisma.TransactionClient;

export interface DeliveryCallView {
  id: string;
  status: CallStatus;
  phase: 'NEAR' | 'WIDE' | 'PENDING' | null;
  orders: { id: string; number: number; customerName: string; neighborhood: string | null }[];
  bonusCents: number;
  round: number;
  createdAt: string;
  roundStartedAt: string;
  /** Até quando a rodada chama antes de ir para a pendência. */
  pendingAtMs: number;
  courierName: string | null;
  acceptedAt: string | null;
  /** Quem está com a oferta tocando agora. */
  ringing: { courierName: string; expiresAt: string; distanceM: number | null } | null;
  tries: { courierName: string; response: OfferResponse | null; distanceM: number | null; round: number }[];
  userName: string | null;
}

export interface CourierOfferView {
  offerId: string;
  callId: string;
  expiresAt: string;
  distanceM: number | null;
  orders: { number: number; neighborhood: string | null; city: string | null }[];
  /** Valor estimado: o que a loja paga por entrega ao motoboy x pedidos + acréscimo. */
  feeCents: number;
  bonusCents: number;
}

/**
 * Chamada de motoboy com aceite (itens 05 e 06), dentro da loja.
 * O motoboy também recebe o aviso no celular (app fechado); sem ninguém no mapa, a fila chama quem está com o app
 * fechado e os avisos ligados (90 s para responder). Uma oferta por vez; recusou ou passou o prazo (45 s), vai para o próximo mais perto. Até 5 min só os
 * de perto; depois todos; 10 min sem aceite = pendência. O aceite é atômico: a chamada só tem um dono e
 * vira um lote travado (só o suporte troca o motoboy).
 *
 * A fila anda sozinha a cada 5 s (fora dos testes) e também quando o painel ou o app do motoboy consultam.
 */
@Injectable()
export class DeliveryCallService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(DeliveryCallService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly entregas: EntregasService,
    private readonly push: CourierPushService,
  ) {}

  onModuleInit() {
    if (!backgroundJobsEnabled()) return;
    this.timer = setInterval(() => void this.tickAll().catch((e) => this.log.error(e)), 5_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tickAll() {
    if (this.running) return;
    this.running = true;
    try {
      const tenants = await this.prisma.deliveryCall.findMany({ where: { status: { in: ['OPEN', 'PENDING'] } }, distinct: ['tenantId'], select: { tenantId: true } });
      for (const t of tenants) await this.advance(t.tenantId);
    } finally {
      this.running = false;
    }
  }

  // ---------- Loja ----------

  /** A loja pede um motoboy para estes pedidos de entrega (ainda sem motoboy). */
  async request(tenantId: string, userId: string, orderIds: string[], bonusCents = 0, now = new Date()) {
    const ids = [...new Set(orderIds)];
    const orders = await this.prisma.order.findMany({ where: { tenantId, id: { in: ids } }, select: { id: true, number: true, type: true, status: true, batchId: true } });
    if (orders.length !== ids.length) throw new NotFoundException('Pedido não encontrado.');
    const bad = orders.find((o) => o.type !== 'DELIVERY' || !['IN_PREPARATION', 'READY'].includes(o.status) || o.batchId);
    if (bad) throw new ConflictException(`O pedido #${bad.number} não pode ser chamado: precisa ser entrega, em preparo ou pronto e sem motoboy.`);
    const busy = await this.prisma.deliveryCall.findFirst({ where: { tenantId, status: { in: ['OPEN', 'PENDING'] }, orderIds: { hasSome: ids } }, select: { id: true } });
    if (busy) throw new ConflictException('Já existe uma chamada aberta para este pedido.');
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    const call = await this.prisma.deliveryCall.create({
      data: { tenantId, orderIds: ids, bonusCents, userId, userName: user?.name ?? null, roundStartedAt: now, createdAt: now },
    });
    await this.audit.log({ tenantId, userId, action: 'delivery_call.create', entity: 'delivery_call', entityId: call.id, after: { orderIds: ids, bonusCents } });
    await this.advance(tenantId, now);
    return this.view(tenantId, call.id, now);
  }

  /** Pendência: a loja muda o acréscimo e chama de novo (os prazos recomeçam). */
  async resend(tenantId: string, userId: string, callId: string, bonusCents: number, now = new Date()) {
    const call = await this.prisma.deliveryCall.findFirst({ where: { id: callId, tenantId } });
    if (!call) throw new NotFoundException('Chamada não encontrada.');
    if (call.status !== 'PENDING' && call.status !== 'OPEN') throw new ConflictException('Esta chamada já foi aceita ou cancelada.');
    await this.prisma.$transaction(async (tx) => {
      await tx.deliveryCallOffer.updateMany({ where: { callId, response: null }, data: { response: 'CLOSED', respondedAt: now } });
      await tx.deliveryCall.update({ where: { id: callId }, data: { status: 'OPEN', bonusCents, round: { increment: 1 }, roundStartedAt: now, pendingAt: null } });
      await this.audit.log({ tenantId, userId, action: 'delivery_call.resend', entity: 'delivery_call', entityId: callId, before: { bonusCents: call.bonusCents }, after: { bonusCents } }, tx);
    });
    await this.advance(tenantId, now);
    return this.view(tenantId, callId, now);
  }

  async cancel(tenantId: string, userId: string, callId: string, now = new Date()) {
    const { count } = await this.prisma.deliveryCall.updateMany({ where: { id: callId, tenantId, status: { in: ['OPEN', 'PENDING'] } }, data: { status: 'CANCELLED' } });
    if (!count) throw new ConflictException('Esta chamada já foi aceita ou cancelada.');
    await this.prisma.deliveryCallOffer.updateMany({ where: { callId, response: null }, data: { response: 'CLOSED', respondedAt: now } });
    await this.audit.log({ tenantId, userId, action: 'delivery_call.cancel', entity: 'delivery_call', entityId: callId });
    return { ok: true };
  }

  /** Chamadas abertas e pendentes, e as aceitas nas últimas 2 horas. */
  async list(tenantId: string, now = new Date()): Promise<DeliveryCallView[]> {
    await this.advance(tenantId, now);
    const calls = await this.prisma.deliveryCall.findMany({
      where: { tenantId, OR: [{ status: { in: ['OPEN', 'PENDING'] } }, { status: 'ACCEPTED', acceptedAt: { gte: new Date(now.getTime() - 2 * 3600_000) } }] },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    return Promise.all(calls.map((c) => this.view(tenantId, c.id, now)));
  }

  async view(tenantId: string, callId: string, now = new Date()): Promise<DeliveryCallView> {
    const c = await this.prisma.deliveryCall.findFirst({
      where: { id: callId, tenantId },
      include: { offers: { orderBy: { offeredAt: 'asc' }, include: { courier: { select: { name: true } } } } },
    });
    if (!c) throw new NotFoundException('Chamada não encontrada.');
    const [orders, courier] = await Promise.all([
      this.prisma.order.findMany({ where: { id: { in: c.orderIds } }, select: { id: true, number: true, customerName: true, deliveryZoneName: true }, orderBy: { number: 'asc' } }),
      c.courierId ? this.prisma.courier.findUnique({ where: { id: c.courierId }, select: { name: true } }) : null,
    ]);
    const ringing = c.offers.find((o) => o.response === null && o.expiresAt > now);
    return {
      id: c.id,
      status: c.status as CallStatus,
      phase: c.status === 'OPEN' ? callPhase(now.getTime() - c.roundStartedAt.getTime()) : null,
      orders: orders.map((o) => ({ id: o.id, number: o.number, customerName: o.customerName, neighborhood: o.deliveryZoneName })),
      bonusCents: c.bonusCents,
      round: c.round,
      createdAt: c.createdAt.toISOString(),
      roundStartedAt: c.roundStartedAt.toISOString(),
      pendingAtMs: c.roundStartedAt.getTime() + CALL_PENDING_MS,
      courierName: courier?.name ?? null,
      acceptedAt: c.acceptedAt?.toISOString() ?? null,
      ringing: ringing ? { courierName: ringing.courier.name, expiresAt: ringing.expiresAt.toISOString(), distanceM: ringing.distanceM } : null,
      tries: c.offers.map((o) => ({ courierName: o.courier.name, response: (o.response as OfferResponse | null) ?? null, distanceM: o.distanceM, round: o.round })),
      userName: c.userName,
    };
  }

  /**
   * Faz a fila andar: tira o que a loja já resolveu, vence ofertas sem resposta, manda a próxima e põe na pendência com 10 min.
   * Trava a chamada (FOR UPDATE) para dois servidores não oferecerem a mesma corrida ao mesmo tempo.
   */
  async advance(tenantId: string, now = new Date()) {
    const open = await this.prisma.deliveryCall.findMany({ where: { tenantId, status: { in: ['OPEN', 'PENDING'] } }, orderBy: { createdAt: 'asc' }, select: { id: true } });
    for (const { id } of open) {
      const offered = await this.prisma.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM delivery_calls WHERE id = ${id}::uuid AND status IN ('OPEN', 'PENDING') FOR UPDATE SKIP LOCKED`;
        if (!locked.length) return;
        if (!(await this.dropSettledOrders(tx, tenantId, id, now))) return;
        await tx.deliveryCallOffer.updateMany({ where: { callId: id, response: null, expiresAt: { lte: now } }, data: { response: 'EXPIRED', respondedAt: now } });
        const call = await tx.deliveryCall.findUniqueOrThrow({ where: { id }, include: { offers: true } });
        if (call.status !== 'OPEN') return;
        if (call.offers.some((o) => o.response === null)) return;
        const age = now.getTime() - call.roundStartedAt.getTime();
        if (callPhase(age) === 'PENDING') {
          await tx.deliveryCall.update({ where: { id }, data: { status: 'PENDING', pendingAt: now } });
          return;
        }
        const next = await this.pickCourier(tx, tenantId, call, age, now);
        if (!next) return;
        const expiresAt = new Date(now.getTime() + (next.closedApp ? CALL_OFFER_PUSH_MS : CALL_OFFER_MS));
        return tx.deliveryCallOffer.create({ data: { callId: id, courierId: next.courierId, round: call.round, distanceM: next.distanceM, offeredAt: now, expiresAt }, include: { call: true } });
      });
      // Só depois de gravar, e sem esperar: serviço de avisos lento não segura a fila.
      if (offered) void this.push.call(offered).catch(() => 0);
    }
  }

  /**
   * Pedido que não espera mais motoboy (atribuído à mão, cancelado, saiu ou foi entregue pelo painel) sai da chamada.
   * Sem nenhum pedido sobrando, a chamada é encerrada e para de tocar. Vale para qualquer caminho, porque a fila confere
   * a situação do pedido, e não quem mexeu nele. Só roda com a chamada travada; devolve false se ela foi encerrada.
   */
  private async dropSettledOrders(tx: Tx, tenantId: string, callId: string, now: Date) {
    const { orderIds } = await tx.deliveryCall.findUniqueOrThrow({ where: { id: callId }, select: { orderIds: true } });
    const waiting = await tx.order.findMany({
      where: { tenantId, id: { in: orderIds }, type: 'DELIVERY', status: { in: ['IN_PREPARATION', 'READY'] }, batchId: null },
      select: { id: true },
    });
    const left = orderIds.filter((id) => waiting.some((o) => o.id === id));
    if (left.length === orderIds.length) return true;
    const removed = orderIds.filter((id) => !left.includes(id));
    if (left.length) await tx.deliveryCall.update({ where: { id: callId }, data: { orderIds: left } });
    else {
      // Guarda os pedidos da chamada encerrada para o histórico.
      await tx.deliveryCall.update({ where: { id: callId }, data: { status: 'CANCELLED' } });
      await tx.deliveryCallOffer.updateMany({ where: { callId, response: null }, data: { response: 'CLOSED', respondedAt: now } });
    }
    await this.audit.log({ tenantId, action: left.length ? 'delivery_call.drop_orders' : 'delivery_call.auto_cancel', entity: 'delivery_call', entityId: callId, before: { orderIds }, after: { removed } }, tx);
    return left.length > 0;
  }

  private async pickCourier(tx: Tx, tenantId: string, call: { round: number; offers: { courierId: string; round: number }[] }, ageMs: number, now: Date) {
    const [store, couriers, ringing] = await Promise.all([
      tx.store.findUnique({ where: { tenantId }, select: { storeLat: true, storeLng: true } }),
      tx.courier.findMany({
        where: { tenantId, active: true, available: true, lastLocationAt: { gte: new Date(now.getTime() - COURIER_PUSH_REACH_MS) } },
        select: { id: true, active: true, available: true, lastLat: true, lastLng: true, lastLocationAt: true, batches: { where: { status: { in: ['ASSIGNED', 'OUT'] } }, select: { id: true }, take: 1 }, pushDevices: { where: { OR: [{ sessionId: null }, { session: { revokedAt: null, expiresAt: { gt: now } } }] }, select: { id: true }, take: 1 } },
      }),
      // Quem já está com outra oferta tocando não recebe duas ao mesmo tempo.
      tx.deliveryCallOffer.findMany({ where: { response: null, expiresAt: { gt: now }, call: { tenantId } }, select: { courierId: true } }),
    ]);
    const ringingIds = new Set(ringing.map((r) => r.courierId));
    return nextCallCourier({
      ageMs,
      now,
      store: store?.storeLat != null && store.storeLng != null ? { lat: store.storeLat, lng: store.storeLng } : null,
      tried: call.offers.filter((o) => o.round === call.round).map((o) => o.courierId),
      couriers: couriers.map((c) => ({ id: c.id, active: c.active, available: c.available, lat: c.lastLat, lng: c.lastLng, locationAt: c.lastLocationAt, busy: c.batches.length > 0 || ringingIds.has(c.id), push: c.pushDevices.length > 0 })),
    });
  }

  // ---------- Motoboy ----------

  /** Estado do motoboy para o app: disponível e a oferta tocando agora (se houver). */
  async courierState(accessToken: string, now = new Date()): Promise<{ available: boolean; offer: CourierOfferView | null }> {
    const courier = await this.entregas.courierByToken(accessToken);
    await this.advance(courier.tenantId, now);
    const offer = await this.prisma.deliveryCallOffer.findFirst({
      where: { courierId: courier.id, response: null, expiresAt: { gt: now }, call: { status: 'OPEN' } },
      include: { call: true },
    });
    if (!offer) return { available: courier.available, offer: null };
    const orders = await this.prisma.order.findMany({ where: { id: { in: offer.call.orderIds } }, select: { number: true, deliveryZoneName: true, addressCity: true }, orderBy: { number: 'asc' } });
    return {
      available: courier.available,
      offer: {
        offerId: offer.id,
        callId: offer.callId,
        expiresAt: offer.expiresAt.toISOString(),
        distanceM: offer.distanceM,
        orders: orders.map((o) => ({ number: o.number, neighborhood: o.deliveryZoneName, city: o.addressCity })),
        feeCents: courier.feeCents * orders.length + offer.call.bonusCents,
        bonusCents: offer.call.bonusCents,
      },
    };
  }

  /** "Disponível para chamadas" no app. Desligar com uma oferta tocando conta como recusa. */
  async setAvailable(accessToken: string, available: boolean, now = new Date()) {
    const courier = await this.entregas.courierByToken(accessToken);
    await this.prisma.courier.update({ where: { id: courier.id }, data: { available, availableAt: available ? now : null } });
    if (!available) await this.prisma.deliveryCallOffer.updateMany({ where: { courierId: courier.id, response: null }, data: { response: 'REFUSED', respondedAt: now } });
    await this.advance(courier.tenantId, now);
    return { available };
  }

  async refuse(accessToken: string, offerId: string, now = new Date()) {
    const courier = await this.entregas.courierByToken(accessToken);
    const { count } = await this.prisma.deliveryCallOffer.updateMany({ where: { id: offerId, courierId: courier.id, response: null }, data: { response: 'REFUSED', respondedAt: now } });
    if (!count) throw new ConflictException('Esta chamada não está mais com você.');
    await this.advance(courier.tenantId, now);
    return { ok: true };
  }

  /**
   * Aceite: tudo numa transação. Só vale a oferta tocando deste motoboy, dentro do prazo, numa chamada aberta;
   * a chamada passa para ACCEPTED uma única vez (dois aceites = o segundo recebe "outro motoboy já aceitou").
   * Vira um lote atribuído a ele (travado: só o suporte troca) e as outras ofertas são encerradas.
   */
  async accept(accessToken: string, offerId: string, now = new Date()) {
    const courier = await this.entregas.courierByToken(accessToken);
    const result = await this.entregas.withBatchNumber(async (tx) => {
      const offer = await tx.deliveryCallOffer.findFirst({ where: { id: offerId, courierId: courier.id }, include: { call: true } });
      if (!offer) throw new NotFoundException('Chamada não encontrada.');
      if (offer.response === 'ACCEPTED') return { batchId: offer.call.batchId, already: true };
      if (offer.response !== null || offer.expiresAt <= now) throw new ConflictException('O tempo para aceitar esta chamada acabou.');
      // Trava a chamada antes de ler os pedidos: a fila pode ter tirado algum deles agora há pouco.
      await tx.$queryRaw`SELECT id FROM delivery_calls WHERE id = ${offer.callId}::uuid FOR UPDATE`;
      const { orderIds } = await tx.deliveryCall.findUniqueOrThrow({ where: { id: offer.callId }, select: { orderIds: true } });
      const { count } = await tx.deliveryCall.updateMany({ where: { id: offer.callId, status: 'OPEN' }, data: { status: 'ACCEPTED', courierId: courier.id, acceptedAt: now } });
      if (!count) {
        // Dois toques no "Aceitar" do mesmo motoboy: o segundo devolve o que o primeiro já fez.
        const now2 = await tx.deliveryCall.findUnique({ where: { id: offer.callId }, select: { courierId: true, batchId: true, status: true } });
        if (now2?.status === 'ACCEPTED' && now2.courierId === courier.id) return { batchId: now2.batchId, already: true };
        throw new ConflictException('Outro motoboy já aceitou esta corrida.');
      }
      await tx.deliveryCallOffer.update({ where: { id: offer.id }, data: { response: 'ACCEPTED', respondedAt: now } });
      await tx.deliveryCallOffer.updateMany({ where: { callId: offer.callId, response: null }, data: { response: 'CLOSED', respondedAt: now } });
      const batch = await this.entregas.assignInTx(tx, courier.tenantId, offer.call.userId ?? courier.id, courier, orderIds);
      await tx.deliveryBatch.update({ where: { id: batch.id }, data: { callId: offer.callId } });
      await tx.deliveryCall.update({ where: { id: offer.callId }, data: { batchId: batch.id } });
      // Grava sempre (até zero): o acréscimo de uma chamada anterior do mesmo pedido não vale para esta.
      const parts = splitBonus(offer.call.bonusCents, orderIds.length);
      for (const [i, id] of orderIds.entries()) await tx.order.update({ where: { id }, data: { courierBonusCents: parts[i] } });
      await this.audit.log({ tenantId: courier.tenantId, action: 'delivery_call.accept', entity: 'delivery_call', entityId: offer.callId, after: { courierId: courier.id, batchId: batch.id } }, tx);
      return { batchId: batch.id, already: false };
    });
    return { ok: true, ...result };
  }

  static bonusOk(bonusCents: number | undefined) {
    if (bonusCents != null && (!Number.isInteger(bonusCents) || bonusCents < 0 || bonusCents > 100_00)) throw new BadRequestException('Acréscimo inválido (até R$ 100,00).');
  }
}
