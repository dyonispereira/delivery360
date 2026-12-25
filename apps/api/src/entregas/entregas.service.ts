import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { BatchStatus, OrderStatus, Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { noticesForCourier, readCourierNotice } from './courier-notice.service';
import { AuditService } from '../core/audit.service';
import { EventsService } from '../core/events.service';
import { normalizePhone } from '../cardapio/order-pricing';
import { isModuleActive } from '../access/access.rules';
import { dispatchPriority, inRouteOrder, planRoute, readyAt } from './route-order';
import { demoCourierPositions, demoDestination, roadGeometry, type MapPoint } from './delivery-map';
import { configuredGeocoder } from './address-geocoding';
import { CourierPushService } from './courier-push.service';
import { courierEarnings } from './courier-wallet.service';
import { closeBatchIfDone } from './batch-utils';
import { MAX_CODE_FAILS, checkDeliveryCode, maskPhone } from './delivery-code';
import { DELIVERY_FAIL_LABELS, paymentSituation, cleanFeedbackTags, chatOpen, nearAddress, gpsDeliveryOrder, localAt, localDay, storeTimezone } from '@delivery360/shared';
import { CourierDto, CreateBatchDto, FailDeliveryDto, FixAttemptDto, LocationDto, UpdateCourierDto } from './entregas.dto';
import { awardOrderPoints } from '../cardapio/loyalty.service';
import { PICKUP_MESSAGES, pickupCheck } from './pickup-rules';
import { WhatsappService } from '../whatsapp/whatsapp.service';

/** Pedidos que podem sair em lote: entrega, já em preparo ou prontos, ainda sem motoboy. */
const DISPATCHABLE: OrderStatus[] = ['IN_PREPARATION', 'READY'];
const MAP_STATUSES: OrderStatus[] = [...DISPATCHABLE, 'OUT_FOR_DELIVERY'];
/** Lotes ainda em andamento: atribuído (motoboy no restaurante) ou na rua. */
const OPEN_BATCH: BatchStatus[] = ['ASSIGNED', 'OUT'];

const token = () => randomBytes(18).toString('base64url');

/** "abc1d23" -> "ABC1D23"; vazio vira null. */
const normalizePlate = (p?: string | null) => {
  const v = p?.toUpperCase().replace(/[^A-Z0-9-]/g, '') ?? '';
  return v || null;
};

/** Posição do motoboy só vale como registro se for recente (até 3 minutos). */
const recentFix = (c: { lastLat: number | null; lastLng: number | null; lastLocationAt: Date | null }) =>
  c.lastLocationAt && Date.now() - c.lastLocationAt.getTime() < 3 * 60 * 1000 && c.lastLat !== null && c.lastLng !== null
    ? { lat: c.lastLat, lng: c.lastLng }
    : { lat: null, lng: null };

const orderSummary = {
  id: true,
  number: true,
  status: true,
  customerName: true,
  addressStreet: true,
  addressNumber: true,
  addressComplement: true,
  addressReference: true,
  deliveryZoneName: true,
  totalCents: true,
  paymentMethod: true,
  changeForCents: true,
  notes: true,
  deliveredAt: true,
  deliveryCodeFails: true,
  deliveryIssue: true,
  deliveryIssueAt: true,
  channel: true,
  externalCode: true,
  viaPhone: true,
  createdAt: true,
  pickedUpAt: true,
} satisfies Prisma.OrderSelect;

/** Itens e quantidades para conferir na retirada (sem preço). */
const pickupItems = {
  orderBy: { id: 'asc' },
  select: { name: true, quantity: true, notes: true, options: { select: { name: true } } },
} satisfies Prisma.Order$itemsArgs;

const routeOrderSelect = {
  ...orderSummary,
  statusHistory: {
    where: { status: { in: ['IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY'] } },
    orderBy: { createdAt: 'asc' },
    select: { status: true, createdAt: true },
  },
} satisfies Prisma.OrderSelect;

/** Painel Motoboy: o que a operação confere (itens, produção da cozinha/bar e tempo na etapa). */
const panelOrderSelect = {
  ...routeOrderSelect,
  type: true,
  trackingCode: true,
  items: pickupItems,
  stations: { select: { station: true, readyAt: true } },
} satisfies Prisma.OrderSelect;

/** O que o motoboy vê do pedido no histórico (sem telefone e só o primeiro nome). */
const historyOrder = {
  number: true, customerName: true, addressStreet: true, addressNumber: true, deliveryZoneName: true, totalCents: true, paymentMethod: true,
} satisfies Prisma.OrderSelect;
const historyOrderView = (o: Prisma.OrderGetPayload<{ select: typeof historyOrder }>) => ({
  number: o.number,
  customerName: o.customerName.split(' ')[0],
  address: o.addressStreet ? `${o.addressStreet}, ${o.addressNumber ?? 's/n'}` : null,
  zone: o.deliveryZoneName,
  totalCents: o.totalCents,
  paymentMethod: o.paymentMethod,
});

type PanelOrder = Prisma.OrderGetPayload<{ select: typeof panelOrderSelect }>;

/** Desde quando o pedido está na etapa atual (para o "tempo na etapa"). */
const stageSince = (o: { status: OrderStatus; createdAt: Date; pickedUpAt: Date | null; statusHistory: { status: string; createdAt: Date }[] }) =>
  (o.status === 'OUT_FOR_DELIVERY' ? o.pickedUpAt : null)
  ?? [...o.statusHistory].reverse().find((h) => h.status === o.status)?.createdAt
  ?? o.createdAt;

const panelOrder = ({ statusHistory, stations, ...o }: PanelOrder) => ({
  ...o,
  readyAt: readyAt({ ...o, statusHistory }),
  stageSince: stageSince({ ...o, statusHistory }),
  // Produção por estação (cozinha/bar) quando a loja separa: quantas já marcaram pronto.
  production: stations.length > 1 ? { total: stations.length, ready: stations.filter((st) => st.readyAt).length } : null,
});

@Injectable()
export class EntregasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly whatsapp: WhatsappService,
    private readonly push: CourierPushService,
  ) {}

  // ---------- Motoboys ----------

  listCouriers(tenantId: string) {
    return this.prisma.courier.findMany({ where: { tenantId }, orderBy: [{ active: 'desc' }, { name: 'asc' }] });
  }

  async createCourier(tenantId: string, userId: string, dto: CourierDto) {
    const phone = normalizePhone(dto.phone);
    if (!phone) throw new BadRequestException('Informe o telefone do motoboy com DDD.');
    const courier = await this.prisma.courier.create({
      data: { tenantId, name: dto.name.trim(), phone, feeCents: dto.feeCents ?? 0, plate: normalizePlate(dto.plate), accessToken: token() },
    });
    await this.audit.log({ tenantId, userId, action: 'courier.create', entity: 'courier', entityId: courier.id, after: { name: courier.name } });
    return courier;
  }

  async updateCourier(tenantId: string, userId: string, id: string, dto: UpdateCourierDto) {
    const before = await this.ownCourier(tenantId, id);
    let phone: string | undefined;
    if (dto.phone !== undefined) {
      phone = normalizePhone(dto.phone) ?? undefined;
      if (!phone) throw new BadRequestException('Informe o telefone do motoboy com DDD.');
    }
    if (dto.active === false && before.active) {
      // O app deixa de abrir para quem é desativado: com entrega na mão, ele não conseguiria confirmar nem receber.
      const open = await this.prisma.order.findMany({
        where: { tenantId, status: { notIn: ['COMPLETED', 'CANCELLED'] }, batch: { courierId: id, status: { in: OPEN_BATCH } } },
        select: { number: true }, orderBy: { number: 'asc' },
      });
      if (open.length) {
        throw new ConflictException(`${before.name} ainda está com ${open.length === 1 ? 'o pedido' : 'os pedidos'} ${open.map((o) => `#${o.number}`).join(', ')}. Conclua a entrega ou passe para outro motoboy antes de desativar.`);
      }
    }
    const after = await this.prisma.courier.update({
      where: { id },
      data: { ...dto, name: dto.name?.trim(), phone, plate: dto.plate === undefined ? undefined : normalizePlate(dto.plate) },
    });
    await this.audit.log({ tenantId, userId, action: 'courier.update', entity: 'courier', entityId: id, before, after });
    return after;
  }

  /** Gera um link novo e invalida o antigo (ex.: celular perdido ou motoboy saiu). */
  async rotateToken(tenantId: string, userId: string, id: string) {
    await this.ownCourier(tenantId, id);
    const after = await this.prisma.courier.update({
      where: { id },
      data: { accessToken: token() } });
    // O celular que ligou os avisos pelo link antigo para de receber.
    await this.prisma.courierPushDevice.deleteMany({ where: { courierId: id, sessionId: null } });
    await this.audit.log({ tenantId, userId, action: 'courier.rotate_link', entity: 'courier', entityId: id });
    return after;
  }

  // ---------- Lotes ----------

  /**
   * Painel Motoboy: fila sem motoboy, lotes atribuídos (aguardando retirada), na rua e concluídos nas últimas 12 horas.
   * Só pedidos de entrega; retirada no balcão fica fora.
   */
  async overview(tenantId: string) {
    const since = new Date(Date.now() - 12 * 60 * 60 * 1000);
    const [queue, batches, whatsapp] = await Promise.all([
      this.prisma.order.findMany({
        where: { tenantId, type: 'DELIVERY', status: { in: DISPATCHABLE }, batchId: null },
        select: panelOrderSelect,
      }),
      this.prisma.deliveryBatch.findMany({
        where: { tenantId, OR: [{ status: { in: OPEN_BATCH } }, { status: 'DONE', finishedAt: { gte: since } }] },
        orderBy: { createdAt: 'desc' },
        include: { courier: { select: { id: true, name: true } }, orders: { select: panelOrderSelect, orderBy: { number: 'asc' } } },
      }),
      this.whatsapp.noticeState(tenantId),
    ]);
    return {
      serverTime: new Date(),
      // Sem WhatsApp conectado o cliente não recebe o status e o motoboy não recebe o link: o painel avisa.
      whatsapp,
      queue: queue.sort(dispatchPriority).map(panelOrder),
      batches: batches.map((batch) => ({ ...batch, orders: inRouteOrder(batch.orders, batch.routeOrderIds).map(panelOrder) })),
    };
  }

  async mapOverview(tenantId: string) {
    const [store, couriers, orders] = await Promise.all([
      this.prisma.store.findUnique({ where: { tenantId }, select: { slug: true, city: true } }),
      this.prisma.courier.findMany({
        where: { tenantId }, orderBy: { name: 'asc' },
        select: { id: true, name: true, active: true, lastLat: true, lastLng: true, lastLocationAt: true },
      }),
      this.prisma.order.findMany({
        where: { tenantId, type: 'DELIVERY', status: { in: MAP_STATUSES } },
        select: {
          id: true, number: true, customerName: true, status: true, externalId: true,
          addressStreet: true, addressNumber: true, deliveryZoneName: true, destinationLat: true, destinationLng: true,
          addressPostalCode: true, destinationLookupResult: true,
          batch: { select: { courierId: true, number: true, routeOrderIds: true } },
        },
      }),
    ]);
    const demo = store?.slug === 'fornalha' && process.env.SEED_DEMO === 'true';
    const geocoding = !!store?.city?.trim() && !!configuredGeocoder();
    const stops = orders.map((o) => {
      const simulatedPoint = demo ? demoDestination(o) : null;
      const point = o.destinationLat !== null && o.destinationLng !== null
        ? { lat: o.destinationLat, lng: o.destinationLng }
        : simulatedPoint;
      const index = o.batch?.routeOrderIds.indexOf(o.id) ?? -1;
      return {
        id: o.id, number: o.number, customerName: o.customerName,
        address: [o.addressStreet, o.addressNumber, o.deliveryZoneName, o.addressPostalCode, store?.city].filter(Boolean).join(', '),
        status: o.status, point, simulated: point !== null && point === simulatedPoint,
        destinationState: point ? 'LOCATED' : (!geocoding || o.destinationLookupResult === 'REVIEW' ||
          !o.addressStreet?.trim() || !o.addressNumber || !/\d/.test(o.addressNumber) ? 'REVIEW' : 'PENDING'),
        courierId: o.batch?.courierId ?? null, batchNumber: o.batch?.number ?? null,
        sequence: index >= 0 ? index + 1 : null,
      };
    }).sort((a, b) => (a.batchNumber ?? Infinity) - (b.batchNumber ?? Infinity)
      || (a.sequence ?? Infinity) - (b.sequence ?? Infinity) || a.number - b.number);
    return {
      demo,
      stops,
      couriers: couriers.map((c) => {
        const fix = recentFix(c);
        const livePoint = c.active && fix.lat !== null && fix.lng !== null ? { lat: fix.lat, lng: fix.lng } : null;
        const simulatedPoint = demo && c.active && stops.some((o) => o.courierId === c.id && o.simulated)
          ? demoCourierPositions[c.name] ?? null : null;
        return { id: c.id, name: c.name, active: c.active, point: livePoint ?? simulatedPoint, simulated: !livePoint && !!simulatedPoint };
      }),
    };
  }

  async setDestination(tenantId: string, orderId: string, point: MapPoint) {
    const { count } = await this.prisma.order.updateMany({
      where: { id: orderId, tenantId, type: 'DELIVERY', status: { in: MAP_STATUSES } },
      data: { destinationLat: point.lat, destinationLng: point.lng, destinationLookupResult: 'MANUAL' },
    });
    if (!count) throw new NotFoundException('Entrega pendente não encontrada.');
    return { ok: true };
  }

  async mapRoute(tenantId: string, orderId: string) {
    const { couriers, stops } = await this.mapOverview(tenantId);
    const stop = stops.find((candidate) => candidate.id === orderId);
    if (!stop) throw new NotFoundException('Entrega pendente não encontrada.');
    const courier = couriers.find((candidate) => candidate.id === stop.courierId);
    if (!courier?.point || !stop.point) return { kind: 'NONE', points: [] };
    const points = [courier.point, stop.point];
    if (courier.simulated || stop.simulated) return { kind: 'DEMO', points };
    const road = await roadGeometry(process.env.DELIVERY_ROUTING_URL, courier.point, stop.point);
    return road ? { kind: 'ROAD', points: road } : { kind: 'DIRECT', points };
  }

  /**
   * Atribui pedidos a um motoboy (novo lote). Atribuir NÃO tira o pedido do restaurante: ele continua
   * "em preparo" ou "pronto" até o motoboy confirmar a retirada no app dele.
   */
  async createBatch(tenantId: string, userId: string, dto: CreateBatchDto) {
    const courier = await this.ownCourier(tenantId, dto.courierId);
    if (!courier.active) throw new BadRequestException('Este motoboy está inativo.');
    const ids = [...new Set(dto.orderIds)];
    const batch = await this.withBatchNumber(async (tx) => {
      const created = await this.assignInTx(tx, tenantId, userId, courier, ids);
      await this.audit.log({ tenantId, userId, action: 'batch.create', entity: 'delivery_batch', entityId: created.id, after: { courierId: courier.id, orderIds: created.routeOrderIds } }, tx);
      return created;
    });
    return { ...batch, courierNotice: await this.sendCourierLink(tenantId, courier, batch.routeOrderIds) };
  }

  /** Avisa no celular (app fechado) e manda o link do app ao WhatsApp do motoboy, depois de gravar. Se não sair, a atribuição continua valendo. */
  private async sendCourierLink(tenantId: string, courier: { id: string; name: string; phone: string; accessToken: string }, orderIds: string[]) {
    try {
      const orders = await this.prisma.order.findMany({ where: { tenantId, id: { in: orderIds } }, select: { id: true, number: true } });
      const numbers = orderIds.map((id) => orders.find((o) => o.id === id)?.number).filter((n): n is number => n != null);
      void this.push.assigned(tenantId, courier.id, numbers).catch(() => 0);
      return await this.whatsapp.notifyCourier(tenantId, courier, numbers);
    } catch {
      return 'FAILED' as const;
    }
  }

  /** Troca o motoboy de um pedido que ainda não saiu (atribuído, aguardando retirada). */
  async reassign(tenantId: string, userId: string, orderId: string, courierId: string, support = false) {
    const courier = await this.ownCourier(tenantId, courierId);
    if (!courier.active) throw new BadRequestException('Este motoboy está inativo.');
    const order = await this.prisma.order.findFirst({ where: { id: orderId, tenantId }, select: { batchId: true, batch: { select: { courierId: true, callId: true } } } });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    assertCallBatchChange(order.batch, support);
    if (order.batch?.courierId === courier.id) return { ok: true, already: true };
    const batch = await this.withBatchNumber(async (tx) => {
      if (order.batchId) await this.unassignInTx(tx, tenantId, userId, orderId, order.batchId, `Trocado para ${courier.name}`);
      const { courierBonusCents } = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { courierBonusCents: true } });
      const created = await this.assignInTx(tx, tenantId, userId, courier, [orderId]);
      // Troca antes da retirada: é a mesma corrida, então o acréscimo combinado vai para quem assumiu.
      if (courierBonusCents) await tx.order.update({ where: { id: orderId }, data: { courierBonusCents } });
      await this.audit.log({ tenantId, userId, action: 'batch.reassign', entity: 'order', entityId: orderId, before: { batchId: order.batchId }, after: { batchId: created.id, courierId: courier.id } }, tx);
      return created;
    });
    return { ...batch, courierNotice: await this.sendCourierLink(tenantId, courier, [orderId]) };
  }

  /** O número do lote é sequencial por loja: tenta de novo se duas telas criarem ao mesmo tempo. */
  async withBatchNumber<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await this.prisma.$transaction(fn);
      } catch (err) {
        const retry = err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
        if (!retry || attempt === 4) throw err;
      }
    }
    throw new ConflictException('Tente novamente.');
  }

  async assignInTx(tx: Prisma.TransactionClient, tenantId: string, userId: string, courier: { id: string; name: string }, ids: string[]) {
    const last = await tx.deliveryBatch.aggregate({ where: { tenantId }, _max: { number: true } });
    const orders = await tx.order.findMany({ where: { tenantId, id: { in: ids } }, select: routeOrderSelect });
    const routeOrderIds = planRoute(orders).map((order) => order.id);
    const batch = await tx.deliveryBatch.create({
      data: { tenantId, number: (last._max.number ?? 0) + 1, courierId: courier.id, createdBy: userId, routeOrderIds, status: 'ASSIGNED' },
    });
    // Condicional: se outro lote pegou o pedido no meio do caminho, ninguém fica com dois motoboys.
    const { count } = await tx.order.updateMany({
      where: { tenantId, id: { in: ids }, type: 'DELIVERY', status: { in: DISPATCHABLE }, batchId: null },
      // Pedido que voltou com ocorrência pode sair de novo: a ocorrência fica só no histórico. O acréscimo da corrida
      // anterior também não vale para esta (a chamada com aceite grava o dela logo depois).
      data: { batchId: batch.id, courierBonusCents: 0, deliveryIssue: null, deliveryIssueAt: null, deliveryCodeFails: 0, pickedUpAt: null, pickedUpCourierId: null },
    });
    if (count !== ids.length) {
      throw new ConflictException('Algum pedido já está com outro motoboy, foi cancelado ou não é de entrega. Atualize a tela.');
    }
    // A etapa do pedido não muda ao atribuir (nem o histórico de status): fica só na auditoria.
    return batch;
  }

  /** Tira o pedido do motoboy antes da retirada; ele volta para a fila sem mudar de etapa. */
  private async unassignInTx(tx: Prisma.TransactionClient, tenantId: string, userId: string, orderId: string, batchId: string, note: string) {
    const { count } = await tx.order.updateMany({
      where: { id: orderId, tenantId, batchId, status: { in: DISPATCHABLE }, pickedUpAt: null },
      data: { batchId: null },
    });
    if (count === 0) throw new ConflictException('O motoboy já retirou este pedido ou ele mudou de situação. Atualize a tela.');
    await this.audit.log({ tenantId, userId, action: 'batch.unassign', entity: 'order', entityId: orderId, before: { batchId }, after: { note } }, tx);
    await closeBatchIfDone(tx, batchId);
  }

  /**
   * O motoboy confirma que recebeu os pedidos no balcão. Só aqui o pedido fica "a caminho".
   * Tudo ou nada, numa transação: confere loja, motoboy do lote e pedido pronto (cozinha e bar).
   * Tocar de novo (ou reenviar sem internet) devolve o que já foi registrado, sem repetir eventos nem mensagens.
   */
  async pickup(accessToken: string, orderIds: string[]) {
    const courier = await this.courierByToken(accessToken);
    const ids = [...new Set(orderIds)];
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const batches = await tx.deliveryBatch.findMany({
            where: { tenantId: courier.tenantId, courierId: courier.id, status: { in: OPEN_BATCH } },
            select: { id: true, number: true, status: true },
          });
          const orders = await tx.order.findMany({
            where: { id: { in: ids }, tenantId: courier.tenantId },
            select: { id: true, number: true, status: true, batchId: true, pickedUpAt: true, pickedUpCourierId: true, totalCents: true },
          });
          const byId = new Map(orders.map((o) => [o.id, o]));
          const checks = ids.map((id) => ({ id, order: byId.get(id) ?? null, check: pickupCheck(byId.get(id) ?? null, courier.id, batches.map((b) => b.id)) }));
          const blocked = checks.filter((c) => c.check !== 'OK' && c.check !== 'ALREADY');
          if (blocked.length) {
            throw new ConflictException(
              blocked.map((c) => (c.order ? `Pedido #${c.order.number} ${PICKUP_MESSAGES[c.check as keyof typeof PICKUP_MESSAGES]}` : 'Pedido não está mais com você')).join('. ') +
                '. Nada foi registrado: confira com o restaurante.',
            );
          }
          const toPick = checks.filter((c) => c.check === 'OK').map((c) => c.order!);
          const now = new Date();
          if (toPick.length) {
            const { count } = await tx.order.updateMany({
              where: { id: { in: toPick.map((o) => o.id) }, status: 'READY', batchId: { in: batches.map((b) => b.id) }, pickedUpAt: null },
              data: { status: 'OUT_FOR_DELIVERY', pickedUpAt: now, pickedUpCourierId: courier.id, deliveryCodeFails: 0 },
            });
            // Outra tela (ou o mesmo toque repetido) mudou no meio: desfaz e confere de novo.
            if (count !== toPick.length) throw new RetryPickup();
            const batchIds = [...new Set(toPick.map((o) => o.batchId!))];
            await tx.deliveryBatch.updateMany({ where: { id: { in: batchIds }, status: 'ASSIGNED' }, data: { status: 'OUT', pickedUpAt: now } });
            const number = new Map(batches.map((b) => [b.id, b.number]));
            await tx.orderStatusHistory.createMany({
              data: toPick.map((o) => ({ orderId: o.id, status: 'OUT_FOR_DELIVERY' as const, note: `Retirado por ${courier.name} · lote ${number.get(o.batchId!)}` })),
            });
            for (const o of toPick) {
              await this.events.publish(courier.tenantId, 'pedido.status', { orderId: o.id, from: 'READY', to: 'OUT_FOR_DELIVERY', totalCents: o.totalCents }, tx);
            }
            await this.audit.log({ tenantId: courier.tenantId, action: 'courier.pickup', entity: 'courier', entityId: courier.id, after: { orderIds: toPick.map((o) => o.id) } }, tx);
          }
          const result = await tx.order.findMany({ where: { id: { in: ids } }, select: { id: true, number: true, status: true, pickedUpAt: true }, orderBy: { number: 'asc' } });
          return { pickedUp: result, already: toPick.length === 0 };
        });
      } catch (err) {
        if (!(err instanceof RetryPickup) || attempt === 2) throw err instanceof RetryPickup ? new ConflictException('O pedido mudou agora há pouco. Atualize a tela e tente de novo.') : err;
      }
    }
    throw new ConflictException('Tente novamente.');
  }

  /** Tira um pedido ainda não entregue do lote: volta para "pronto" e pode sair com outro motoboy. */
  async removeFromBatch(tenantId: string, userId: string, orderId: string, support = false) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, tenantId }, include: { batch: { select: { callId: true } } } });
    if (!order || !order.batchId) throw new NotFoundException('Pedido não está em um lote.');
    assertCallBatchChange(order.batch, support);
    const batchId = order.batchId;
    // Ainda no restaurante (atribuído, sem retirada): só volta para a fila, sem mudar de etapa.
    if (DISPATCHABLE.includes(order.status) && !order.pickedUpAt) {
      return this.prisma.$transaction(async (tx) => {
        await this.unassignInTx(tx, tenantId, userId, orderId, batchId, 'Tirado do motoboy antes da retirada');
        return { ok: true };
      });
    }
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.order.updateMany({
        where: { id: orderId, status: 'OUT_FOR_DELIVERY', batchId: order.batchId },
        data: { batchId: null, status: 'READY', deliveryCodeFails: 0, pickedUpAt: null, pickedUpCourierId: null },
      });
      if (count === 0) throw new ConflictException('O pedido já foi entregue ou mudou de situação.');
      await tx.orderStatusHistory.create({ data: { orderId, status: 'READY', userId, note: 'Retirado do lote' } });
      await this.audit.log({ tenantId, userId, action: 'batch.remove_order', entity: 'order', entityId: orderId, before: { batchId: order.batchId } }, tx);
      await closeBatchIfDone(tx, order.batchId);
      return { ok: true };
    });
  }

  /** O restaurante libera o código depois de 5 tentativas erradas. */
  async unlockCode(tenantId: string, userId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, tenantId }, select: { id: true } });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    await this.prisma.order.update({ where: { id: orderId }, data: { deliveryCodeFails: 0 } });
    await this.audit.log({ tenantId, userId, action: 'order.unlock_code', entity: 'order', entityId: orderId });
    return { ok: true };
  }

  // ---------- Tela do entregador (link secreto) ----------

  async courierView(accessToken: string) {
    const courier = await this.courierByToken(accessToken);
    const since = new Date(Date.now() - 12 * 60 * 60 * 1000);
    const [store, batches] = await Promise.all([
      this.prisma.store.findUnique({ where: { tenantId: courier.tenantId }, select: { displayName: true, whatsapp: true, city: true, timezone: true } }),
      this.prisma.deliveryBatch.findMany({
        where: { courierId: courier.id, OR: [{ status: { in: OPEN_BATCH } }, { status: 'DONE', finishedAt: { gte: since } }] },
        orderBy: [{ createdAt: 'asc' }, { number: 'asc' }],
        include: {
          orders: {
            where: { status: { not: 'CANCELLED' } },
            select: {
              ...orderSummary, courierBonusCents: true, customerPhone: true, deliveryCode: true, addressCity: true, addressPostalCode: true, destinationLat: true, destinationLng: true, destinationLookupResult: true,
              payments: { orderBy: { createdAt: 'desc' }, take: 1, select: { status: true } },
              items: pickupItems,
              statusHistory: { where: { status: { in: ['IN_PREPARATION', 'READY'] } }, orderBy: { createdAt: 'asc' }, select: { status: true, createdAt: true } },
            },
            orderBy: { number: 'asc' },
          },
        },
      }),
    ]);
    // Chat da entrega: mensagens do cliente ainda não vistas, por pedido.
    const unread = await unreadChat(this.prisma, batches.flatMap((b) => b.orders.map((o) => o.id)));
    const fix = { lat: courier.lastLat, lng: courier.lastLng, at: courier.lastLocationAt };
    return {
      serverTime: new Date(),
      courier: { name: courier.name },
      store,
      // Avisos, orientações e incentivos da loja (os não lidos aparecem em destaque no app).
      notices: await noticesForCourier(this.prisma, courier),
      // Item 07: próxima entrega sugerida pelo GPS (fora dela pede motivo).
      nextOrderId: await this.expectedNextOrder(courier.id, courier.tenantId),
      available: courier.available,
      batches: batches.map((b) => ({
        id: b.id,
        number: b.number,
        status: b.status,
        createdAt: b.createdAt,
        orders: inRouteOrder(b.orders, b.routeOrderIds).map(({ customerPhone, deliveryCodeFails, deliveryCode, payments, statusHistory, destinationLat, destinationLng, destinationLookupResult, courierBonusCents, ...o }) => ({
          ...o,
          // Quanto ele ganha por esta entrega, com o acréscimo da chamada.
          earnCents: courier.feeCents + (courierBonusCents ?? 0),
          // Local que a loja marcou no mapa: o Google Maps e o Waze vão direto nele. Ponto achado sozinho pelo
          // endereço não vai (pode errar o número): nesse caso o app de mapas procura o endereço escrito.
          mapPoint: destinationLookupResult === 'MANUAL' && destinationLat !== null && destinationLng !== null ? { lat: destinationLat, lng: destinationLng } : null,
          // Chat com o cliente: abre na retirada; "near" destaca o "Cheguei" quando o GPS está na porta.
          chat: {
            open: chatOpen(o.status),
            unread: unread[o.id] ?? 0,
            near: chatOpen(o.status) ? (nearAddress(fix, { lat: destinationLat, lng: destinationLng })?.near ?? false) : false,
          },
          stageSince: stageSince({ ...o, statusHistory }),
          phoneHint: maskPhone(customerPhone),
          // Pedido por telefone: o motoboy vê o número inteiro para ligar, só depois de retirar.
          contactPhone: o.viaPhone && o.pickedUpAt ? customerPhone : null,
          // Pago (online confirmado, no app ou já recebido) ou quanto cobrar, com o troco.
          payment: paymentSituation({ totalCents: o.totalCents, paymentMethod: o.paymentMethod, paymentStatus: payments[0]?.status ?? null, changeForCents: o.changeForCents, orderStatus: o.status }),
          // Pedido de app com código próprio: o cliente informa o código que o app mostrou para ele.
          appCode: !!deliveryCode && !o.viaPhone,
          // Pedido por telefone com código sorteado (o cliente recebeu da loja). O código em si nunca vem para cá.
          orderCode: !!deliveryCode && o.viaPhone,
          locked: deliveryCodeFails >= MAX_CODE_FAILS,
        })),
      })),
    };
  }

  async deliver(
    accessToken: string,
    orderId: string,
    code: string,
    receiverName: string,
    feedback?: { customerTags?: string[]; customerNote?: string; outOfOrderReason?: string; outOfOrderNote?: string },
  ) {
    const courier = await this.courierByToken(accessToken);
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, tenantId: courier.tenantId, batch: { courierId: courier.id } },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    if (order.status === 'COMPLETED') return { ok: true, already: true };
    if (!order.pickedUpAt && DISPATCHABLE.includes(order.status)) throw new ConflictException('Confirme a retirada no restaurante antes de entregar.');
    if (order.status !== 'OUT_FOR_DELIVERY') throw new ConflictException('Este pedido não está mais em entrega. Fale com o restaurante.');
    if (order.deliveryCodeFails >= MAX_CODE_FAILS) {
      throw new HttpException('Código bloqueado depois de 5 tentativas. Peça ao restaurante para liberar.', HttpStatus.LOCKED);
    }
    // Item 07: a ordem sugerida pelo GPS não trava; fora dela, o motoboy escolhe um motivo (fica registrado).
    const expectedOrderId = await this.expectedNextOrder(courier.id, courier.tenantId);
    const outOfOrder = !!expectedOrderId && expectedOrderId !== orderId;
    if (outOfOrder && !feedback?.outOfOrderReason) {
      throw new ConflictException({ code: 'OUT_OF_ORDER', expectedOrderId, message: 'Este não é o próximo pela ordem sugerida. Escolha o motivo para entregar fora da ordem.' });
    }

    if (!checkDeliveryCode(order.deliveryCode ?? order.customerPhone, code)) {
      const updated = await this.prisma.order.update({
        where: { id: orderId },
        data: { deliveryCodeFails: { increment: 1 } },
        select: { deliveryCodeFails: true },
      });
      const left = MAX_CODE_FAILS - updated.deliveryCodeFails;
      throw new BadRequestException(
        left > 0 ? `Código errado. Confira com o cliente (restam ${left} tentativa${left > 1 ? 's' : ''}).` : 'Código bloqueado. Peça ao restaurante para liberar.',
      );
    }

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.order.updateMany({
        where: { id: orderId, status: 'OUT_FOR_DELIVERY' },
        data: { status: 'COMPLETED', deliveredAt: new Date() },
      });
      if (count === 0) return;
      const receiver = receiverName.trim();
      await tx.orderStatusHistory.create({ data: { orderId, status: 'COMPLETED', note: `Entregue por ${courier.name} a ${receiver} (código conferido)` } });
      const batch = order.batchId ? await tx.deliveryBatch.findUnique({ where: { id: order.batchId }, select: { number: true } }) : null;
      await tx.deliveryAttempt.create({
        data: {
          tenantId: order.tenantId,
          orderId,
          courierId: courier.id,
          batchId: order.batchId,
          batchNumber: batch?.number ?? null,
          outcome: 'DELIVERED',
          receiverName: receiver,
          customerTags: cleanFeedbackTags(feedback?.customerTags),
          customerNote: feedback?.customerNote?.trim() || null,
          outOfOrderReason: outOfOrder ? feedback!.outOfOrderReason! : null,
          outOfOrderNote: outOfOrder ? feedback?.outOfOrderNote?.trim() || null : null,
          expectedOrderId: outOfOrder ? expectedOrderId : null,
          code: code.replace(/\D/g, ''),
          courierName: courier.name,
          courierPlate: courier.plate,
          ...recentFix(courier),
        },
      });
      await this.events.publish(order.tenantId, 'pedido.status', { orderId, from: 'OUT_FOR_DELIVERY', to: 'COMPLETED', totalCents: order.totalCents }, tx);
      await awardOrderPoints(tx, orderId);
      // A Gestão usa este evento para lançar o custo do motoboy por entrega.
      await this.events.publish(
        order.tenantId,
        'entrega.concluida',
        // Acréscimo da chamada (pendência reenviada com bônus) entra no mesmo custo 6.1.
        { orderId, courierId: courier.id, batchId: order.batchId, courierFeeCents: courier.feeCents + (order.courierBonusCents ?? 0) },
        tx,
      );
      await closeBatchIfDone(tx, order.batchId);
    });
    return { ok: true };
  }

  /**
   * O motoboy não conseguiu entregar (endereço não achado, cliente não atende ou recusou).
   * O pedido sai das mãos dele e volta para o restaurante como "Pronto", marcado com a ocorrência:
   * o restaurante decide se manda de novo (novo lote) ou cancela.
   */
  async fail(accessToken: string, orderId: string, dto: FailDeliveryDto) {
    const courier = await this.courierByToken(accessToken);
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, tenantId: courier.tenantId, batch: { courierId: courier.id } },
      include: { batch: { select: { number: true } } },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    if (order.status !== 'OUT_FOR_DELIVERY') throw new ConflictException('Este pedido não está mais em entrega. Fale com o restaurante.');
    const note = dto.note?.trim() || null;

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.order.updateMany({
        where: { id: orderId, status: 'OUT_FOR_DELIVERY', batchId: order.batchId },
        data: { status: 'READY', batchId: null, deliveryCodeFails: 0, deliveryIssue: dto.reason, deliveryIssueAt: new Date(), pickedUpAt: null, pickedUpCourierId: null },
      });
      if (count === 0) throw new ConflictException('Este pedido mudou de situação. Atualize a tela.');
      await tx.orderStatusHistory.create({
        data: { orderId, status: 'READY', note: `Não entregue (${DELIVERY_FAIL_LABELS[dto.reason]}) · ${courier.name}${note ? `: ${note}` : ''}` },
      });
      await tx.deliveryAttempt.create({
        data: {
          tenantId: order.tenantId,
          orderId,
          courierId: courier.id,
          batchId: order.batchId,
          batchNumber: order.batch?.number ?? null,
          outcome: 'FAILED',
          failReason: dto.reason,
          note,
          customerTags: cleanFeedbackTags(dto.customerTags),
          customerNote: dto.customerNote?.trim() || null,
          courierName: courier.name,
          courierPlate: courier.plate,
          ...recentFix(courier),
        },
      });
      await this.events.publish(order.tenantId, 'pedido.status', { orderId, from: 'OUT_FOR_DELIVERY', to: 'READY', totalCents: order.totalCents }, tx);
      await this.events.publish(order.tenantId, 'entrega.ocorrencia', { orderId, courierId: courier.id, batchId: order.batchId, reason: dto.reason }, tx);
      await closeBatchIfDone(tx, order.batchId);
    });
    return { ok: true };
  }

  /** Histórico do motoboy (só leitura): entregas e ocorrências dos últimos 30 dias. */
  async courierHistory(accessToken: string) {
    const courier = await this.courierByToken(accessToken);
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const attempts = await this.prisma.deliveryAttempt.findMany({
      where: { courierId: courier.id, createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        order: {
          select: historyOrder,
        },
      },
    });
    const tips = await this.prisma.tip.findMany({
      where: { courierId: courier.id, status: 'PAID', paidAt: { gte: since } },
      select: { orderId: true, amountCents: true, paidOutAt: true },
    });
    const tipByOrder = new Map(tips.map((t) => [t.orderId, t]));
    // "Hoje" é o dia da loja (o servidor roda em UTC: sem o fuso, o dia virava às 20h ou 21h).
    const store = await this.prisma.store.findUnique({ where: { tenantId: courier.tenantId }, select: { city: true, timezone: true } });
    const tz = storeTimezone(store);
    const startOfDay = localAt(localDay(new Date(), tz), 0, tz);
    const today = attempts.filter((a) => a.createdAt >= startOfDay);
    const earnings = await courierEarnings(this.prisma, courier, since, tz, since);
    const earned = earnings.filter((e) => new Date(e.at) >= startOfDay);
    // Finalizada pela loja no painel: não tem registro do motoboy, mas é entrega dele e aparece na lista.
    const confirmed = new Set(attempts.filter((a) => a.outcome === 'DELIVERED').map((a) => a.orderId));
    const byStore = earnings.filter((e) => e.byStore && !confirmed.has(e.orderId));
    const storeOrders = new Map(
      (await this.prisma.order.findMany({ where: { id: { in: byStore.map((e) => e.orderId) } }, select: { id: true, ...historyOrder } })).map((o) => [o.id, o]),
    );
    return {
      today: {
        // Conta também a entrega que a loja finalizou pelo painel (sem o motoboy confirmar no app).
        delivered: earned.length,
        failed: today.filter((a) => a.outcome === 'FAILED').length,
        feeCents: earned.reduce((sum, e) => sum + e.feeCents, 0),
      },
      tips: {
        pendingCents: tips.filter((t) => !t.paidOutAt).reduce((sum, t) => sum + t.amountCents, 0),
        paidOutCents: tips.filter((t) => t.paidOutAt).reduce((sum, t) => sum + t.amountCents, 0),
      },
      items: [
        ...attempts.map((a) => ({
          id: a.id,
          outcome: a.outcome,
          failReason: a.failReason,
          note: a.note,
          receiverName: a.receiverName,
          batchNumber: a.batchNumber,
          createdAt: a.createdAt,
          byStore: false,
          tip: a.outcome === 'DELIVERED' ? (tipByOrder.get(a.orderId) ?? null) : null,
          order: historyOrderView(a.order),
        })),
        ...byStore.flatMap((e) => {
          const order = storeOrders.get(e.orderId);
          return order
            ? [{ id: e.orderId, outcome: 'DELIVERED' as const, failReason: null, note: null, receiverName: null, batchNumber: null, createdAt: new Date(e.at), byStore: true, tip: tipByOrder.get(e.orderId) ?? null, order: historyOrderView(order) }]
            : [];
        }),
      ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
    };
  }

  // ---------- Gorjetas ----------

  /** Gorjetas pagas pelos clientes, por motoboy: o que falta repassar e o que já foi repassado nos últimos 30 dias. */
  async tips(tenantId: string) {
    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const tips = await this.prisma.tip.findMany({
      where: { tenantId, status: 'PAID', OR: [{ paidOutAt: null }, { paidOutAt: { gte: since } }] },
      orderBy: { paidAt: 'desc' },
      include: { courier: { select: { id: true, name: true } }, order: { select: { number: true, ratingDelivery: true } } },
    });
    return tips.map((t) => ({
      id: t.id,
      amountCents: t.amountCents,
      paidAt: t.paidAt,
      paidOutAt: t.paidOutAt,
      courier: t.courier,
      orderNumber: t.order.number,
      ratingDelivery: t.order.ratingDelivery,
    }));
  }

  /** O restaurante entregou as gorjetas ao motoboy (prêmio). */
  async payOutTips(tenantId: string, userId: string, courierId: string) {
    await this.ownCourier(tenantId, courierId);
    return this.prisma.$transaction(async (tx) => {
      const pending = await tx.tip.findMany({ where: { tenantId, courierId, status: 'PAID', paidOutAt: null }, select: { id: true, amountCents: true } });
      if (pending.length === 0) throw new ConflictException('Não há gorjetas a repassar para este motoboy.');
      const ids = pending.map((t) => t.id);
      const totalCents = pending.reduce((sum, t) => sum + t.amountCents, 0);
      await tx.tip.updateMany({ where: { id: { in: ids }, paidOutAt: null }, data: { paidOutAt: new Date(), paidOutBy: userId } });
      await this.events.publish(tenantId, 'gorjeta.repassada', { courierId, tipIds: ids, amountCents: totalCents }, tx);
      await this.audit.log({ tenantId, userId, action: 'tips.pay_out', entity: 'courier', entityId: courierId, after: { tipIds: ids, totalCents } }, tx);
      return { count: ids.length, totalCents };
    });
  }

  /** Só o restaurante corrige um registro de entrega (ex.: nome de quem recebeu digitado errado). Fica na auditoria. */
  async fixAttempt(tenantId: string, userId: string, id: string, dto: FixAttemptDto) {
    const before = await this.prisma.deliveryAttempt.findFirst({ where: { id, tenantId } });
    if (!before) throw new NotFoundException('Registro de entrega não encontrado.');
    const after = await this.prisma.deliveryAttempt.update({
      where: { id },
      data: {
        receiverName: dto.receiverName === undefined ? undefined : dto.receiverName.trim(),
        note: dto.note === undefined ? undefined : dto.note.trim() || null,
      },
    });
    await this.audit.log({
      tenantId,
      userId,
      action: 'delivery_attempt.fix',
      entity: 'delivery_attempt',
      entityId: id,
      before: { receiverName: before.receiverName, note: before.note },
      after: { receiverName: after.receiverName, note: after.note },
    });
    return after;
  }

  /**
   * Posição do celular do motoboy. Só é guardada enquanto ele tem entrega em andamento ou
   * marcou "Disponível para chamadas": fora disso não rastreamos ninguém.
   */
  async updateLocation(accessToken: string, dto: LocationDto) {
    const courier = await this.courierByToken(accessToken);
    const delivering = await this.prisma.order.count({
      where: { tenantId: courier.tenantId, status: 'OUT_FOR_DELIVERY', batch: { courierId: courier.id, status: 'OUT' } },
    });
    // Disponível para chamadas: a posição serve para oferecer a corrida a quem está mais perto.
    if (!delivering && !courier.available) return { tracking: false };
    await this.prisma.courier.update({
      where: { id: courier.id },
      data: { lastLat: dto.lat, lastLng: dto.lng, lastAccuracy: dto.accuracy ?? null, lastLocationAt: new Date() },
    });
    return { tracking: true };
  }

  // ---------- Auxiliares ----------

  private async ownCourier(tenantId: string, id: string) {
    const courier = await this.prisma.courier.findFirst({ where: { id, tenantId } });
    if (!courier) throw new NotFoundException('Motoboy não encontrado.');
    return courier;
  }

  /**
   * Próxima entrega sugerida pelo GPS (item 07): entre os pedidos na rua com o motoboy, o mais perto
   * de onde ele entregou por último nesta saída (ou da loja), e assim por diante. Sem posição = sem sugestão.
   */
  async expectedNextOrder(courierId: string, tenantId: string): Promise<string | null> {
    const out = await this.prisma.order.findMany({
      where: { tenantId, status: 'OUT_FOR_DELIVERY', batch: { courierId } },
      select: { id: true, destinationLat: true, destinationLng: true, pickedUpAt: true },
    });
    if (out.length < 2) return null;
    const since = out.reduce((m, o) => (o.pickedUpAt && o.pickedUpAt < m ? o.pickedUpAt : m), new Date());
    const last = await this.prisma.deliveryAttempt.findFirst({
      where: { courierId, outcome: 'DELIVERED', createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
      select: { order: { select: { destinationLat: true, destinationLng: true } } },
    });
    const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { storeLat: true, storeLng: true } });
    const from =
      last?.order.destinationLat != null && last.order.destinationLng != null
        ? { lat: last.order.destinationLat, lng: last.order.destinationLng }
        : store?.storeLat != null && store.storeLng != null
          ? { lat: store.storeLat, lng: store.storeLng }
          : null;
    const withPos = out.filter((o) => o.destinationLat != null && o.destinationLng != null);
    if (!from || withPos.length < 2) return null;
    return gpsDeliveryOrder(from, withPos.map((o) => ({ id: o.id, lat: o.destinationLat, lng: o.destinationLng })))[0]?.id ?? null;
  }

  /** Link inválido, motoboy inativo ou restaurante sem o módulo Entregas: mesma resposta (não revela nada). */
  /** O motoboy tocou em "Entendi" num aviso da loja. */
  async readNotice(accessToken: string, noticeId: string) {
    return readCourierNotice(this.prisma, await this.courierByToken(accessToken), noticeId);
  }

  async courierByToken(accessToken: string) {
    const courier = await this.prisma.courier.findUnique({
      where: { accessToken },
      include: { tenant: { select: { status: true, modules: { where: { moduleCode: 'entregas' } } } } },
    });
    const moduleOn = courier?.tenant.modules.some((m) => isModuleActive(m));
    if (!courier || !courier.active || courier.tenant.status !== 'ACTIVE' || !moduleOn) {
      throw new NotFoundException('Link inválido. Peça um novo link ao restaurante.');
    }
    return courier;
  }
}

/** Lote nascido de chamada aceita no app: a loja não troca o motoboy, só o suporte da Restora360 (item 05). */
export function assertCallBatchChange(batch: { callId: string | null } | null, support: boolean) {
  if (batch?.callId && !support) throw new ForbiddenException('Este motoboy aceitou a corrida pelo app. Só o suporte da Restora360 pode trocar o responsável.');
}

/** Sinal interno: a retirada mudou no meio da transação; confere de novo. */
class RetryPickup extends Error {}

/** Mensagens do cliente no chat da entrega que o motoboy ainda não viu, por pedido. */
async function unreadChat(prisma: PrismaService, orderIds: string[]): Promise<Record<string, number>> {
  if (!orderIds.length) return {};
  const rows = await prisma.deliveryChatMessage.groupBy({
    by: ['orderId'],
    where: { orderId: { in: orderIds }, sender: 'CUSTOMER', readAt: null },
    _count: { _all: true },
  });
  return Object.fromEntries(rows.map((r) => [r.orderId, r._count._all]));
}
