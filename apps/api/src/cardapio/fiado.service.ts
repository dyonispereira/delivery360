import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  allocateFiadoPayment,
  FiadoError,
  fiadoBalance,
  localDay,
  PDV_PAYMENT_METHODS,
  pdvPayLabel,
  storeTimezone,
  type FiadoChargeLike,
  type FiadoCustomerDetail,
  type FiadoCustomerRow,
} from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { EventsService } from '../core/events.service';
import type { FiadoLimitDto, FiadoPaymentDto } from './cardapio.dto';
import { SalesLockService } from './sales-lock.service';

const day = (d: Date) => d.toISOString().slice(0, 10);
const asLike = (c: { id: string; amountCents: number; paidCents: number; dueDate: Date; createdAt: Date }): FiadoChargeLike => ({
  id: c.id,
  amountCents: c.amountCents,
  paidCents: c.paidCents,
  dueDate: day(c.dueDate),
  createdAt: c.createdAt.toISOString(),
});

/**
 * Fiado (venda a prazo no balcão). A venda fiada nasce no PDV (pagamento "Fiado") e vira uma dívida
 * do cliente com vencimento. Aqui: lista de quem deve, extrato do cliente, recebimento (parcial ou total,
 * abatendo a dívida mais antiga primeiro) e limite por cliente.
 *
 * Financeiro: a venda fiada fica em aberto em contas a receber (1.8); cada recebimento entra no caixa
 * no dia em que o cliente pagou (evento fiado.pagamento), pelo valor que entrou de fato.
 */
