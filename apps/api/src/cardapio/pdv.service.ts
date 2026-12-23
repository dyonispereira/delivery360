import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type CashSession } from '@prisma/client';
import { addDaysToDay, checkFiadoLimit, FIADO_DEFAULT_DAYS, FiadoError, fiadoOpenCents, localDay, pdvPayLabel, PdvPaymentError, settlePayments, storeTimezone, type CashSessionView, type CashSummary, type PdvSaleRow } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { EventsService } from '../core/events.service';
import { FiscalService } from '../fiscal/fiscal.service';
import { normalizeDocument } from './document';
import { CashMovementDto, CloseCashDto, OpenCashDto, PdvSaleDto } from './cardapio.dto';
import { nullIfRepeated, OrdersService, trackingCode } from './orders.service';
import { normalizePhone } from './order-pricing';
import { refundOrderPoints } from './loyalty.service';
import { attachPdvPix } from './pdv-pix.service';
import { attachPointCharges, PdvPointService } from './pdv-point.service';
import { isStaleCash, SalesLockService } from './sales-lock.service';

type Db = Prisma.TransactionClient | PrismaService;
const BALCAO_CUSTOMER_KEY = 'balcao';
const brl = (c: number) => `R$ ${(c / 100).toFixed(2).replace('.', ',')}`;
const CASH = 'CASH_ON_DELIVERY';

/**
 * PDV (venda de balcão) e caixa.
 *
 * O caixa abre com o fundo de troco; cada venda do balcão é um pedido COUNTER pago na hora (pode dividir
 * em várias formas, com troco no dinheiro). Vai para a cozinha ou sai entregue na hora. O cupom pode ser
 * não fiscal ou NFC-e. No fechamento o caixa conta a gaveta e o sistema mostra a diferença.
 *
 * Financeiro: cada pagamento entra no caixa (1.8 Balcão) com a sua forma, pelo valor que entrou de fato.
 */
@Injectable()
export class PdvService {
  private readonly log = new Logger(PdvService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly events: EventsService,
    private readonly audit: AuditService,
    private readonly fiscal: FiscalService,
    private readonly point: PdvPointService,
    private readonly salesLock: SalesLockService,
  ) {}

  private async userName(userId: string) {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    return u?.name.trim().split(/\s+/).slice(0, 2).join(' ') || null;
  }

  // ---------- Caixa ----------

  /** Loja fechada (horário ou botão): a tela avisa antes de montar a venda. */
  storeIsClosed(tenantId: string) {
    return this.salesLock.storeIsClosed(tenantId);
  }

  async current(tenantId: string): Promise<CashSessionView | null> {
    const s = await this.prisma.cashSession.findUnique({ where: { openKey: tenantId } });
    return s ? this.view(this.prisma, s) : null;
  }

  async open(tenantId: string, userId: string, dto: OpenCashDto) {
    const name = await this.userName(userId);
    try {
      const s = await this.prisma.cashSession.create({
        data: { tenantId, openKey: tenantId, openingCents: dto.openingCents, openedById: userId, openedByName: name },
      });
      await this.audit.log({ tenantId, userId, action: 'cash.open', entity: 'cash_session', entityId: s.id, after: { openingCents: dto.openingCents } });
      return this.view(this.prisma, s);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('O caixa já está aberto.');
      throw e;
    }
  }

  /** Trava o caixa aberto para receber: tem que ser o de hoje. O de outro dia só aceita sangria, suprimento e fechamento. */
  async lockForSale(tx: Prisma.TransactionClient, tenantId: string) {
    const session = await this.lockOpen(tx, tenantId);
    await this.salesLock.assertCashOfToday(tx, tenantId);
    return session;
  }

  /** Como o `lockForSale`, mas devolve null quando não há caixa aberto. */
  async lockForSaleIfAny(tx: Prisma.TransactionClient, tenantId: string) {
    const session = await this.lockOpenIfAny(tx, tenantId);
    if (session) await this.salesLock.assertCashOfToday(tx, tenantId);
    return session;
  }

