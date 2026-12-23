import { BadRequestException, ConflictException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ChannelEvent, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ChannelOrdersService } from './channel-orders.service';
import { FINAL_STATUSES, IfoodPayloadError, ifoodOrderToDto, parseIfoodEvent, validIfoodSignature, type IfoodOrder } from './ifood';
import { OrdersService } from './orders.service';
import { keetaOrderToDto, type KeetaOrder } from './keeta';

/** Apps com ligação real pelo Hub. */
export type HubChannel = 'IFOOD' | 'KEETA';
const APP_LABEL: Record<HubChannel, string> = { IFOOD: 'iFood', KEETA: 'Keeta' };

/** Evento já lido, no formato comum do Hub (PLACED, CANCELLED, CONFIRMED...). */
export interface HubEvent {
  id: string;
  fullCode: string;
  orderId?: string;
  merchantId?: string;
}

/** Erro esperado (dado do pedido): o evento fica FAILED com a mensagem para o dono corrigir e reprocessar. */
class HubError extends Error {}

/**
 * Hub dos apps de delivery (iFood e Keeta).
 *
 * Todo evento é gravado como chegou (canal + id do evento: entra uma vez só), o restaurante é achado
 * pelo código da loja (merchantId) e só então o evento é processado:
 * - PLACED: cria o pedido na fila de sempre (painel, cozinha, entregas, financeiro) e o vínculo com o pedido do iFood;
 * - CANCELLED: cancela o pedido interno (o financeiro desfaz a venda); se o pedido ainda não chegou, fica anotado;
 * - outros (CONFIRMED, DISPATCHED, CONCLUDED...): só atualizam a situação no iFood, sem mexer no nosso status.
 */