@Injectable()
export class FiadoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly audit: AuditService,
    private readonly salesLock: SalesLockService,
  ) {}

  private async today(tenantId: string) {
    const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { timezone: true, city: true } });
    return localDay(new Date(), storeTimezone(store));
  }

  /** Clientes com fiado em aberto (os com atraso primeiro). */
  async list(tenantId: string, all = false): Promise<FiadoCustomerRow[]> {
    const today = await this.today(tenantId);
    const customers = await this.prisma.customer.findMany({
      where: { tenantId, fiadoCharges: { some: all ? { status: { not: 'CANCELLED' } } : { status: 'OPEN' } } },
      select: {
        id: true,
        name: true,
        phone: true,
        creditLimitCents: true,
        fiadoCharges: { where: { status: 'OPEN' } },
        fiadoPayments: { orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true } },
      },
      take: 500,
    });
    return customers
      .map((c) => ({
        customerId: c.id,
        name: c.name,
        phone: c.phone,
        creditLimitCents: c.creditLimitCents,
        lastPaymentAt: c.fiadoPayments[0]?.createdAt.toISOString() ?? null,
        ...fiadoBalance(c.fiadoCharges.map(asLike), today),
      }))
      .sort((a, b) => b.overdueCents - a.overdueCents || b.openCents - a.openCents || a.name.localeCompare(b.name));
  }

  /** Extrato do cliente: vendas fiadas e pagamentos. */
  async detail(tenantId: string, customerId: string): Promise<FiadoCustomerDetail> {
    const today = await this.today(tenantId);
    const c = await this.prisma.customer.findFirst({
      where: { id: customerId, tenantId },
      select: {
        id: true,
        name: true,
        phone: true,
        creditLimitCents: true,
        fiadoCharges: { orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }], include: { order: { select: { number: true } } } },
        fiadoPayments: { orderBy: { createdAt: 'desc' }, take: 100 },
      },
    });
    if (!c) throw new NotFoundException('Cliente não encontrado.');
    const numberOf = new Map(c.fiadoCharges.map((x) => [x.id, x.order.number]));
    const open = c.fiadoCharges.filter((x) => x.status === 'OPEN');
    return {
      customerId: c.id,
      name: c.name,
      phone: c.phone,
      creditLimitCents: c.creditLimitCents,
      lastPaymentAt: c.fiadoPayments[0]?.createdAt.toISOString() ?? null,
      ...fiadoBalance(open.map(asLike), today),
      charges: c.fiadoCharges.map((x) => ({
        id: x.id,
        orderId: x.orderId,
        orderNumber: x.order.number,
        createdAt: x.createdAt.toISOString(),
        dueDate: day(x.dueDate),
        amountCents: x.amountCents,
        paidCents: x.paidCents,
        status: x.status as 'OPEN' | 'PAID' | 'CANCELLED',
        overdue: x.status === 'OPEN' && day(x.dueDate) < today,
      })),
      payments: c.fiadoPayments.map((p) => ({
        id: p.id,
        createdAt: p.createdAt.toISOString(),
        amountCents: p.amountCents,
        methodLabel: pdvPayLabel(p.method, p.cardKind),
        userName: p.userName,
        note: p.note,
        orders: (p.allocations as { chargeId: string; amountCents: number }[]).map((a) => ({ orderNumber: numberOf.get(a.chargeId) ?? 0, amountCents: a.amountCents })),
      })),
    };
  }

  /**
   * Recebe um pagamento do fiado. Abate as dívidas que vencem antes. Com caixa aberto, entra naquele caixa
   * (o dinheiro vai para a gaveta). Mandar de novo com a mesma chave devolve o mesmo pagamento.
   */
  async receive(tenantId: string, userId: string, customerId: string, dto: FiadoPaymentDto) {
    const requestKey = `fiado:${dto.requestKey}`;
    const repeated = await this.prisma.fiadoPayment.findUnique({ where: { tenantId_requestKey: { tenantId, requestKey } } });
    if (repeated) return { paymentId: repeated.id, repeated: true, detail: await this.detail(tenantId, customerId) };
    const method = PDV_PAYMENT_METHODS.find((m) => m.key === dto.key);
    if (!method) throw new BadRequestException('Forma de pagamento inválida.');
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    let paymentId: string;
    try {
      paymentId = await this.prisma.$transaction(
        async (tx) => {
          // Dinheiro de hoje não entra no caixa de outro dia.
          await this.salesLock.assertCashOfToday(tx, tenantId);
          const customer = await tx.customer.findFirst({ where: { id: customerId, tenantId }, select: { id: true, name: true } });
          if (!customer) throw new NotFoundException('Cliente não encontrado.');
          // Trava as dívidas do cliente: dois recebimentos ao mesmo tempo não abatem a mesma parte.
          await tx.$queryRaw`SELECT id FROM fiado_charges WHERE customer_id = ${customerId}::uuid AND status = 'OPEN' FOR UPDATE`;
          const open = await tx.fiadoCharge.findMany({ where: { tenantId, customerId, status: 'OPEN' } });
          let allocations;
          try {
            allocations = allocateFiadoPayment(open.map(asLike), dto.amountCents);
          } catch (e) {
            if (e instanceof FiadoError) throw new BadRequestException(e.message);
            throw e;
          }
          for (const a of allocations) {
            const c = open.find((x) => x.id === a.chargeId)!;
            const paid = c.paidCents + a.amountCents;
            await tx.fiadoCharge.update({ where: { id: c.id }, data: { paidCents: paid, status: paid >= c.amountCents ? 'PAID' : 'OPEN' } });
          }
          const session = await tx.cashSession.findUnique({ where: { openKey: tenantId }, select: { id: true } });
          const pay = await tx.fiadoPayment.create({
            data: {
              tenantId,
              customerId,
              sessionId: session?.id ?? null,
              method: method.method,
              cardKind: method.cardKind,
              amountCents: dto.amountCents,
              allocations: allocations as unknown as Prisma.InputJsonValue,
              note: dto.note?.trim() || null,
              userId,
              userName: user?.name ?? null,
              requestKey,
            },
          });
          await this.events.publish(tenantId, 'fiado.pagamento', { paymentId: pay.id }, tx);
          await this.audit.log({ tenantId, userId, action: 'fiado.payment', entity: 'customer', entityId: customerId, after: { amountCents: dto.amountCents, key: dto.key, allocations } }, tx);
          return pay.id;
        },
        { isolationLevel: 'ReadCommitted' },
      );
    } catch (e) {
      // A mesma chave chegou duas vezes ao mesmo tempo: devolve a que gravou primeiro.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const first = await this.prisma.fiadoPayment.findUniqueOrThrow({ where: { tenantId_requestKey: { tenantId, requestKey } } });
        return { paymentId: first.id, repeated: true, detail: await this.detail(tenantId, customerId) };
      }
      throw e;
    }
    return { paymentId, repeated: false, detail: await this.detail(tenantId, customerId) };
  }

  /** Limite do fiado do cliente (vazio = sem limite). */
  async setLimit(tenantId: string, userId: string, customerId: string, dto: FiadoLimitDto) {
    const c = await this.prisma.customer.findFirst({ where: { id: customerId, tenantId }, select: { creditLimitCents: true } });
    if (!c) throw new NotFoundException('Cliente não encontrado.');
    const creditLimitCents = dto.creditLimitCents ?? null;
    await this.prisma.customer.update({ where: { id: customerId }, data: { creditLimitCents } });
    await this.audit.log({ tenantId, userId, action: 'fiado.limit', entity: 'customer', entityId: customerId, before: { creditLimitCents: c.creditLimitCents }, after: { creditLimitCents } });
    return { creditLimitCents };
  }
}
