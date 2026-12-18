import { BadRequestException, ConflictException, HttpException, HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import {
  CHAT_MAX_PER_SIDE,
  chatOpen,
  chatWhatsappText,
  cleanChatText,
  nearAddress,
  shouldNotifyCustomer,
  type ChatSender,
} from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { publicWebUrl } from '../whatsapp/order-messages';
import { EntregasService } from './entregas.service';

const messageSelect = { id: true, sender: true, senderName: true, body: true, createdAt: true, readAt: true } as const;

/**
 * Chat da entrega entre o motoboy e o cliente (regra em shared/delivery-chat.ts).
 * Escreve só com o pedido a caminho; depois fica só para leitura (a loja vê no detalhe do pedido).
 */
@Injectable()
export class DeliveryChatService {
  private readonly log = new Logger(DeliveryChatService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly entregas: EntregasService,
    private readonly whatsapp: WhatsappService,
  ) {}

  // ---------- Motoboy ----------

  /** Mensagens do pedido para o motoboy (as do cliente ficam como lidas). */
  async courierMessages(accessToken: string, orderId: string) {
    const { order } = await this.courierOrder(accessToken, orderId);
    await this.markRead(order.id, 'CUSTOMER');
    return this.view(order, 'COURIER');
  }

  async courierSend(accessToken: string, orderId: string, raw: unknown) {
    const { courier, order } = await this.courierOrder(accessToken, orderId);
    const text = this.validText(raw);
    if (!chatOpen(order.status)) throw new ConflictException('O chat só funciona com o pedido a caminho.');
    await this.checkLimit(order.id, 'COURIER');
    const firstName = courier.name.trim().split(/\s+/)[0] || 'Motoboy';
    const msg = await this.prisma.deliveryChatMessage.create({
      data: { tenantId: order.tenantId, orderId: order.id, sender: 'COURIER', courierId: courier.id, senderName: firstName, body: text },
    });
    await this.markRead(order.id, 'CUSTOMER');
    await this.notifyCustomer(order, courier.name, msg.id, text);
    return this.view(order, 'COURIER');
  }

  // ---------- Cliente (página do pedido, pelo código secreto) ----------

  async customerMessages(trackingCode: string) {
    const order = await this.customerOrder(trackingCode);
    await this.markRead(order.id, 'COURIER');
    return this.view(order, 'CUSTOMER');
  }

  async customerSend(trackingCode: string, raw: unknown) {
    const order = await this.customerOrder(trackingCode);
    const text = this.validText(raw);
    if (!chatOpen(order.status)) throw new ConflictException('O chat com o motoboy só funciona com o pedido a caminho.');
    await this.checkLimit(order.id, 'CUSTOMER');
    const firstName = order.customerName.trim().split(/\s+/)[0] || 'Cliente';
    await this.prisma.deliveryChatMessage.create({
      data: { tenantId: order.tenantId, orderId: order.id, sender: 'CUSTOMER', senderName: firstName, body: text },
    });
    await this.markRead(order.id, 'COURIER');
    return this.view(order, 'CUSTOMER');
  }

  // ---------- Loja (detalhe do pedido, só leitura) ----------

  async storeMessages(tenantId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, tenantId }, select: { id: true } });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    const messages = await this.prisma.deliveryChatMessage.findMany({
      where: { orderId },
      orderBy: { createdAt: 'asc' },
      select: { ...messageSelect, whatsapp: true },
    });
    return { messages };
  }

  // ---------- Internos ----------

  private async courierOrder(accessToken: string, orderId: string) {
    const courier = await this.entregas.courierByToken(accessToken);
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, tenantId: courier.tenantId, type: 'DELIVERY', batch: { courierId: courier.id } },
      select: { id: true, tenantId: true, number: true, status: true, channel: true, customerName: true, customerPhone: true, trackingCode: true, destinationLat: true, destinationLng: true },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    return { courier, order };
  }

  private async customerOrder(trackingCode: string) {
    const order = await this.prisma.order.findUnique({
      where: { trackingCode },
      select: {
        id: true, tenantId: true, type: true, status: true, customerName: true,
        batch: { select: { courier: { select: { name: true, lastLat: true, lastLng: true, lastLocationAt: true } } } },
        destinationLat: true, destinationLng: true,
      },
    });
    if (!order || order.type !== 'DELIVERY') throw new NotFoundException('Pedido não encontrado.');
    return order;
  }

  private validText(raw: unknown) {
    const text = cleanChatText(raw);
    if (!text) throw new BadRequestException('Escreva a mensagem.');
    return text;
  }

  private async checkLimit(orderId: string, sender: ChatSender) {
    const count = await this.prisma.deliveryChatMessage.count({ where: { orderId, sender } });
    if (count >= CHAT_MAX_PER_SIDE) {
      throw new HttpException('Limite de mensagens deste pedido atingido. Se precisar, ligue para o restaurante.', HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  /** Quem abre o chat vê as mensagens do outro lado: marca como lidas. */
  private async markRead(orderId: string, from: ChatSender) {
    await this.prisma.deliveryChatMessage.updateMany({ where: { orderId, sender: from, readAt: null }, data: { readAt: new Date() } });
  }

  private async view(
    order: {
      id: string;
      status: string;
      destinationLat: number | null;
      destinationLng: number | null;
      batch?: { courier: { name: string; lastLat: number | null; lastLng: number | null; lastLocationAt: Date | null } } | null;
    },
    me: ChatSender,
  ) {
    const messages = await this.prisma.deliveryChatMessage.findMany({ where: { orderId: order.id }, orderBy: { createdAt: 'asc' }, select: messageSelect });
    const courier = order.batch?.courier;
    return {
      open: chatOpen(order.status),
      status: order.status,
      // Para o cliente: primeiro nome do motoboy e se ele já está na porta.
      courierName: me === 'CUSTOMER' && courier ? courier.name.split(' ')[0] : undefined,
      courierNear:
        me === 'CUSTOMER' && courier && chatOpen(order.status)
          ? (nearAddress({ lat: courier.lastLat, lng: courier.lastLng, at: courier.lastLocationAt }, { lat: order.destinationLat, lng: order.destinationLng })?.near ?? false)
          : undefined,
      messages: messages.map((m) => ({ ...m, mine: m.sender === me })),
    };
  }

  /**
   * Mensagem do motoboy também vai ao WhatsApp do cliente (pelo número da loja), com o link para responder.
   * Só pedidos do próprio cardápio/telefone (nos apps o cliente não conhece a nossa página) e com intervalo
   * entre avisos. Nunca trava o envio da mensagem.
   */
  private async notifyCustomer(
    order: { id: string; tenantId: string; number: number; channel: string; customerPhone: string; trackingCode: string },
    courierName: string,
    messageId: string,
    text: string,
  ) {
    if (order.channel !== 'LOJA') return;
    const web = publicWebUrl();
    if (!web) return;
    const last = await this.prisma.deliveryChatMessage.findFirst({
      where: { orderId: order.id, sender: 'COURIER', whatsapp: 'SENT' },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (!shouldNotifyCustomer(last?.createdAt)) return;
    try {
      const store = await this.prisma.store.findUnique({ where: { tenantId: order.tenantId }, select: { displayName: true } });
      const result = await this.whatsapp.sendStoreText(
        order.tenantId,
        order.customerPhone,
        chatWhatsappText({ courierName, storeName: store?.displayName ?? 'loja', orderNumber: order.number, text, url: `${web}/pedido/${order.trackingCode}` }),
      );
      await this.prisma.deliveryChatMessage.update({ where: { id: messageId }, data: { whatsapp: result } });
    } catch (e) {
      this.log.warn(`Chat da entrega: aviso no WhatsApp não saiu (${(e as Error).message})`);
    }
  }
}
