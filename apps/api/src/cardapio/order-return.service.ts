import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DELIVERY_FAIL_LABELS, WRITE_OFF_LABELS, type WriteOffKind } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { StockService } from '../estoque/stock.service';
import { OrdersService } from './orders.service';

/**
 * Devolução de entrega (o motoboy voltou com o pedido). Na tela de despacho a loja escolhe:
 * - Novo despacho: atribui a um motoboy de novo (fluxo normal do painel);
 * - Perda ou Uso e consumo: cancela o pedido e registra a baixa do que a ficha técnica usa.
 *   O cancelamento devolve ao estoque o que a venda tirou e a baixa tira de novo como perda/consumo,
 *   então o estoque sai uma vez só e o custo aparece na linha certa da DRE.
 */
@Injectable()
export class OrderReturnService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly stock: StockService,
  ) {}

  async treat(tenantId: string, userId: string, orderId: string, kind: WriteOffKind, note?: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, tenantId },
      select: { id: true, number: true, status: true, type: true, deliveryIssue: true },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    if (!order.deliveryIssue) throw new BadRequestException('Este pedido não voltou da entrega.');
    const done = await this.stock.findOrderWriteOff(tenantId, orderId);
    if (done) return { ok: true, already: true, writeOff: done };
    const text = note?.trim() || null;
    if (order.status === 'READY') {
      const reason = DELIVERY_FAIL_LABELS[order.deliveryIssue];
      await this.orders.updateStatus(tenantId, userId, orderId, 'CANCELLED', `Devolução da entrega (${reason}): ${WRITE_OFF_LABELS[kind]}${text ? ` · ${text}` : ''}`);
    } else if (order.status !== 'CANCELLED') {
      throw new ConflictException('Este pedido mudou de situação. Atualize a tela.');
    }
    const writeOff = await this.stock.writeOffOrder(tenantId, userId, orderId, kind, text);
    return { ok: true, writeOff };
  }
}