  /** Trava o caixa aberto, de qualquer dia (conferir, movimentar e fechar). */
  async lockOpen(tx: Prisma.TransactionClient, tenantId: string) {
    const session = await this.lockOpenIfAny(tx, tenantId);
    if (!session) throw new ConflictException('Abra o caixa antes.');
    return session;
  }

  /** Como o `lockOpen`, mas devolve null quando não há caixa aberto. */
  async lockOpenIfAny(tx: Prisma.TransactionClient, tenantId: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM cash_sessions WHERE open_key = ${tenantId}::uuid FOR UPDATE`;
    return rows.length ? tx.cashSession.findUniqueOrThrow({ where: { id: rows[0].id } }) : null;
  }

  /** Quanto dinheiro deveria haver na gaveta agora. */
  async expectedCash(tx: Prisma.TransactionClient, session: CashSession) {
    return (await this.summary(tx, session)).expectedCashCents;
  }

  /** Sangria (tirar dinheiro da gaveta) ou suprimento (colocar troco). */
  async movement(tenantId: string, userId: string, dto: CashMovementDto) {
    const name = await this.userName(userId);
    const session = await this.prisma.$transaction(async (tx) => {
      const s = await this.lockOpen(tx, tenantId);
      if (dto.kind === 'SANGRIA') {
        const sum = await this.summary(tx, s);
        if (dto.amountCents > sum.expectedCashCents) {
          throw new BadRequestException(`A gaveta deveria ter ${brl(sum.expectedCashCents)} em dinheiro. Não dá para tirar ${brl(dto.amountCents)}.`);
        }
      }
      await tx.cashMovement.create({ data: { tenantId, sessionId: s.id, kind: dto.kind, amountCents: dto.amountCents, reason: dto.reason?.trim() || null, userId, userName: name } });
      await this.audit.log({ tenantId, userId, action: `cash.${dto.kind.toLowerCase()}`, entity: 'cash_session', entityId: s.id, after: { amountCents: dto.amountCents, reason: dto.reason } }, tx);
      return s;
    });
    return this.view(this.prisma, session);
  }

  /** Fecha o caixa: grava a contagem, o esperado e a diferença, e congela o resumo. */
  async close(tenantId: string, userId: string, dto: CloseCashDto) {
    const name = await this.userName(userId);
    const closed = await this.prisma.$transaction(async (tx) => {
      const s = await this.lockOpen(tx, tenantId);
      const now = new Date();
      const summary = await this.summary(tx, s, now);
      const difference = dto.countedCents - summary.expectedCashCents;
      const done = await tx.cashSession.update({
        where: { id: s.id },
        data: {
          status: 'CLOSED',
          openKey: null,
          closedAt: now,
          closedById: userId,
          closedByName: name,
          countedCents: dto.countedCents,
          expectedCents: summary.expectedCashCents,
          differenceCents: difference,
          notes: dto.notes?.trim() || null,
          summary: summary as unknown as Prisma.InputJsonValue,
        },
      });
      await this.audit.log({ tenantId, userId, action: 'cash.close', entity: 'cash_session', entityId: s.id, after: { countedCents: dto.countedCents, expectedCents: summary.expectedCashCents, differenceCents: difference } }, tx);
      return done;
    });
    return this.view(this.prisma, closed);
  }

  async history(tenantId: string) {
    const list = await this.prisma.cashSession.findMany({ where: { tenantId }, orderBy: { openedAt: 'desc' }, take: 30 });
    return Promise.all(list.map((s) => this.view(this.prisma, s)));
  }

  async session(tenantId: string, id: string) {
    const s = await this.prisma.cashSession.findFirst({ where: { id, tenantId } });
    if (!s) throw new NotFoundException('Caixa não encontrado.');
    return this.view(this.prisma, s);
  }

  private async view(db: Db, s: CashSession): Promise<CashSessionView> {
    const [movements, summary, store] = await Promise.all([
      db.cashMovement.findMany({ where: { sessionId: s.id }, orderBy: { createdAt: 'asc' } }),
      s.status === 'CLOSED' && s.summary ? Promise.resolve(s.summary as unknown as CashSummary) : this.summary(db, s),
      db.store.findUnique({ where: { tenantId: s.tenantId }, select: { timezone: true, city: true } }),
    ]);
    return {
      id: s.id,
      status: s.status,
      openedAt: s.openedAt.toISOString(),
      stale: s.status === 'OPEN' && isStaleCash(s.openedAt, storeTimezone(store)),
      openedByName: s.openedByName,
      closedAt: s.closedAt?.toISOString() ?? null,
      closedByName: s.closedByName,
      countedCents: s.countedCents,
      expectedCents: s.expectedCents,
      differenceCents: s.differenceCents,
      notes: s.notes,
      summary,
      movements: movements.map((m) => ({ id: m.id, kind: m.kind, amountCents: m.amountCents, reason: m.reason, userName: m.userName, createdAt: m.createdAt.toISOString() })),
    };
  }

  /** Vendas do balcão e pagamentos do salão no período do caixa, por forma de pagamento. */
  private async summary(db: Db, s: CashSession, until = new Date()): Promise<CashSummary> {
    const [pdv, tabPays, movements, cancelled, fiadoPays] = await Promise.all([
      // Venda de balcão cancelada: o dinheiro volta na hora, sai do caixa. Pedido por telefone recebido e depois
      // cancelado continua na gaveta: a devolução ao cliente fica como conta a pagar (2.5), senão contaria duas vezes.
      // Fiado de pedido cancelado não é mais "a receber".
      db.counterPayment.findMany({
        where: { sessionId: s.id, NOT: { AND: [{ order: { status: 'CANCELLED' } }, { OR: [{ order: { type: 'COUNTER' } }, { method: 'FIADO' }] }] } },
        select: { orderId: true, method: true, cardKind: true, amountCents: true, changeCents: true },
      }),
      db.tabPayment.findMany({ where: { tenantId: s.tenantId, createdAt: { gte: s.openedAt, lte: s.closedAt ?? until } }, select: { method: true, amountCents: true } }),
      db.cashMovement.findMany({ where: { sessionId: s.id }, select: { kind: true, amountCents: true } }),
      db.order.count({ where: { tenantId: s.tenantId, type: 'COUNTER', status: 'CANCELLED', counterPayments: { some: { sessionId: s.id } } } }),
      // Fiado recebido com este caixa aberto: entra na gaveta/forma de pagamento dele.
      db.fiadoPayment.findMany({ where: { sessionId: s.id }, select: { method: true, cardKind: true, amountCents: true } }),
    ]);
    const rows = new Map<string, { label: string; pdvCents: number; salaoCents: number; totalCents: number }>();
    const add = (label: string, pdvCents: number, salaoCents: number) => {
      const r = rows.get(label) ?? { label, pdvCents: 0, salaoCents: 0, totalCents: 0 };
      r.pdvCents += pdvCents;
      r.salaoCents += salaoCents;
      r.totalCents += pdvCents + salaoCents;
      rows.set(label, r);
    };
    // Venda fiada não entra na gaveta: aparece numa linha própria, a receber.
    for (const p of pdv) add(p.method === 'FIADO' ? 'Fiado (a receber)' : pdvPayLabel(p.method, p.cardKind), p.amountCents, 0);
    for (const p of fiadoPays) add(`${pdvPayLabel(p.method, p.cardKind)}`, p.amountCents, 0);
    for (const p of tabPays) add(p.method === CASH ? 'Dinheiro' : p.method === 'PIX' ? 'Pix' : 'Cartão (salão)', 0, p.amountCents);
    const order = ['Dinheiro', 'Pix', 'Débito', 'Crédito', 'Cartão (salão)', 'Fiado (a receber)'];
    const byMethod = [...rows.values()].sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label));
    const cashSalesCents = [...pdv, ...fiadoPays].filter((p) => p.method === CASH).reduce((t, p) => t + p.amountCents, 0) + tabPays.filter((p) => p.method === CASH).reduce((t, p) => t + p.amountCents, 0);
    const suprimentoCents = movements.filter((m) => m.kind === 'SUPRIMENTO').reduce((t, m) => t + m.amountCents, 0);
    const sangriaCents = movements.filter((m) => m.kind === 'SANGRIA').reduce((t, m) => t + m.amountCents, 0);
    const salesCents = pdv.reduce((t, p) => t + p.amountCents, 0);
    return {
      openingCents: s.openingCents,
      byMethod,
      salesCount: new Set(pdv.map((p) => p.orderId)).size,
      salesCents,
      cancelledCount: cancelled,
      cashSalesCents,
      changeCents: pdv.reduce((t, p) => t + p.changeCents, 0),
      suprimentoCents,
      sangriaCents,
      expectedCashCents: s.openingCents + cashSalesCents + suprimentoCents - sangriaCents,
      fiadoSoldCents: pdv.filter((p) => p.method === 'FIADO').reduce((t, p) => t + p.amountCents, 0),
      fiadoReceivedCents: fiadoPays.reduce((t, p) => t + p.amountCents, 0),
    };
  }

  // ---------- Venda ----------

  /**
   * Fecha uma venda de balcão: confere preço (o do servidor) e pagamentos, grava o pedido já pago e,
   * se pedido, emite a NFC-e. A venda vale mesmo se a nota falhar (o caixa emite de novo depois).
   */
  async sale(tenantId: string, userId: string, dto: PdvSaleDto) {
    if (!dto.items.length) throw new BadRequestException('Adicione pelo menos um item.');
    const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { tenantId: true, timezone: true, city: true } });
    if (!store) throw new BadRequestException('Configure a loja em Cardápio e pedidos antes de usar o PDV.');
    // Venda mandada de novo (resposta perdida, duplo clique): devolve a mesma, sem gravar outra no caixa.
    const requestKey = dto.requestKey ? `pdv:${dto.requestKey}` : null;
    const repeated = await this.orders.orderByRequestKey(tenantId, requestKey);
    if (repeated) return this.saleResult(tenantId, repeated.id);
    // O cliente que já pagou o Pix ou o cartão antes do bloqueio leva a venda dele (cobrança nova é recusada antes de cobrar).
    if (!dto.pixChargeIds?.length && !dto.pointChargeIds?.length) {
      await this.salesLock.assertNotOverdue(tenantId, 'STAFF');
      await this.salesLock.assertStoreOpen(tenantId, 'STAFF');
    }
    if (dto.receipt === 'NFCE' && !(await this.fiscal.canEmit(tenantId))) {
      throw new BadRequestException('A NFC-e não está configurada. Complete os Dados fiscais ou use o cupom não fiscal.');
    }
    let document: string | null = null;
    if (dto.document?.replace(/\D/g, '')) {
      document = normalizeDocument(dto.document);
      if (!document) throw new BadRequestException('CPF/CNPJ inválido. Confira os números.');
    }
    const { priced, costOf } = await this.orders.priceStaffItems(tenantId, dto.items);
    const discountCents = dto.discountCents ?? 0;
    if (discountCents > priced.subtotalCents) throw new BadRequestException('O desconto passa do valor dos itens.');
    const totalCents = priced.subtotalCents - discountCents;
    if (totalCents === 0 && dto.receipt === 'NFCE') throw new BadRequestException('Venda sem valor (cortesia) não tem NFC-e. Use o cupom não fiscal.');
    let settled;
    try {
      settled = settlePayments(totalCents, dto.payments);
    } catch (e) {
      if (e instanceof PdvPaymentError) throw new BadRequestException(e.message);
      throw e;
    }
    const byMethod = new Map<string, number>();
    for (const p of settled) byMethod.set(p.method, (byMethod.get(p.method) ?? 0) + p.amountCents);
    const main = [...byMethod.entries()].sort((a, b) => b[1] - a[1])[0][0] as (typeof settled)[number]['method'];
    // Fiado: a dívida fica no nome do cliente (telefone), com vencimento. Sem cliente não dá para vender fiado.
    const fiadoCents = settled.filter((p) => p.key === 'FIADO').reduce((s, p) => s + p.amountCents, 0);
    let fiado: { phone: string; name: string; dueDate: string } | null = null;
    if (fiadoCents > 0) {
      if (!dto.fiado) throw new BadRequestException('Venda fiada: informe o telefone e o nome do cliente.');
      const phone = normalizePhone(dto.fiado.phone);
      if (!phone) throw new BadRequestException('Telefone do cliente inválido. Use DDD + número.');
      const today = localDay(new Date(), storeTimezone(store));
      const dueDate = dto.fiado.dueDate || addDaysToDay(today, FIADO_DEFAULT_DAYS);
      if (dueDate < today) throw new BadRequestException('O vencimento do fiado não pode ser antes de hoje.');
      fiado = { phone, name: dto.fiado.name.trim(), dueDate };
    }
    const cashier = await this.userName(userId);
    const status = dto.kitchen ? 'PAID' : 'COMPLETED';
    const now = new Date();

    const order = await this.orders.withOrderNumber(tenantId, async (tx, number) => {
      const session = await this.lockForSale(tx, tenantId);
      const customer = fiado
        ? await tx.customer.upsert({
            where: { tenantId_phone: { tenantId, phone: fiado.phone } },
            update: {},
            create: { tenantId, phone: fiado.phone, name: fiado.name },
          })
        : await tx.customer.upsert({
            where: { tenantId_phone: { tenantId, phone: BALCAO_CUSTOMER_KEY } },
            update: {},
            create: { tenantId, phone: BALCAO_CUSTOMER_KEY, name: 'Balcão' },
          });
      if (fiado) {
        const open = await tx.fiadoCharge.findMany({ where: { tenantId, customerId: customer.id, status: 'OPEN' }, select: { amountCents: true, paidCents: true } });
        try {
          checkFiadoLimit(open.reduce((s, c) => s + fiadoOpenCents({ ...c, id: '', dueDate: '' }), 0), fiadoCents, customer.creditLimitCents);
        } catch (e) {
          if (e instanceof FiadoError) throw new BadRequestException(e.message);
          throw e;
        }
      }
      const created = await tx.order.create({
        data: {
          tenantId,
          number,
          trackingCode: trackingCode(),
          requestKey,
          customerId: customer.id,
          type: 'COUNTER',
          status,
          channel: 'LOJA',
          customerName: dto.customerName?.trim() || fiado?.name || 'Balcão',
          customerPhone: fiado?.phone ?? '',
          customerDocument: document,
          waiterName: cashier,
          notes: dto.notes?.trim() || null,
          subtotalCents: priced.subtotalCents,
          promoDiscountCents: priced.promoDiscountCents,
          discountCents,
          deliveryFeeCents: 0,
          totalCents,
          paymentMethod: main,
          deliveredAt: dto.kitchen ? null : now,
          items: {
            create: priced.items.map((i) => ({
              productId: i.productId,
              name: i.name,
              unitPriceCents: i.unitPriceCents,
              listUnitPriceCents: i.listUnitPriceCents,
              unitCostCents: costOf(i.productId, i.options.map((o) => o.optionId)),
              quantity: i.quantity,
              notes: i.notes,
              totalCents: i.totalCents,
              options: { create: i.options.map((o) => ({ optionId: o.optionId, groupName: o.groupName, name: o.name, priceCents: o.priceCents })) },
            })),
          },
          counterPayments: {
            create: settled.map((p) => ({ tenantId, sessionId: session.id, method: p.method, cardKind: p.cardKind, amountCents: p.amountCents, receivedCents: p.receivedCents, changeCents: p.changeCents, label: p.label })),
          },
          statusHistory: {
            create: [
              { status: 'PAID', userId, note: `Balcão${cashier ? ` · ${cashier}` : ''}` },
              ...(dto.kitchen ? [] : [{ status: 'COMPLETED' as const, userId, note: 'Entregue no balcão' }]),
            ],
          },
        },
        include: { counterPayments: { select: { id: true, method: true, amountCents: true } } },
      });
      if (fiado) {
        for (const pay of created.counterPayments.filter((p) => p.method === 'FIADO')) {
          await tx.fiadoCharge.create({
            data: { tenantId, customerId: customer.id, orderId: created.id, counterPaymentId: pay.id, amountCents: pay.amountCents, dueDate: new Date(`${fiado.dueDate}T00:00:00Z`) },
          });
        }
      }
      await attachPdvPix(tx, tenantId, created.id, dto.pixChargeIds ?? [], settled.filter((p) => p.key === 'PIX').reduce((s, p) => s + p.amountCents, 0));
      await attachPointCharges(tx, tenantId, created.id, dto.pointChargeIds ?? [], settled);
      await this.orders.publishReceived(tx, created.id, tenantId, totalCents, main);
      await this.events.publish(tenantId, 'pdv.venda_paga', { orderId: created.id }, tx);
      if (!dto.kitchen) await this.events.publish(tenantId, 'pedido.status', { orderId: created.id, from: 'PAID', to: 'COMPLETED', totalCents }, tx);
      await this.audit.log({ tenantId, userId, action: 'pdv.sale', entity: 'order', entityId: created.id, after: { number, totalCents, discountCents, payments: settled.map((p) => [p.key, p.amountCents, p.changeCents]) } }, tx);
      return created;
    }).catch(nullIfRepeated);
    // A mesma venda chegou duas vezes ao mesmo tempo: devolve a que gravou primeiro (sem emitir outra nota).
    if (!order) return this.saleResult(tenantId, (await this.orders.firstByRequestKey(tenantId, requestKey)).id);

    let fiscalError: string | null = null;
    if (dto.receipt === 'NFCE') {
      try {
        const doc = await this.fiscal.emit(tenantId, userId, order.id, document);
        if (doc.status !== 'AUTHORIZED') fiscalError = doc.message ?? 'A nota ainda não foi autorizada.';
      } catch (e) {
        fiscalError = (e as Error).message;
        this.log.warn(`NFC-e do pedido ${order.number}: ${fiscalError}`);
      }
    }
    const change = settled.reduce((s, p) => s + p.changeCents, 0);
    return { orderId: order.id, number: order.number, totalCents, changeCents: change, fiscalError, receipt: await this.fiscal.receipt(tenantId, order.id) };
  }

  /** Resposta de uma venda já gravada (venda repetida pela tela). */
  private async saleResult(tenantId: string, orderId: string) {
    const o = await this.prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { id: true, number: true, totalCents: true, counterPayments: { select: { changeCents: true } } } });
    return {
      orderId: o.id,
      number: o.number,
      totalCents: o.totalCents,
      changeCents: o.counterPayments.reduce((s, p) => s + p.changeCents, 0),
      fiscalError: null as string | null,
      receipt: await this.fiscal.receipt(tenantId, o.id),
    };
  }

  /** Vendas do caixa aberto (ou das últimas 16 horas). */
  async sales(tenantId: string, sessionId?: string): Promise<PdvSaleRow[]> {
    const session = sessionId
      ? await this.prisma.cashSession.findFirst({ where: { id: sessionId, tenantId } })
      : await this.prisma.cashSession.findUnique({ where: { openKey: tenantId } });
    const since = new Date(Date.now() - 16 * 3600_000);
    const orders = await this.prisma.order.findMany({
      where: { tenantId, type: 'COUNTER', ...(session ? { counterPayments: { some: { sessionId: session.id } } } : { createdAt: { gte: since } }) },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { counterPayments: true, fiscalDocuments: { orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    const machine = await this.prisma.pointCharge.groupBy({ by: ['orderId', 'provider'], where: { tenantId, status: 'PAID', orderId: { in: orders.map((o) => o.id) } }, _sum: { amountCents: true } });
    const centsBy = (orderId: string, stone: boolean) => machine.filter((m) => m.orderId === orderId && (m.provider === 'stone') === stone).reduce((s, m) => s + (m._sum.amountCents ?? 0), 0);
    return orders.map((o) => ({
      id: o.id,
      number: o.number,
      createdAt: o.createdAt.toISOString(),
      status: o.status,
      totalCents: o.totalCents,
      customerName: o.customerName,
      payments: o.counterPayments.map((p) => `${pdvPayLabel(p.method, p.cardKind)}${p.label ? ` (${p.label})` : ''}`).join(' + '),
      receipt: o.fiscalDocuments[0] && o.fiscalDocuments[0].status !== 'REJECTED' ? 'NFCE' : 'NAO_FISCAL',
      fiscalStatus: o.fiscalDocuments[0]?.status ?? null,
      machineCents: centsBy(o.id, false),
      stoneCents: centsBy(o.id, true),
    }));
  }

  /**
   * Cancela a venda de balcão (o dinheiro volta ao cliente na hora): cancela a NFC-e se tiver
   * (até 30 min), tira a venda do caixa e do financeiro.
   */
  async cancelSale(tenantId: string, userId: string, orderId: string, reason: string, refundCard = false) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, tenantId, type: 'COUNTER' } });
    if (!order) throw new NotFoundException('Venda não encontrada.');
    if (order.status === 'CANCELLED') throw new ConflictException('Esta venda já foi cancelada.');
    // Fiado com parte já paga: o dinheiro recebido está no caixa; cancelar aqui deixaria a conta sem dono.
    if (await this.prisma.fiadoCharge.count({ where: { orderId, paidCents: { gt: 0 } } })) {
      throw new ConflictException('Este fiado já tem pagamento recebido. Não dá para cancelar a venda.');
    }
    // Confere a gaveta antes de mexer na nota: a NFC-e cancelada não volta.
    await this.prisma.$transaction((tx) => this.oldCashRefund(tx, tenantId, order));
    // A nota primeiro: se a SEFAZ não deixar (passou de 30 min), a venda continua de pé.
    await this.fiscal.cancel(tenantId, userId, orderId, reason);
    // Depois o cartão: se o Mercado Pago não devolver, a venda continua e o gerente tenta de novo.
    if (refundCard) await this.point.refundOrder(tenantId, userId, orderId);
    const name = await this.userName(userId);
    await this.prisma.$transaction(async (tx) => {
      const refund = await this.oldCashRefund(tx, tenantId, order);
      const { count } = await tx.order.updateMany({ where: { id: orderId, status: order.status }, data: { status: 'CANCELLED' } });
      if (!count) throw new ConflictException('A venda acabou de mudar em outra tela. Confira e tente de novo.');
      await tx.orderStatusHistory.create({ data: { orderId, status: 'CANCELLED', userId, note: reason.trim() } });
      // A dívida do fiado some junto (se um pagamento entrou agora, desfaz tudo).
      await tx.fiadoCharge.updateMany({ where: { orderId, paidCents: 0, status: 'OPEN' }, data: { status: 'CANCELLED' } });
      if (await tx.fiadoCharge.count({ where: { orderId, paidCents: { gt: 0 } } })) throw new ConflictException('Este fiado acabou de receber um pagamento. Não dá para cancelar a venda.');
      await this.events.publish(tenantId, 'pedido.cancelado', { orderId, from: order.status, to: 'CANCELLED', totalCents: order.totalCents }, tx);
      if (refund) {
        await tx.cashMovement.create({
          data: { tenantId, sessionId: refund.sessionId, kind: 'SANGRIA', amountCents: refund.cents, reason: `Devolução da venda #${order.number} (de um caixa já fechado)`, userId, userName: name },
        });
      }
      await refundOrderPoints(tx, orderId);
      await this.audit.log({ tenantId, userId, action: 'pdv.cancel', entity: 'order', entityId: orderId, before: { status: order.status }, after: { reason } }, tx);
    });
    return { ok: true };
  }

  /**
   * Venda em dinheiro de um caixa que já fechou: o resumo antigo está congelado, então a devolução sai da gaveta
   * de hoje como sangria. Venda do caixa aberto não precisa (sai sozinha do resumo dele). null = nada a tirar.
   */
  private async oldCashRefund(tx: Prisma.TransactionClient, tenantId: string, order: { id: string; number: number }) {
    const session = await this.lockOpenIfAny(tx, tenantId);
    if (!session) return null;
    const { _sum } = await tx.counterPayment.aggregate({ where: { orderId: order.id, method: CASH, sessionId: { not: session.id } }, _sum: { amountCents: true } });
    const cents = _sum.amountCents ?? 0;
    if (cents <= 0) return null;
    const drawer = await this.expectedCash(tx, session);
    if (cents > drawer) {
      throw new ConflictException(`A venda #${order.number} foi paga em dinheiro num caixa já fechado, e a gaveta de hoje deveria ter só ${brl(drawer)}. Coloque dinheiro no caixa (suprimento) antes de devolver ${brl(cents)}.`);
    }
    return { sessionId: session.id, cents };
  }
}