@Injectable()
export class ChannelHubService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly channels: ChannelOrdersService,
    private readonly orders: OrdersService,
  ) {}

  /** Webhook do iFood. Responde rápido: o iFood só precisa saber que o evento foi recebido. */
  async receiveIfood(body: unknown, rawBody: string, signature: string | undefined) {
    const secret = process.env.IFOOD_WEBHOOK_SECRET;
    if (!secret) throw new UnauthorizedException('Integração com o iFood desligada neste ambiente.');
    if (!validIfoodSignature(secret, rawBody, signature)) throw new UnauthorizedException('Assinatura do iFood inválida.');
    return this.ingestIfood(body);
  }

  /**
   * Grava e processa um evento do iFood já autenticado (pelo webhook assinado ou pelo polling da API oficial).
   * O mesmo evento duas vezes não processa de novo.
   */
  async ingestIfood(body: unknown) {
    let parsed;
    try {
      parsed = parseIfoodEvent(body);
    } catch (err) {
      if (err instanceof IfoodPayloadError) throw new BadRequestException(err.message);
      throw err;
    }

    return this.ingest('IFOOD', parsed, body);
  }

  /** Evento da Keeta (Open Delivery) já autenticado, lido pelo polling. */
  ingestKeeta(event: HubEvent, payload: unknown) {
    return this.ingest('KEETA', event, payload);
  }

  private async ingest(channel: HubChannel, parsed: HubEvent, body: unknown) {
    const merchant = parsed.merchantId
      ? await this.prisma.channelMerchant.findUnique({ where: { channel_merchantId: { channel, merchantId: parsed.merchantId } } })
      : null;
    let event: ChannelEvent;
    try {
      event = await this.prisma.channelEvent.create({
        data: {
          channel,
          eventId: parsed.id,
          type: parsed.fullCode,
          merchantId: parsed.merchantId ?? null,
          orderExternalId: parsed.orderId ?? null,
          tenantId: merchant?.tenantId ?? null,
          payload: JSON.parse(JSON.stringify(body)) as Prisma.InputJsonValue,
          status: merchant ? 'RECEIVED' : 'IGNORED',
          error: merchant ? null : 'Código da loja (merchantId) não ligado a nenhum restaurante.',
        },
      });
    } catch (err) {
      // O app reenvia o mesmo evento: devolve o que já foi feito, sem processar de novo.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const again = await this.prisma.channelEvent.findUniqueOrThrow({ where: { channel_eventId: { channel, eventId: parsed.id } } });
        return { id: again.id, status: again.status, duplicated: true };
      }
      throw err;
    }
    if (!merchant) return { id: event.id, status: event.status, duplicated: false };
    const done = await this.process(event);
    return { id: done.id, status: done.status, error: done.error, duplicated: false };
  }

  /** Reprocessa um evento que deu erro (ex.: item sem código PDV, já corrigido no cardápio). */
  async reprocess(tenantId: string, id: string) {
    const event = await this.prisma.channelEvent.findFirst({ where: { id, tenantId } });
    if (!event) throw new NotFoundException('Evento não encontrado.');
    if (event.status !== 'FAILED') throw new ConflictException('Só dá para reprocessar evento com erro.');
    const done = await this.process(event);
    return { id: done.id, status: done.status, error: done.error };
  }

  /** Últimos eventos recebidos do app, para o dono acompanhar a integração. */
  listEvents(tenantId: string, status?: string, channel: HubChannel = 'IFOOD') {
    const valid = ['RECEIVED', 'PROCESSED', 'IGNORED', 'FAILED'];
    return this.prisma.channelEvent.findMany({
      where: { tenantId, channel, ...(status && valid.includes(status) ? { status: status as ChannelEvent['status'] } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true, eventId: true, type: true, orderExternalId: true, status: true, attempts: true, error: true, processedAt: true, createdAt: true },
    });
  }

  private async process(event: ChannelEvent) {
    const tenantId = event.tenantId!;
    try {
      const result = await this.handle(tenantId, event);
      return this.prisma.channelEvent.update({
        where: { id: event.id },
        data: { status: result.ignored ? 'IGNORED' : 'PROCESSED', error: result.note ?? null, attempts: { increment: 1 }, processedAt: new Date() },
      });
    } catch (err) {
      const message = err instanceof HubError || err instanceof IfoodPayloadError || err instanceof BadRequestException ? err.message : `Erro ao processar: ${(err as Error).message}`.slice(0, 500);
      return this.prisma.channelEvent.update({ where: { id: event.id }, data: { status: 'FAILED', error: message, attempts: { increment: 1 } } });
    }
  }

  private async handle(tenantId: string, event: ChannelEvent): Promise<{ ignored?: boolean; note?: string }> {
    const externalId = event.orderExternalId;
    if (!externalId) return { ignored: true, note: 'Evento sem pedido.' };
    const channel = event.channel as HubChannel;
    const label = APP_LABEL[channel] ?? channel;
    const where = { tenantId_channel_externalId: { tenantId, channel, externalId } };
    const link = await this.prisma.channelOrderLink.findUnique({ where });

    if (event.type === 'PLACED') {
      if (link?.externalStatus === 'CANCELLED' && !link.orderId) return { ignored: true, note: `O ${label} cancelou o pedido antes de ele chegar.` };
      if (link?.orderId) return { ignored: true, note: 'Pedido já recebido.' };
      const order = (event.payload as { order?: unknown }).order;
      if (!order) throw new HubError('Evento PLACED sem os dados do pedido.');
      const { dto, amounts } =
        channel === 'KEETA' ? keetaOrderToDto({ ...(order as KeetaOrder), id: externalId }) : ifoodOrderToDto({ ...(order as IfoodOrder), id: externalId });
      // Item sem código PDV no cardápio: o pedido entra assim mesmo (o cliente já pagou e o iFood cancela
      // pedido não confirmado), com o nome do iFood e sem custo. O aviso fica no evento para o dono corrigir o código.
      const created = await this.channels.importOrder(tenantId, dto, { externalStatus: 'PLACED', externalAmounts: amounts });
      if (created.duplicated) return { ignored: true, note: 'Pedido já recebido.' };
      return created.unmatched.length
        ? { note: `Pedido #${created.number} entrou, mas estes itens não têm código PDV no cardápio (sem ficha técnica): ${created.unmatched.join(', ')}.` }
        : {};
    }

    if (event.type === 'CANCELLED') {
      const reason = (event.payload as { metadata?: { reason?: string }; reason?: string }).reason ?? (event.payload as { metadata?: { reason?: string } }).metadata?.reason;
      await this.prisma.$transaction(async (tx) => {
        await tx.channelOrderLink.upsert({
          where,
          update: { externalStatus: 'CANCELLED' },
          create: { tenantId, channel, externalId, externalStatus: 'CANCELLED' },
        });
        const orderId = link?.orderId;
        if (orderId) await this.orders.cancelFromChannel(tx, tenantId, orderId, `Cancelado pelo ${label}${reason ? `: ${String(reason).slice(0, 200)}` : ''}`);
      });
      return link?.orderId ? {} : { note: 'Cancelamento anotado: o pedido ainda não tinha chegado.' };
    }

    // Demais eventos: só a situação no iFood (o nosso status segue o painel e a cozinha).
    if (!link) return { ignored: true, note: 'Pedido ainda não recebido.' };
    if (FINAL_STATUSES.includes(link.externalStatus)) return { ignored: true, note: `Pedido já ${link.externalStatus === 'CANCELLED' ? 'cancelado' : 'concluído'} no ${label}.` };
    await this.prisma.channelOrderLink.update({ where: { id: link.id }, data: { externalStatus: event.type } });
    return {};
  }
}
