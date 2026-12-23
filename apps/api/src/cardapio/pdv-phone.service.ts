import { BadRequestException, ConflictException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { OrderStatus, PaymentMethod, Prisma } from '@prisma/client';
import { addDaysToDay, checkFiadoLimit, FIADO_DEFAULT_DAYS, FiadoError, fiadoOpenCents, localDay, paymentSituation, pdvPayLabel, PdvPaymentError, phoneOrderMissing, settlePayments, storeTimezone, usesZones, zoneCity } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { EventsService } from '../core/events.service';
import { FiscalService } from '../fiscal/fiscal.service';
import { PaymentAccountsService } from '../payments/payment-accounts.service';
import { normalizeDocument } from './document';
import { normalizePhone } from './order-pricing';
import { OrdersService, type PhoneStaff } from './orders.service';
import { PdvService } from './pdv.service';
import { SalesLockService } from './sales-lock.service';
import { PhoneOrderDto, PhoneQuoteDto, PhoneReceiveDto } from './cardapio.dto';

const brl = (c: number) => `R$ ${(c / 100).toFixed(2).replace('.', ',')}`;

/**
 * Pedido por telefone no PDV: o atendente monta os itens e escolhe Retirada no balcão ou Entrega.
 *
 * Usa o mesmo caminho do pedido do cardápio (preço do servidor, taxa de entrega, cupom, Pix/cartão online
 * pelo Asaas, pagar no local com troco, cozinha, entregas e app do motoboy). A diferença: a origem fica
 * "Telefone" e o dinheiro pago no local só baixa quando o caixa registra o recebimento (forma efetiva,
 * valor e quem recebeu), na retirada ou na prestação de contas do motoboy.
 */
@Injectable()
export class PdvPhoneService {
  private readonly log = new Logger(PdvPhoneService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly pdv: PdvService,
    private readonly events: EventsService,
    private readonly audit: AuditService,
    private readonly fiscal: FiscalService,
    private readonly payments: PaymentAccountsService,
    private readonly salesLock: SalesLockService,
  ) {}

  private async slug(tenantId: string) {
    const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { slug: true } });
    if (!store) throw new BadRequestException('Configure a loja em Cardápio e pedidos antes de usar o PDV.');
    return store.slug;
  }

  private async staff(userId: string): Promise<PhoneStaff> {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    return { userId, name: u?.name.trim().split(/\s+/).slice(0, 2).join(' ') || null };
  }

  /** Formas de pagamento e regras da loja para a tela do atendente. */
  async options(tenantId: string) {
    const store = await this.prisma.store.findUnique({
      where: { tenantId },
      select: { acceptsDelivery: true, acceptsPickup: true, paymentMethods: true, deliveryFeeMode: true, city: true, minOrderCents: true },
    });
    if (!store) throw new BadRequestException('Configure a loja em Cardápio e pedidos antes de usar o PDV.');
    const [zones, gateway] = await Promise.all([
      this.prisma.deliveryZone.findMany({ where: { tenantId, active: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, city: true, feeCents: true } }),
      this.payments.gatewayFor(tenantId),
    ]);
    const online = (m: PaymentMethod) => m === 'PIX' || m === 'CREDIT_CARD';
    return {
      acceptsDelivery: store.acceptsDelivery,
      acceptsPickup: store.acceptsPickup,
      deliveryFeeMode: store.deliveryFeeMode,
      city: store.city,
      minOrderCents: store.minOrderCents,
      // Só por distância: sem lista de bairros. Cada bairro com a cidade dele (vazia = a da loja).
      zones: usesZones(store.deliveryFeeMode) ? zones.map((z) => ({ ...z, city: zoneCity(z, store.city) })) : [],
      // Pagar agora (Pix ou link do cartão) só com a conta Asaas ligada. Pagar no local sempre: o caixa recebe
      // dinheiro e maquininha, mesmo que o cardápio online da loja não ofereça essas formas.
      methods: (['PIX', 'CREDIT_CARD', 'CASH_ON_DELIVERY', 'CARD_ON_DELIVERY', 'FIADO'] as PaymentMethod[]).filter((m) => (online(m) ? !!gateway : true)),
      requiresDocument: !!gateway?.requiresDocument,
    };
  }

  /** Prévia da conta (itens, desconto, taxa e total) antes de confirmar. Trocar a modalidade recalcula. */
  async quote(tenantId: string, userId: string, dto: PhoneQuoteDto) {
    const slug = await this.slug(tenantId);
    // Fiado não muda a conta: a prévia sai como pagar no local.
    const paymentMethod = dto.paymentMethod === 'FIADO' ? 'CASH_ON_DELIVERY' : dto.paymentMethod;
    return this.orders.quotePublicOrder(slug, { ...dto, paymentMethod, zoneId: dto.address?.zoneId, items: dto.items }, undefined, await this.staff(userId));
  }

  /** Cliente que já pediu: nome, CPF e o último endereço de entrega (o atendente confirma antes de usar). */
  async customer(tenantId: string, phoneRaw: string) {
    const phone = normalizePhone(phoneRaw);
    if (!phone) return null;
    const [customer, last] = await Promise.all([
      this.prisma.customer.findUnique({ where: { tenantId_phone: { tenantId, phone } }, select: { name: true, document: true } }),
      this.prisma.order.findFirst({
        where: { tenantId, customerPhone: phone, type: 'DELIVERY', addressStreet: { not: null } },
        orderBy: { createdAt: 'desc' },
        select: {
          addressStreet: true, addressNumber: true, addressComplement: true, addressReference: true, addressPostalCode: true,
          addressCity: true, deliveryZoneId: true, deliveryZoneName: true, createdAt: true,
        },
      }),
    ]);
    if (!customer) return null;
    return {
      name: customer.name,
      document: customer.document,
      lastAddress: last
        ? {
            street: last.addressStreet,
            number: last.addressNumber,
            complement: last.addressComplement,
            reference: last.addressReference,
            postalCode: last.addressPostalCode,
            city: last.addressCity,
            zoneId: last.deliveryZoneId,
            neighborhood: last.deliveryZoneName,
            usedAt: last.createdAt,
          }
        : null,
    };
  }

  /**
   * Registra o pedido. Pagar agora: gera a cobrança (Pix ou link seguro do cartão) e o pedido espera o
   * pagamento como no cardápio. Pagar no local: entra direto na produção com a cobrança pendente.
   * A mesma chave da tela (duplo clique, internet piscando) devolve o mesmo pedido e a mesma cobrança.
   */
  async create(tenantId: string, userId: string, dto: PhoneOrderDto) {
    if (!dto.items.length) throw new BadRequestException('Adicione pelo menos um item.');
    const missing = phoneOrderMissing(dto.type, { name: dto.customer.name, phone: dto.customer.phone, address: dto.address });
    if (missing.length) throw new BadRequestException(`Falta preencher: ${missing.join(', ')}.`);
    if (dto.customer.document?.replace(/\D/g, '') && !normalizeDocument(dto.customer.document)) {
      throw new BadRequestException('CPF/CNPJ inválido. Confira os números.');
    }
    const slug = await this.slug(tenantId);
    const staff = await this.staff(userId);
    // Fiado: confere vencimento e limite antes de lançar (o pedido nem entra se passar do limite).
    if (dto.paymentMethod === 'FIADO') {
      await this.fiadoDueDate(tenantId, dto.fiadoDueDate);
      const phone = normalizePhone(dto.customer.phone);
      const customer = phone ? await this.prisma.customer.findUnique({ where: { tenantId_phone: { tenantId, phone } }, select: { id: true, creditLimitCents: true } }) : null;
      if (customer?.creditLimitCents != null) {
        const quote = await this.quote(tenantId, userId, { type: dto.type, items: dto.items, address: dto.address, paymentMethod: 'CASH_ON_DELIVERY', phone: dto.customer.phone, couponCode: dto.couponCode });
        await this.checkLimit(this.prisma, tenantId, customer, (quote as { totalCents: number }).totalCents);
      }
    }
    const tracking = await this.orders.createPublicOrder(
      slug,
      {
        type: dto.type,
        requestKey: dto.requestKey,
        customer: { name: dto.customer.name, phone: dto.customer.phone, document: dto.customer.document },
        address: dto.type === 'DELIVERY' ? dto.address : undefined,
        items: dto.items,
        paymentMethod: dto.paymentMethod,
        changeForCents: dto.paymentMethod === 'CASH_ON_DELIVERY' ? dto.changeForCents : undefined,
        couponCode: dto.couponCode,
        notes: dto.notes,
      },
      staff,
    );
    const order = await this.prisma.order.findUniqueOrThrow({ where: { trackingCode: tracking.trackingCode }, select: { id: true } });
    await this.audit.log({ tenantId, userId, action: 'pdv.phone_order', entity: 'order', entityId: order.id, after: { number: tracking.number, type: dto.type, paymentMethod: dto.paymentMethod, totalCents: tracking.totalCents } });
    // Fiado: a dívida já vai para a conta do cliente (PDV > Fiado). Repetição da mesma tela não lança de novo.
    // Se falhar aqui, o pedido fica "a receber", a tela avisa e o caixa lança o fiado pelo "Receber".
    let fiadoError: string | null = null;
    if (dto.paymentMethod === 'FIADO') {
      await this.receive(tenantId, userId, order.id, { payments: [{ key: 'FIADO', amountCents: tracking.totalCents }], fiadoDueDate: dto.fiadoDueDate }).catch((e) => {
        if (e instanceof ConflictException && /já foi recebido|acabou de ser recebido/.test(e.message)) return;
        this.log.warn(`Fiado do pedido ${tracking.number} não lançado: ${(e as Error).message}`);
        fiadoError = e instanceof HttpException ? e.message : 'Não foi possível lançar agora.';
      });
    }
    return { orderId: order.id, ...tracking, fiadoError };
  }

  /** Pedidos por telefone das últimas 16 horas, com a situação da produção e do pagamento (independentes). */
  async list(tenantId: string) {
    const since = new Date(Date.now() - 16 * 3600_000);
    const orders = await this.prisma.order.findMany({
      where: { tenantId, viaPhone: true, createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        payments: { orderBy: { createdAt: 'desc' }, take: 1 },
        counterPayments: true,
        batch: { select: { courier: { select: { name: true } } } },
      },
    });
    return orders.map((o) => {
      const p = o.payments[0] ?? null;
      const situation = paymentSituation({ totalCents: o.totalCents, paymentMethod: o.paymentMethod, paymentStatus: p?.status ?? null, changeForCents: o.changeForCents, orderStatus: o.status });
      return {
        id: o.id,
        number: o.number,
        trackingCode: o.trackingCode,
        type: o.type,
        status: o.status,
        createdAt: o.createdAt,
        customerName: o.customerName,
        customerPhone: o.customerPhone,
        /** Código que o cliente diz ao motoboy (o atendente informa se ele não souber). */
        deliveryCode: o.deliveryCode,
        totalCents: o.totalCents,
        deliveryFeeCents: o.deliveryFeeCents,
        paymentMethod: o.paymentMethod,
        changeForCents: o.changeForCents,
        payment: situation,
        /** Pago no local e ainda não recebido no caixa. */
        canReceive: o.status !== 'CANCELLED' && p?.provider === 'offline' && p.status === 'PENDING',
        /** Pix/link ainda não pago: dá para trocar por pagar no local. */
        canSwitchToOnSite: o.status === 'AWAITING_PAYMENT' && p?.status === 'PENDING',
        received: o.counterPayments.map((c) => `${pdvPayLabel(c.method, c.cardKind)} ${brl(c.amountCents)}${c.label ? ` (${c.label})` : ''}`).join(' + ') || null,
        courierName: o.batch?.courier.name ?? null,
        attendant: o.waiterName,
      };
    });
  }

  /**
   * Recebimento no local: na retirada (balcão) ou na prestação de contas do motoboy. Entra no caixa aberto
   * com a forma efetiva (pode dividir e ter troco), baixa o "a receber" e guarda quem recebeu.
   * Condicional: dois caixas recebendo ao mesmo tempo, só um vence (nada duplica no caixa).
   */
  async receive(tenantId: string, userId: string, orderId: string, dto: PhoneReceiveDto) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, tenantId, viaPhone: true }, include: { batch: { select: { courier: { select: { name: true } } } } } });
    if (!order) throw new NotFoundException('Pedido por telefone não encontrado.');
    if (order.status === 'CANCELLED') throw new ConflictException(`O pedido #${order.number} foi cancelado.`);
    const payment = await this.prisma.payment.findFirst({ where: { orderId, provider: 'offline' }, orderBy: { createdAt: 'desc' } });
    if (!payment) throw new ConflictException(`O pedido #${order.number} foi cobrado online: o pagamento é confirmado pelo provedor.`);
    if (payment.status === 'PAID') throw new ConflictException(`O pedido #${order.number} já foi recebido.`);
    if (dto.receipt === 'NFCE' && !(await this.fiscal.canEmit(tenantId))) {
      throw new BadRequestException('A NFC-e não está configurada. Complete os Dados fiscais ou use o cupom não fiscal.');
    }
    let document: string | null = order.customerDocument;
    if (dto.document?.replace(/\D/g, '')) {
      document = normalizeDocument(dto.document);
      if (!document) throw new BadRequestException('CPF/CNPJ inválido. Confira os números.');
    }
    // Fiado: a parte fiada fica na conta do cliente do pedido, com vencimento (padrão 30 dias).
    const wantsFiado = dto.payments.some((p) => p.key === 'FIADO');
    const fiadoDue = wantsFiado ? await this.fiadoDueDate(tenantId, dto.fiadoDueDate) : null;
    let settled;
    try {
      settled = settlePayments(order.totalCents, dto.payments);
    } catch (e) {
      if (e instanceof PdvPaymentError) throw new BadRequestException(e.message);
      throw e;
    }
    const byMethod = new Map<string, number>();
    // A forma da venda paga é a do que entrou de fato; o fiado fica à parte (só tudo fiado = FIADO).
    for (const p of settled) if (p.method !== 'FIADO') byMethod.set(p.method, (byMethod.get(p.method) ?? 0) + p.amountCents);
    const main = ([...byMethod.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'FIADO') as PaymentMethod;
    const who = (await this.staff(userId)).name;
    const courier = order.type === 'DELIVERY' ? order.batch?.courier.name ?? null : null;

    await this.prisma.$transaction(async (tx) => {
      // Tudo fiado não mexe no dinheiro do caixa: lança a dívida mesmo com o caixa fechado.
      const onlyFiado = settled.every((p) => p.method === 'FIADO');
      const session = onlyFiado ? await this.pdv.lockForSaleIfAny(tx, tenantId) : await this.pdv.lockForSale(tx, tenantId);
      await this.registerReceipt(tx, { tenantId, userId, who, sessionId: session?.id ?? null, order, paymentId: payment.id, courier, settled, main, fiadoDue });
      if (document !== order.customerDocument) await tx.order.update({ where: { id: orderId }, data: { customerDocument: document } });
    });

    let fiscalError: string | null = null;
    if (dto.receipt === 'NFCE') {
      try {
        const doc = await this.fiscal.emit(tenantId, userId, orderId, document);
        if (doc.status !== 'AUTHORIZED') fiscalError = doc.message ?? 'A nota ainda não foi autorizada.';
      } catch (e) {
        fiscalError = (e as Error).message;
        this.log.warn(`NFC-e do pedido ${order.number} (telefone): ${fiscalError}`);
      }
    }
    return {
      orderId,
      number: order.number,
      totalCents: order.totalCents,
      changeCents: settled.reduce((s, p) => s + p.changeCents, 0),
      fiscalError,
      receipt: await this.fiscal.receipt(tenantId, orderId),
    };
  }

  /**
   * Grava o recebimento de um pedido por telefone no caixa, dentro da transação de quem chama (que já travou o
   * caixa): baixa o pagamento, lança cada forma, o histórico e o evento do financeiro. Usado pelo "Receber" e
   * pelo acerto do motoboy.
   */
  async registerReceipt(
    tx: Prisma.TransactionClient,
    r: {
      tenantId: string;
      userId: string;
      who: string | null;
      /** Vazio só quando é tudo fiado com o caixa fechado. */
      sessionId: string | null;
      order: { id: string; number: number; status: OrderStatus; customerId: string };
      paymentId: string;
      courier: string | null;
      settled: ReturnType<typeof settlePayments>;
      main: PaymentMethod;
      /** Só quando alguma parte é fiado. */
      fiadoDue?: string | null;
    },
  ) {
    const { tenantId, userId, who, order, courier, settled, main } = r;
    const orderId = order.id;
    const label = courier ? `Motoboy ${courier.split(' ')[0]}` : null;
    const { count } = await tx.payment.updateMany({ where: { id: r.paymentId, status: 'PENDING' }, data: { status: 'PAID', paidAt: new Date() } });
    if (!count) throw new ConflictException('Este pedido acabou de ser recebido em outra tela.');
    for (const p of settled) {
      const pay = await tx.counterPayment.create({
        data: { tenantId, orderId, sessionId: r.sessionId, method: p.method, cardKind: p.cardKind, amountCents: p.amountCents, receivedCents: p.receivedCents, changeCents: p.changeCents, label: p.label ?? label },
      });
      if (p.method === 'FIADO') {
        const customer = await tx.customer.findUniqueOrThrow({ where: { id: order.customerId }, select: { id: true, creditLimitCents: true } });
        await this.checkLimit(tx, tenantId, customer, p.amountCents);
        await tx.fiadoCharge.create({ data: { tenantId, customerId: customer.id, orderId, counterPaymentId: pay.id, amountCents: p.amountCents, dueDate: new Date(`${r.fiadoDue}T00:00:00Z`) } });
      }
    }
    const what = settled.map((p) => `${pdvPayLabel(p.method, p.cardKind)} ${brl(p.amountCents)}${p.changeCents ? ` (troco ${brl(p.changeCents)})` : ''}`).join(' + ');
    await tx.orderStatusHistory.create({
      data: { orderId, status: order.status, userId, note: `${main === 'FIADO' ? 'Lançado na conta do cliente' : 'Recebido no caixa'}${courier ? ` (prestação de contas de ${courier})` : ''}: ${what}${who ? ` · ${who}` : ''}` },
    });
    await this.events.publish(tenantId, 'pedido.recebido_no_local', { orderId, method: main }, tx);
    await this.audit.log({ tenantId, userId, action: 'pdv.phone_receive', entity: 'order', entityId: orderId, after: { number: order.number, courier, payments: settled.map((p) => [p.key, p.amountCents, p.changeCents]) } }, tx);
  }

  /** Vencimento do fiado (AAAA-MM-DD, no fuso da loja): o informado ou daqui a 30 dias; nunca antes de hoje. */
  private async fiadoDueDate(tenantId: string, raw?: string) {
    const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { timezone: true, city: true } });
    const today = localDay(new Date(), storeTimezone(store));
    const due = raw || addDaysToDay(today, FIADO_DEFAULT_DAYS);
    if (due < today) throw new BadRequestException('O vencimento do fiado não pode ser antes de hoje.');
    return due;
  }

  /** Limite do fiado do cliente (vazio = sem limite). */
  private async checkLimit(db: Pick<PrismaService, 'fiadoCharge'>, tenantId: string, customer: { id: string; creditLimitCents: number | null }, newCents: number) {
    if (customer.creditLimitCents == null) return;
    const open = await db.fiadoCharge.findMany({ where: { tenantId, customerId: customer.id, status: 'OPEN' }, select: { amountCents: true, paidCents: true } });
    try {
      checkFiadoLimit(open.reduce((s, c) => s + fiadoOpenCents({ ...c, id: '', dueDate: '' }), 0), newCents, customer.creditLimitCents);
    } catch (e) {
      if (e instanceof FiadoError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  /**
   * O cliente não pagou o Pix/link e vai pagar no local: cancela a cobrança no provedor primeiro (fluxo
   * existente) e só então o pedido vira "pagar no local" e entra na produção. Se o pagamento já caiu, não troca.
   */
  async switchToOnSite(tenantId: string, userId: string, orderId: string, method: 'CASH_ON_DELIVERY' | 'CARD_ON_DELIVERY', changeForCents?: number) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, tenantId, viaPhone: true }, include: { payments: { orderBy: { createdAt: 'desc' }, take: 1 } } });
    if (!order) throw new NotFoundException('Pedido por telefone não encontrado.');
    const payment = order.payments[0];
    if (order.status !== 'AWAITING_PAYMENT' || !payment || payment.status !== 'PENDING') {
      throw new ConflictException(`O pedido #${order.number} não está esperando pagamento online.`);
    }
    if (method === 'CASH_ON_DELIVERY' && changeForCents != null && changeForCents < order.totalCents) {
      throw new BadRequestException(`O troco precisa ser para um valor maior que o total (${brl(order.totalCents)}).`);
    }
    // Só agora o pedido iria para a cozinha: vale a trava do caixa. Antes de cancelar a cobrança do cliente.
    await this.salesLock.assertCashOpen(tenantId, 'STAFF');
    if (payment.externalId && payment.provider !== 'offline') {
      const gateway = await this.payments.gatewayFor(tenantId);
      if (gateway && gateway.name === payment.provider) await gateway.cancelCharge(payment.externalId);
    }
    const who = (await this.staff(userId)).name;
    await this.prisma.$transaction(async (tx) => {
      // Condicional: se o webhook confirmou o pagamento no meio do caminho, nada muda.
      const { count } = await tx.payment.updateMany({ where: { id: payment.id, status: 'PENDING' }, data: { status: 'FAILED' } });
      if (!count) throw new ConflictException('O pagamento online acabou de ser confirmado. Nada a trocar.');
      const moved = await tx.order.updateMany({
        where: { id: orderId, status: 'AWAITING_PAYMENT' },
        data: { status: 'PAID', paymentMethod: method, changeForCents: method === 'CASH_ON_DELIVERY' ? changeForCents ?? null : null, platformFeeCents: 0 },
      });
      if (!moved.count) throw new ConflictException('O pedido mudou em outra tela. Atualize.');
      await tx.payment.create({ data: { tenantId, orderId, provider: 'offline', method, amountCents: order.totalCents } });
      await tx.orderStatusHistory.create({
        data: { orderId, status: 'PAID', userId, note: `Cobrança online cancelada: paga no local (${method === 'CASH_ON_DELIVERY' ? 'dinheiro' : 'cartão/Pix na maquininha'})${who ? ` · ${who}` : ''}` },
      });
      await this.orders.publishReceived(tx, orderId, tenantId, order.totalCents, method);
      await this.audit.log({ tenantId, userId, action: 'pdv.phone_switch_on_site', entity: 'order', entityId: orderId, before: { paymentMethod: order.paymentMethod }, after: { paymentMethod: method } }, tx);
    });
    return { ok: true };
  }
}
