import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DomainEvent, EntryStatus, EntryType, Prisma, SalesChannel } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { allocateServiceFee, CHANNEL_LABELS, CHANNEL_REVENUE_ACCOUNT, paymentFeeBps, PAYMENT_METHOD_LABELS, paymentProviderLabel, pdvPayLabel, TAB_PAYMENT_METHODS, type PaymentMethod, WRITE_OFF_LABELS, writeOffReasonLabel, type WriteOffKind } from '@delivery360/shared';
import { DEFAULT_ACCOUNTS, fromDbDate, GROUPS, localDate, toDbDate } from './chart';
import { StockService } from '../estoque/stock.service';
import { writeOffReclass, type WriteOffCostLine } from '../estoque/write-off-rules';
import { backgroundJobsEnabled } from '../config/background-jobs';

type Tx = Prisma.TransactionClient;
type Payload = Record<string, unknown>;

const ONLINE = ['PIX', 'CREDIT_CARD'];
/** Nomes do salão ("Cartão (maquininha)", não "na entrega"). */
const PAYMENT_METHOD_LABELS_SALAO: Partial<Record<PaymentMethod, string>> = Object.fromEntries(TAB_PAYMENT_METHODS.map((m) => [m.method, m.label]));

/**
 * Liga os módulos à Gestão: lê a fila de eventos (domain_events) e gera os lançamentos
 * do financeiro. Idempotente: cada lançamento automático tem uma chave única.
 *
 * - pedido.recebido   → a receber na conta do canal (1.2 loja, 1.3 iFood, 1.6 99Food, 1.7 Keeta) com a forma de pagamento
 *                       (PIX/cartão online já entra baixado; pago no app vence no dia do repasse do app),
 *                       taxa da forma de pagamento 2.3, comissão do app 2.2, imposto sobre a venda 2.1
 *                       e comissão da Restora360 2.6 (split do Asaas, já descontada)
 * - pedido.status → COMPLETED → baixa do a receber (dinheiro/maquininha recebidos na entrega); pedido por telefone não
 * - pedido.recebido_no_local → pedido por telefone recebido no caixa (retirada ou prestação de contas do motoboy): baixa o a receber
 * - pedido.cancelado  → cancela o a receber e o imposto; se já estava pago, a pagar 2.5 (devolver ao cliente)
 *                       rodada de mesa com a conta já paga: a pagar 2.5 (consumo) e 11.4 (os 10% dela, que saem do repasse à equipe)
 * - pedido.reativado  → pedido cancelado por engano voltou: o a receber, o imposto e as deduções voltam a valer
 * - entrega.concluida → a pagar 6.1 ao motoboy (valor por entrega)
 * - acerto.motoboy → baixa as entregas (6.1) acertadas com o motoboy
 * - pdv.venda_paga   → cada pagamento do balcão: 1.8 Balcão (já recebido) + taxa 2.3; do totem: 1.9 Totem
 * - fiado.pagamento → recebimento do fiado: pedaço pago (competência da venda, caixa no dia) e o aberto diminui
 * - salao.conta_fechada → cada pagamento da mesa: 1.1 Salão + 11.3 taxa de serviço (fora da DRE) + taxa 2.3; a pagar 11.4 à equipe;
 *   sobra do Pix do QR de rodada cancelada = devolução 2.5 a pagar
 * - gorjeta.recebida  → entrada 11.1 + a pagar 11.2 ao motoboy (fora da DRE)
 * - gorjeta.repassada → baixa do 11.2
 * - estoque.baixa     → perda/uso e consumo: memo que tira o custo de 3.1/3.2/3.3 e põe em 3.4 ou 8.6
 * - estoque.compra    → conta a pagar 3.1/3.2/3.3 da compra; estoque.compra_cancelada cancela
 * - pedido.recebido/pedido.cancelado também baixam/devolvem o estoque pela ficha técnica
 */
@Injectable()
export class GestaoSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(GestaoSyncService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly stock: StockService,
  ) {}

  onModuleInit() {
    if (!backgroundJobsEnabled()) return;
    this.timer = setInterval(() => void this.processPending().catch((e) => this.log.error(e)), 30_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Cria o plano de contas padrão do restaurante (só as contas que faltam). */
  async ensureChart(tenantId: string, db: Tx | PrismaService = this.prisma) {
    const existing = await db.account.findMany({ where: { tenantId }, select: { code: true } });
    const have = new Set(existing.map((a) => a.code));
    const missing = DEFAULT_ACCOUNTS.filter(([code]) => !have.has(code));
    if (missing.length) {
      await db.account.createMany({
        data: missing.map(([code, name]) => {
          const group = Number(code.split('.')[0]);
          return { tenantId, code, name, group, kind: GROUPS.find((g) => g.group === group)!.kind, system: true };
        }),
        skipDuplicates: true,
      });
    }
  }

  /** Processa os eventos pendentes (de um restaurante ou de todos), em ordem. */
  async processPending(tenantId?: string) {
    if (this.running && !tenantId) return 0;
    this.running = !tenantId || this.running;
    let done = 0;
    // Restaurantes com um evento que deu erro nesta rodada: os eventos seguintes deles esperam
    // (a ordem importa), mas os outros restaurantes continuam. Antes, um único evento com erro
    // parava o financeiro de todos. O evento com erro é tentado de novo na próxima rodada.
    const failed = new Set<string>();
    try {
      for (;;) {
        const events = await this.prisma.domainEvent.findMany({
          where: {
            processedAt: null,
            ...(tenantId ? { tenantId } : failed.size ? { tenantId: { notIn: [...failed] } } : {}),
          },
          orderBy: { createdAt: 'asc' },
          take: 100,
        });
        if (events.length === 0) break;
        for (const ev of events) {
          if (failed.has(ev.tenantId)) continue;
          try {
            await this.prisma.$transaction(async (tx) => {
              // Marca primeiro: se outra chamada já pegou este evento, não processa de novo.
              const { count } = await tx.domainEvent.updateMany({ where: { id: ev.id, processedAt: null }, data: { processedAt: new Date() } });
              if (count === 0) return;
              await this.handle(tx, ev);
            });
            done++;
          } catch (e) {
            failed.add(ev.tenantId);
            const message = (e as Error).message ?? String(e);
            this.log.error(`Evento ${ev.type} (${ev.id}) do restaurante ${ev.tenantId} não entrou no financeiro: ${message}`);
            // Guarda o erro para o admin ver (Restaurantes > aviso de financeiro travado). Falha aqui não pode
            // derrubar a rodada: o evento continua pendente e é tentado de novo.
            await this.prisma.domainEvent
              .update({ where: { id: ev.id }, data: { attempts: { increment: 1 }, lastError: message.slice(0, 500), failedAt: new Date() } })
              .catch(() => undefined);
          }
        }
        if (events.length < 100 || (tenantId && failed.size)) break;
      }
    } finally {
      if (!tenantId) this.running = false;
    }
    return done;
  }

  /**
   * Lojas com o financeiro travado: o evento pendente mais antigo deu erro. Os lançamentos automáticos
   * dessa loja (vendas, compras, taxas) esperam até ele passar. Para o aviso no admin.
   */
  async stuck() {
    const failing = await this.prisma.domainEvent.findMany({
      where: { processedAt: null, failedAt: { not: null } },
      orderBy: { createdAt: 'asc' },
      select: { id: true, tenantId: true, type: true, createdAt: true, attempts: true, lastError: true, failedAt: true },
    });
    const first = new Map<string, (typeof failing)[number]>();
    for (const ev of failing) if (!first.has(ev.tenantId)) first.set(ev.tenantId, ev);
    if (!first.size) return [];
    const ids = [...first.keys()];
    const [tenants, waiting] = await Promise.all([
      this.prisma.tenant.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, store: { select: { slug: true } } } }),
      this.prisma.domainEvent.groupBy({ by: ['tenantId'], where: { tenantId: { in: ids }, processedAt: null }, _count: { _all: true } }),
    ]);
    const name = new Map(tenants.map((t) => [t.id, t]));
    const count = new Map(waiting.map((w) => [w.tenantId, w._count._all]));
    return ids.map((tenantId) => {
      const ev = first.get(tenantId)!;
      return {
        tenantId,
        tenantName: name.get(tenantId)?.name ?? '?',
        slug: name.get(tenantId)?.store?.slug ?? null,
        pendingEvents: count.get(tenantId) ?? 1,
        event: { id: ev.id, type: ev.type, createdAt: ev.createdAt, attempts: ev.attempts, lastError: ev.lastError, failedAt: ev.failedAt },
      };
    });
  }

  private async handle(tx: Tx, ev: DomainEvent) {
    const p = ev.payload as Payload;
    const day = localDate(ev.createdAt);
    const t = ev.tenantId;
    // Estoque: a venda tira pela ficha técnica; o cancelamento devolve.
    if (ev.type === 'pedido.recebido') await this.stock.consumeOrder(tx, t, String(p.orderId));
    if (ev.type === 'pedido.cancelado') await this.stock.returnOrder(tx, t, String(p.orderId));
    if (ev.type === 'pedido.reativado') await this.stock.reconsumeOrder(tx, t, String(p.orderId));
    switch (ev.type) {
      case 'estoque.compra': {
        // A compra do estoque vira UMA conta a pagar (3.1/3.2/3.3): é o dinheiro que sai, sem lançar de novo.
        const c = await tx.stockPurchase.findUnique({ where: { id: String(p.purchaseId) } });
        if (!c) return;
        const items = (c.items as unknown as { name: string }[]) ?? [];
        const names = items.map((i) => i.name);
        await this.upsert(tx, t, `estoque:compra:${c.id}`, {
          type: 'PAYABLE',
          code: c.accountCode,
          description: `Compra de estoque: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` e mais ${names.length - 3}` : ''}`,
          counterparty: c.supplier,
          amountCents: c.totalCents,
          day: fromDbDate(c.date),
          dueDay: fromDbDate(c.dueDate),
          status: c.paid ? 'PAID' : 'OPEN',
          source: 'estoque',
        });
        return;
      }
      case 'estoque.baixa': {
        // Perda ou uso e consumo: o custo muda de linha na DRE (memo), o caixa não mexe.
        const w = await tx.stockWriteOff.findUnique({ where: { id: String(p.writeOffId) } });
        if (!w) return;
        const kind = w.kind as WriteOffKind;
        const items = (w.items as unknown as (WriteOffCostLine & { name: string })[]) ?? [];
        const { target, sources } = writeOffReclass(kind, items);
        if (target.amountCents <= 0) return;
        const names = items.map((i) => i.name);
        const label = `${WRITE_OFF_LABELS[kind]} (${writeOffReasonLabel(kind, w.reason)}): ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` e mais ${names.length - 3}` : ''}`;
        const wDay = localDate(w.createdAt);
        const base = { day: wDay, status: 'PAID' as EntryStatus, source: 'estoque', memo: true };
        await this.upsert(tx, t, `estoque:baixa:${w.id}`, { ...base, type: 'PAYABLE', code: target.code, description: label, amountCents: target.amountCents });
        for (const src of sources) {
          await this.upsert(tx, t, `estoque:baixa:${w.id}:${src.code}`, {
            ...base, type: 'RECEIVABLE', code: src.code, amountCents: src.amountCents,
            description: `${label} · custo transferido para ${target.code}`,
          });
        }
        return;
      }
      case 'estoque.compra_cancelada': {
        await tx.financialEntry.updateMany({
          where: { tenantId: t, externalKey: `estoque:compra:${String(p.purchaseId)}`, status: { not: 'CANCELLED' } },
          data: { status: 'CANCELLED', notes: 'Compra de estoque cancelada' },
        });
        return;
      }
      case 'pedido.recebido': {
        const order = await this.order(tx, String(p.orderId));
        if (!order) return;
        if (order.channel !== 'LOJA') return this.marketplaceSale(tx, t, day, order);
        // Salão: a venda só entra quando a conta da mesa fecha, já paga (aqui só imposto e descontos).
        // Balcão (PDV): igual ao salão, o dinheiro entra pelos pagamentos (pdv.venda_paga), já recebido.
        const dineIn = order.type === 'DINE_IN' || order.type === 'COUNTER';
        const online = ONLINE.includes(order.paymentMethod) || dineIn;
        const revenueCode = order.totemId ? '1.9' : order.type === 'COUNTER' ? '1.8' : dineIn ? '1.1' : '1.2';
        const method = order.paymentMethod as PaymentMethod;
        const restaurantCoupon = order.discountCents - order.couponPlatformCents;
        // Venda pelo que o cliente pagou de fato: é o que entra no caixa e no extrato do gateway.
        // Salão: o dinheiro entra pelos pagamentos da conta da mesa (salao.conta_fechada), um por forma de pagamento.
        if (!dineIn) await this.upsert(tx, t, `order:${order.id}:sale`, {
          type: 'RECEIVABLE',
          code: revenueCode,
          description: dineIn
            ? `${order.tableName ?? 'Salão'} · pedido #${order.number}`
            : `Pedido #${order.number}${order.type === 'PICKUP' ? ' (retirada)' : ''}`,
          counterparty: order.customerName,
          amountCents: order.totalCents,
          day,
          status: online ? 'PAID' : 'OPEN',
          source: 'cardapio',
          paymentMethod: method,
          channel: 'LOJA',
        });
        // Preço de/por e cupom do restaurante: só no DRE (receita pelo preço cheio − desconto = o que foi pago).
        // Não é dinheiro, então não aparece em contas a pagar/receber nem no caixa.
        // Fidelidade (prêmio por pontos, clube, indicação): também custo do restaurante.
        const discountCents = order.promoDiscountCents + Math.max(0, restaurantCoupon) + order.loyaltyDiscountCents;
        if (discountCents > 0) {
          const memo = { day, status: (online ? 'PAID' : 'OPEN') as EntryStatus, source: 'cardapio', paymentMethod: method, channel: 'LOJA' as const, memo: true };
          await this.upsert(tx, t, `order:${order.id}:gross`, {
            ...memo,
            type: 'RECEIVABLE',
            code: revenueCode,
            description: `Preço cheio (antes dos descontos) · pedido #${order.number}`,
            counterparty: order.customerName,
            amountCents: discountCents,
          });
          if (order.promoDiscountCents > 0) {
            await this.upsert(tx, t, `order:${order.id}:promo`, {
              ...memo,
              type: 'PAYABLE',
              code: '2.4',
              description: `Preço promocional · pedido #${order.number}`,
              counterparty: order.customerName,
              amountCents: order.promoDiscountCents,
            });
          }
          if (restaurantCoupon > 0) {
            await this.upsert(tx, t, `order:${order.id}:coupon`, {
              ...memo,
              type: 'PAYABLE',
              code: '2.4',
              description: order.type === 'COUNTER' && !order.couponCode ? `Desconto no balcão · pedido #${order.number}` : `Cupom ${order.couponCode ?? ''} · pedido #${order.number}`.replace(/ +/g, ' '),
              counterparty: order.customerName,
              amountCents: restaurantCoupon,
            });
          }
          if (order.loyaltyDiscountCents > 0) {
            const what = [
              order.rewardDiscountCents > 0 ? `prêmio ${order.rewardName ?? ''}`.trim() : null,
              order.clubDiscountCents > 0 ? `clube ${order.clubLevelName ?? ''}`.trim() : null,
              order.referralDiscountCents > 0 ? 'indicação' : null,
              order.cashbackUsedCents > 0 ? 'cashback' : null,
            ].filter(Boolean);
            await this.upsert(tx, t, `order:${order.id}:loyalty`, {
              ...memo,
              type: 'PAYABLE',
              code: '2.4',
              description: `Fidelidade (${what.join(', ')}) · pedido #${order.number}`,
              counterparty: order.customerName,
              amountCents: order.loyaltyDiscountCents,
            });
          }
        }
        const from360 = order.platformDiscountCents + order.couponPlatformCents;
        if (from360 > 0) {
          await this.upsert(tx, t, `order:${order.id}:coupon360`, {
            type: 'RECEIVABLE',
            code: '1.2',
            description: `Desconto bancado pela Restora360 · pedido #${order.number}`,
            counterparty: 'Restora360',
            amountCents: from360,
            day,
            // A Restora360 repassa depois: fica em aberto até o repasse.
            status: 'OPEN',
            source: 'cardapio',
            channel: 'LOJA',
          });
        }
        const rates = await this.rates(tx, t);
        // Taxa: a que o gateway informou; se não veio, a configurada para a forma de pagamento.
        const gatewayFee = order.payments.reduce((s, x) => s + x.feeCents, 0);
        const fee = gatewayFee || Math.round((order.totalCents * paymentFeeBps(rates, method)) / 10_000);
        if (fee > 0 && !dineIn) {
          await this.upsert(tx, t, `order:${order.id}:fee`, {
            type: 'PAYABLE',
            code: '2.3',
            description: `Taxa ${PAYMENT_METHOD_LABELS[method]} · pedido #${order.number}`,
            amountCents: fee,
            day,
            // Descontada no repasse: já sai "paga" junto com o recebimento.
            status: online ? 'PAID' : 'OPEN',
            source: 'cardapio',
            paymentMethod: method,
            channel: 'LOJA',
          });
        }
        // Comissão da Restora360 (split do Asaas): sai da conta do restaurante junto com o recebimento.
        // A venda continua pelo valor que o cliente pagou (contas a receber e caixa batem com o pedido).
        if (order.platformFeeCents > 0 && !dineIn) {
          await this.upsert(tx, t, `order:${order.id}:platform`, {
            type: 'PAYABLE',
            code: '2.6',
            description: `Taxa da plataforma Restora360 · pedido #${order.number}`,
            counterparty: 'Restora360',
            amountCents: order.platformFeeCents,
            day,
            status: 'PAID',
            source: 'cardapio',
            paymentMethod: method,
            channel: 'LOJA',
          });
        }
        const tax = Math.round((order.totalCents * rates.salesTaxBps) / 10_000);
        if (tax > 0) {
          await this.upsert(tx, t, `order:${order.id}:tax`, {
            type: 'PAYABLE',
            code: '2.1',
            description: `Imposto sobre a venda · pedido #${order.number}`,
            amountCents: tax,
            day,
            dueDay: nextMonthDay(day, rates.taxDueDay),
            status: 'OPEN',
            source: 'cardapio',
            channel: 'LOJA',
          });
        }
        return;
      }
      case 'pedido.status': {
        if (p.to !== 'COMPLETED') return;
        // Pedido por telefone: entregar não é receber. O dinheiro baixa quando o caixa registra o recebimento
        // (pedido.recebido_no_local), com a forma efetiva e quem recebeu.
        const phone = await tx.order.findUnique({ where: { id: String(p.orderId) }, select: { viaPhone: true } });
        if (phone?.viaPhone) return;
        // Dinheiro ou maquininha: recebido quando o pedido é entregue/retirado.
        // Pago no app não: esse entra no dia do repasse do app.
        await tx.financialEntry.updateMany({
          where: {
            tenantId: t,
            externalKey: { in: ['sale', 'fee', 'gross', 'promo', 'coupon', 'loyalty'].map((k) => `order:${String(p.orderId)}:${k}`) },
            status: 'OPEN',
            paymentMethod: { not: 'APP_ONLINE' },
          },
          data: { status: 'PAID', paidAt: toDbDate(day) },
        });
        return;
      }
      case 'pedido.recebido_no_local': {
        // Pedido por telefone pago na retirada ou na entrega: o caixa registrou o que entrou de fato.
        // A venda (1.2) e o que vai junto para a DRE baixam com a forma efetiva; não cria outra receita.
        const keys = ['sale', 'fee', 'gross', 'promo', 'coupon', 'loyalty'].map((k) => `order:${String(p.orderId)}:${k}`);
        await tx.financialEntry.updateMany({
          where: { tenantId: t, externalKey: { in: keys }, status: 'OPEN' },
          data: { status: 'PAID', paidAt: toDbDate(day) },
        });
        if (p.method) {
          await tx.financialEntry.updateMany({
            where: { tenantId: t, externalKey: `order:${String(p.orderId)}:sale` },
            data: { paymentMethod: String(p.method) as PaymentMethod },
          });
        }
        // Parte fiada (entrega ou retirada): sai da venda paga e fica em aberto no nome do cliente, como o fiado do
        // balcão (pdvpay:<pagamento>:sale). O fiado.pagamento baixa esse aberto quando o cliente pagar.
        const fiadoPays = await tx.counterPayment.findMany({
          where: { orderId: String(p.orderId), method: 'FIADO' },
          include: { order: { select: { number: true, type: true, customerName: true } } },
        });
        if (!fiadoPays.length) return;
        const sale = await tx.financialEntry.findUnique({
          where: { tenantId_externalKey: { tenantId: t, externalKey: `order:${String(p.orderId)}:sale` } },
          include: { account: { select: { code: true } } },
        });
        if (!sale) return;
        let moved = 0;
        for (const pay of fiadoPays) {
          const key = `pdvpay:${pay.id}:sale`;
          if (await tx.financialEntry.findUnique({ where: { tenantId_externalKey: { tenantId: t, externalKey: key } } })) continue;
          const charge = await tx.fiadoCharge.findUnique({ where: { counterPaymentId: pay.id }, include: { customer: { select: { name: true } } } });
          await this.upsert(tx, t, key, {
            type: 'RECEIVABLE',
            code: sale.account.code,
            description: `Fiado · ${pay.order.type === 'DELIVERY' ? 'Entrega' : 'Retirada'} · pedido #${pay.order.number}`,
            counterparty: charge?.customer.name ?? pay.order.customerName,
            amountCents: pay.amountCents,
            day: fromDbDate(sale.competenceDate),
            dueDay: charge ? fromDbDate(charge.dueDate) : day,
            status: 'OPEN',
            source: 'cardapio',
            paymentMethod: 'FIADO',
            channel: 'LOJA',
          });
          moved += pay.amountCents;
        }
        if (!moved) return;
        const left = sale.amountCents - moved;
        await tx.financialEntry.update({
          where: { id: sale.id },
          data: left > 0 ? { amountCents: left } : { status: 'CANCELLED', notes: 'Virou fiado: o valor está no fiado do cliente' },
        });
        return;
      }
      case 'pedido.reativado': {
        // Só pedido não pago online volta (regra em cardapio/order-reactivate.ts): o que o cancelamento
        // tirou do a receber (venda, taxa, imposto e deduções) volta a valer como estava, em aberto.
        await tx.financialEntry.updateMany({
          where: {
            tenantId: t,
            externalKey: { in: ['sale', 'tax', 'fee', 'commission', 'subsidy', 'gross', 'promo', 'coupon', 'loyalty', 'coupon360'].map((k) => `order:${String(p.orderId)}:${k}`) },
            status: 'CANCELLED',
            notes: 'Pedido cancelado',
          },
          data: { status: 'OPEN', notes: 'Pedido reativado' },
        });
        // Parte fiada: o aberto no nome do cliente volta junto com a dívida.
        const fiadoBack = await tx.counterPayment.findMany({ where: { orderId: String(p.orderId), method: 'FIADO' }, select: { id: true } });
        if (fiadoBack.length) {
          await tx.financialEntry.updateMany({
            where: { tenantId: t, externalKey: { in: fiadoBack.map((x) => `pdvpay:${x.id}:sale`) }, status: 'CANCELLED', notes: 'Pedido cancelado' },
            data: { status: 'OPEN', notes: 'Pedido reativado' },
          });
        }
        // Já recebido no caixa antes do cancelamento: a devolução ao cliente (2.5) ainda em aberto deixa de existir.
        await tx.financialEntry.updateMany({
          where: { tenantId: t, externalKey: `order:${String(p.orderId)}:refund`, status: 'OPEN' },
          data: { status: 'CANCELLED', notes: 'Pedido reativado: não há o que devolver' },
        });
        return;
      }
      case 'pedido.cancelado': {
        // Venda de balcão cancelada: o dinheiro foi devolvido na hora, então os lançamentos somem (caixa bate).
        // Pedido por telefone recebido no caixa não entra aqui: segue a regra do pedido (devolução 2.5).
        const pdvPays = await tx.counterPayment.findMany({ where: { orderId: String(p.orderId), order: { type: 'COUNTER' } }, select: { id: true } });
        if (pdvPays.length) {
          await tx.financialEntry.updateMany({
            where: {
              tenantId: t,
              status: { not: 'CANCELLED' },
              externalKey: {
                in: [
                  ...pdvPays.flatMap((x) => [`pdvpay:${x.id}:sale`, `pdvpay:${x.id}:fee`]),
                  ...['tax', 'gross', 'promo', 'coupon', 'loyalty'].map((k) => `order:${String(p.orderId)}:${k}`),
                ],
              },
            },
            data: { status: 'CANCELLED', notes: 'Venda do balcão cancelada' },
          });
          return;
        }
        // Rodada de mesa cancelada depois de a conta ser paga (mesa liberada com a cozinha terminando).
        if (p.tabPaid) return this.paidTabCancel(tx, t, day, String(p.orderId), Number(p.tabServiceCents ?? 0));
        // Pedido fiado (entrega/retirada): o aberto no nome do cliente sai junto (a dívida foi cancelada).
        const fiadoPays = await tx.counterPayment.findMany({ where: { orderId: String(p.orderId), method: 'FIADO' }, select: { id: true } });
        if (fiadoPays.length) {
          await tx.financialEntry.updateMany({
            where: { tenantId: t, externalKey: { in: fiadoPays.map((x) => `pdvpay:${x.id}:sale`) }, status: 'OPEN' },
            data: { status: 'CANCELLED', notes: 'Pedido cancelado' },
          });
        }
        const key = `order:${String(p.orderId)}:sale`;
        const sale = await tx.financialEntry.findUnique({ where: { tenantId_externalKey: { tenantId: t, externalKey: key } } });
        // Pedido todo fiado: a venda já tinha saído para o fiado (cancelada lá), mas o imposto e as deduções
        // continuavam valendo. Com o pedido cancelado, não há venda: saem também.
        const allFiado = !!sale && sale.status === 'CANCELLED' && fiadoPays.length > 0;
        if (!sale || (sale.status === 'CANCELLED' && !allFiado)) return;
        // Venda desfeita: o imposto não é devido; a taxa só some se ainda não foi descontada.
        await tx.financialEntry.updateMany({
          where: {
            tenantId: t,
            externalKey: { in: ['tax', 'fee', 'commission', 'subsidy', 'gross', 'promo', 'coupon', 'loyalty', 'coupon360'].map((k) => `order:${String(p.orderId)}:${k}`) },
            status: 'OPEN',
          },
          data: { status: 'CANCELLED', notes: 'Pedido cancelado' },
        });
        if (allFiado) return;
        // Estorno no Asaas devolve também o split: a comissão da Restora360 sai junto.
        await tx.financialEntry.updateMany({
          where: { tenantId: t, externalKey: `order:${String(p.orderId)}:platform`, status: { not: 'CANCELLED' } },
          data: { status: 'CANCELLED', notes: 'Pedido cancelado: comissão estornada' },
        });
        if (sale.status === 'OPEN') {
          await tx.financialEntry.update({ where: { id: sale.id }, data: { status: 'CANCELLED', notes: 'Pedido cancelado' } });
          return;
        }
        // Já recebido (PIX/cartão): fica a devolução ao cliente como conta a pagar, do que ele pagou de fato.
        // Se o cliente já recebeu de volta por chargeback no Asaas, não lança outra devolução.
        const chargeback = await tx.financialEntry.findUnique({ where: { tenantId_externalKey: { tenantId: t, externalKey: `order:${String(p.orderId)}:chargeback` } } });
        if (chargeback && chargeback.status !== 'CANCELLED') return;
        const paidByCustomer = sale.amountCents;
        // Desconto de 100%: o cliente não pagou nada, não há o que devolver.
        if (paidByCustomer <= 0) return;
        await this.upsert(tx, t, `order:${String(p.orderId)}:refund`, {
          type: 'PAYABLE',
          code: '2.5',
          description: `Devolução ao cliente · ${sale.description}`,
          counterparty: sale.counterparty,
          amountCents: paidByCustomer,
          day,
          status: 'OPEN',
          source: 'cardapio',
          channel: sale.channel ?? undefined,
        });
        return;
      }
      case 'pedido.estornado': {
        // Estorno ou chargeback no Asaas: o dinheiro já saiu da conta. Se o pedido foi cancelado antes, a devolução
        // já estava como conta a pagar (fica paga); se não, entra agora como devolução paga (2.5), e a venda deixa
        // de contar como receita líquida. A comissão da Restora360 volta junto (o Asaas desfaz o split).
        const orderId = String(p.orderId);
        const sale = await tx.financialEntry.findUnique({ where: { tenantId_externalKey: { tenantId: t, externalKey: `order:${orderId}:sale` } } });
        if (!sale || sale.status === 'CANCELLED') return;
        const chargeback = p.kind === 'CHARGEBACK';
        const payment = await tx.payment.findFirst({ where: { orderId }, select: { provider: true } });
        const gateway = paymentProviderLabel(payment?.provider) ?? 'pagamento online';
        const pending = await tx.financialEntry.findUnique({ where: { tenantId_externalKey: { tenantId: t, externalKey: `order:${orderId}:refund` } } });
        if (pending && pending.status === 'OPEN') {
          await tx.financialEntry.update({ where: { id: pending.id }, data: { status: 'PAID', paidAt: toDbDate(day), notes: chargeback ? `Chargeback no ${gateway}` : `Devolvido pelo ${gateway}` } });
        } else if (!pending) {
          await this.upsert(tx, t, `order:${orderId}:${chargeback ? 'chargeback' : 'refund'}`, {
            type: 'PAYABLE',
            code: '2.5',
            description: `${chargeback ? 'Chargeback (contestação no cartão)' : `Estorno ao cliente pelo ${gateway}`} · ${sale.description}`,
            counterparty: sale.counterparty,
            amountCents: Number(p.amountCents) || sale.amountCents,
            day,
            status: 'PAID',
            source: 'cardapio',
            channel: sale.channel ?? undefined,
          });
        }
        await tx.financialEntry.updateMany({
          where: { tenantId: t, externalKey: `order:${orderId}:platform`, status: { not: 'CANCELLED' } },
          data: { status: 'CANCELLED', notes: chargeback ? 'Chargeback: comissão estornada' : 'Estorno: comissão estornada' },
        });
        return;
      }
      case 'pedido.estorno_revertido': {
        // Chargeback ganho pela loja: o dinheiro volta, a devolução some.
        await tx.financialEntry.updateMany({
          where: { tenantId: t, externalKey: `order:${String(p.orderId)}:chargeback`, status: { not: 'CANCELLED' } },
          data: { status: 'CANCELLED', notes: 'Chargeback revertido: o dinheiro voltou' },
        });
        return;
      }
      case 'comissao.fatura_gerada': {
        // Fatura da Restora360: comissão das vendas fora do Asaas (dedução 2.6) e mensalidade do plano (8.2 Sistemas e softwares).
        const inv = await tx.commissionInvoice.findUnique({ where: { id: String(p.invoiceId) } });
        if (!inv) return;
        const month = `${inv.month.slice(5)}/${inv.month.slice(0, 4)}`;
        const common = { type: 'PAYABLE' as const, counterparty: 'Restora360', day: `${inv.month}-01`, dueDay: inv.dueDate.toISOString().slice(0, 10), status: 'OPEN' as const, source: 'plataforma' };
        const commission = inv.amountCents - inv.planFeeCents;
        const parts = [
          { key: `cominv:${inv.id}:platform`, code: '2.6', amountCents: commission, description: `Comissão Restora360 · ${inv.salesCount} vendas do site com comissão não separada na hora, em ${month}` },
          {
            key: `cominv:${inv.id}:plan`, code: '8.2', amountCents: inv.planFeeCents,
            description: inv.kind === 'FREE_LIMIT'
              ? `Restora360 · pedidos sem limite por ${inv.coverMonths === 12 ? '12 meses (à vista)' : '1 mês'}`
              : `Mensalidade Restora360 · ${inv.planName ? `plano ${inv.planName} ` : ''}em ${month}`,
          },
        ];
        for (const part of parts) {
          if (part.amountCents <= 0) continue;
          await tx.financialEntry.deleteMany({ where: { tenantId: t, externalKey: part.key, status: 'CANCELLED' } });
          await this.upsert(tx, t, part.key, { ...common, code: part.code, description: part.description, amountCents: part.amountCents });
        }
        return;
      }
      case 'comissao.fatura_paga': {
        await tx.financialEntry.updateMany({
          where: { tenantId: t, externalKey: { in: [`cominv:${String(p.invoiceId)}:platform`, `cominv:${String(p.invoiceId)}:plan`] }, status: 'OPEN' },
          data: { status: 'PAID', paidAt: toDbDate(String(p.day ?? day)) },
        });
        return;
      }
      case 'comissao.fatura_cancelada': {
        await tx.financialEntry.updateMany({
          where: { tenantId: t, externalKey: { in: [`cominv:${String(p.invoiceId)}:platform`, `cominv:${String(p.invoiceId)}:plan`] }, status: { not: 'CANCELLED' } },
          data: { status: 'CANCELLED', notes: 'Fatura da Restora360 cancelada' },
        });
        return;
      }
      case 'entrega.concluida': {
        const fee = Number(p.courierFeeCents ?? 0);
        if (!fee) return;
        const [order, courier] = await Promise.all([
          this.order(tx, String(p.orderId)),
          tx.courier.findUnique({ where: { id: String(p.courierId) }, select: { name: true } }),
        ]);
        await this.upsert(tx, t, `delivery:${String(p.orderId)}:${String(p.courierId)}`, {
          type: 'PAYABLE',
          code: '6.1',
          description: `Entrega do pedido #${order?.number ?? '?'}`,
          counterparty: courier?.name ?? null,
          amountCents: fee,
          day,
          status: 'OPEN',
          source: 'entregas',
        });
        return;
      }
      case 'pdv.venda_paga': {
        // Cada pagamento do balcão entra no caixa com a sua forma, pelo valor que ficou (sem o troco).
        const order = await tx.order.findUnique({ where: { id: String(p.orderId) }, include: { counterPayments: { orderBy: { createdAt: 'asc' } } } });
        if (!order || order.status === 'CANCELLED' || !order.counterPayments.length) return;
        const rates = await this.rates(tx, t);
        const many = order.counterPayments.length > 1;
        for (const [i, pay] of order.counterPayments.entries()) {
          const method = pay.method as PaymentMethod;
          const label = `${pdvPayLabel(method, pay.cardKind)}${many ? ` ${i + 1}/${order.counterPayments.length}` : ''}${pay.label ? ` (${pay.label})` : ''}`;
          const base = { day, status: 'PAID' as EntryStatus, source: 'cardapio', paymentMethod: method, channel: 'LOJA' as const };
          if (method === 'FIADO') {
            // Fiado: a venda fica em aberto no nome do cliente até ele pagar (fiado.pagamento). Não entra no caixa.
            const charge = await tx.fiadoCharge.findUnique({ where: { counterPaymentId: pay.id }, include: { customer: { select: { name: true } } } });
            await this.upsert(tx, t, `pdvpay:${pay.id}:sale`, {
              ...base,
              status: 'OPEN',
              dueDay: charge ? fromDbDate(charge.dueDate) : day,
              type: 'RECEIVABLE',
              code: order.totemId ? '1.9' : '1.8',
              description: `Fiado · Balcão · pedido #${order.number}${many ? ` · ${label}` : ''}`,
              counterparty: charge?.customer.name ?? order.customerName,
              amountCents: pay.amountCents,
            });
            continue;
          }
          await this.upsert(tx, t, `pdvpay:${pay.id}:sale`, {
            ...base,
            type: 'RECEIVABLE',
            // Totem tem linha própria (1.9) para medir quanto vende; o resto do balcão fica em 1.8.
            code: order.totemId ? '1.9' : '1.8',
            description: `${order.totemId ? 'Totem' : 'Balcão'} · pedido #${order.number} · ${label}`,
            counterparty: pay.label ?? (order.customerName === 'Balcão' ? null : order.customerName),
            amountCents: pay.amountCents,
          });
          const fee = Math.round((pay.amountCents * paymentFeeBps(rates, method)) / 10_000);
          if (fee > 0) {
            await this.upsert(tx, t, `pdvpay:${pay.id}:fee`, { ...base, type: 'PAYABLE', code: '2.3', description: `Taxa ${label} · ${order.totemId ? 'totem' : 'balcão'} #${order.number}`, amountCents: fee });
          }
        }
        return;
      }
      case 'fiado.pagamento': {
        // Cliente pagou o fiado (parte ou tudo): cada pedaço entra no caixa no dia do pagamento, com a competência
        // da venda; o que ficou em aberto diminui. Quitado = o aberto sai (a venda fica nos pedaços pagos).
        const pay = await tx.fiadoPayment.findUnique({ where: { id: String(p.paymentId) }, include: { customer: { select: { name: true } } } });
        if (!pay) return;
        const rates = await this.rates(tx, t);
        const method = pay.method as PaymentMethod;
        const label = pdvPayLabel(method, pay.cardKind);
        for (const a of pay.allocations as { chargeId: string; amountCents: number }[]) {
          const charge = await tx.fiadoCharge.findUnique({ where: { id: a.chargeId }, include: { order: { select: { number: true, totemId: true } } } });
          if (!charge) continue;
          const saleKey = `pdvpay:${charge.counterPaymentId}:sale`;
          const sale = await tx.financialEntry.findUnique({ where: { tenantId_externalKey: { tenantId: t, externalKey: saleKey } }, include: { account: { select: { code: true } } } });
          const saleDay = sale ? fromDbDate(sale.competenceDate) : day;
          const piecePrefix = `fiado:${charge.id}:pay:`;
          await this.upsert(tx, t, `${piecePrefix}${pay.id}`, {
            type: 'RECEIVABLE',
            code: sale?.account.code ?? (charge.order.totemId ? '1.9' : '1.8'),
            description: `Fiado recebido · pedido #${charge.order.number} · ${label}`,
            counterparty: pay.customer.name,
            amountCents: a.amountCents,
            day: saleDay,
            paidDay: day,
            status: 'PAID',
            source: 'cardapio',
            paymentMethod: method,
            channel: 'LOJA',
          });
          const fee = Math.round((a.amountCents * paymentFeeBps(rates, method)) / 10_000);
          if (fee > 0) {
            await this.upsert(tx, t, `${piecePrefix}${pay.id}:fee`, { type: 'PAYABLE', code: '2.3', description: `Taxa ${label} · fiado #${charge.order.number}`, amountCents: fee, day, status: 'PAID', source: 'cardapio', paymentMethod: method, channel: 'LOJA' });
          }
          if (!sale || sale.status === 'CANCELLED') continue;
          const pieces = await tx.financialEntry.findMany({ where: { tenantId: t, externalKey: { startsWith: piecePrefix, not: { endsWith: ':fee' } }, status: { not: 'CANCELLED' } }, select: { amountCents: true } });
          const left = charge.amountCents - pieces.reduce((s2, x) => s2 + x.amountCents, 0);
          await tx.financialEntry.update({
            where: { id: sale.id },
            data: left > 0 ? { amountCents: left } : { status: 'CANCELLED', notes: 'Fiado quitado: o valor entrou nos recebimentos' },
          });
        }
        return;
      }
      case 'salao.conta_fechada': {
        // Cada pagamento da mesa entra no caixa com a sua forma (cartão 1, cartão 2, Pix, dinheiro):
        // a parte do consumo em 1.1 Salão e a parte da taxa de serviço em 11.3 (da equipe, fora da DRE).
        const tab = await tx.tableTab.findUnique({ where: { id: String(p.tabId) }, include: { payments: { orderBy: { createdAt: 'asc' } } } });
        if (!tab || tab.status !== 'CLOSED' || !tab.payments.length) return;
        const rates = await this.rates(tx, t);
        const shares = allocateServiceFee(tab.payments.map((x) => x.amountCents), tab.serviceFeeCents);
        const many = tab.payments.length > 1;
        for (const [i, pay] of tab.payments.entries()) {
          const method = pay.method as PaymentMethod;
          const label = `${tab.tableName} · ${PAYMENT_METHOD_LABELS_SALAO[method] ?? PAYMENT_METHOD_LABELS[method]}${many ? ` ${i + 1}/${tab.payments.length}` : ''}${pay.label ? ` (${pay.label})` : ''}`;
          const service = shares[i];
          const sale = pay.amountCents - service;
          const base = { day, status: 'PAID' as EntryStatus, source: 'cardapio', paymentMethod: method, channel: 'LOJA' as const };
          if (sale > 0) {
            await this.upsert(tx, t, `tabpay:${pay.id}:sale`, { ...base, type: 'RECEIVABLE', code: '1.1', description: label, counterparty: pay.label, amountCents: sale });
          }
          if (service > 0) {
            await this.upsert(tx, t, `tabpay:${pay.id}:service`, { ...base, type: 'RECEIVABLE', code: '11.3', description: `Taxa de serviço · ${label}`, counterparty: pay.label, amountCents: service });
          }
          // A maquininha/Pix cobra sobre o valor inteiro passado.
          const fee = Math.round((pay.amountCents * paymentFeeBps(rates, method)) / 10_000);
          if (fee > 0) {
            await this.upsert(tx, t, `tabpay:${pay.id}:fee`, { ...base, type: 'PAYABLE', code: '2.3', description: `Taxa ${PAYMENT_METHOD_LABELS_SALAO[method] ?? method} · ${tab.tableName}`, amountCents: fee });
          }
        }
        // Pagaram a mais: sobra do Pix do QR de uma rodada cancelada (crédito na mesa). Fica a devolução ao cliente.
        const excess = tab.payments.reduce((sum, x) => sum + x.amountCents, 0) - tab.totalCents;
        if (excess > 0) {
          await this.upsert(tx, t, `tab:${tab.id}:refund`, {
            type: 'PAYABLE',
            code: '2.5',
            description: `Devolução ao cliente · ${tab.tableName} (Pix do QR de rodada cancelada)`,
            amountCents: excess,
            day,
            status: 'OPEN',
            source: 'cardapio',
            channel: 'LOJA',
          });
        }
        if (tab.serviceFeeCents > 0) {
          await this.upsert(tx, t, `tab:${tab.id}:service-out`, {
            type: 'PAYABLE',
            code: '11.4',
            description: `Repassar taxa de serviço · ${tab.tableName}`,
            counterparty: 'Equipe do salão',
            amountCents: tab.serviceFeeCents,
            day,
            status: 'OPEN',
            source: 'cardapio',
          });
        }
        return;
      }
      case 'gorjeta.recebida': {
        const [order, courier] = await Promise.all([
          this.order(tx, String(p.orderId)),
          tx.courier.findUnique({ where: { id: String(p.courierId) }, select: { name: true } }),
        ]);
        const amountCents = Number(p.amountCents);
        const base = { amountCents, day, source: 'entregas' };
        await this.upsert(tx, t, `tip:${String(p.tipId)}:in`, {
          ...base,
          type: 'RECEIVABLE',
          code: '11.1',
          description: `Gorjeta do pedido #${order?.number ?? '?'}`,
          counterparty: order?.customerName ?? null,
          status: 'PAID',
        });
        await this.upsert(tx, t, `tip:${String(p.tipId)}:out`, {
          ...base,
          type: 'PAYABLE',
          code: '11.2',
          description: `Repassar gorjeta do pedido #${order?.number ?? '?'}`,
          counterparty: courier?.name ?? null,
          status: 'OPEN',
        });
        return;
      }
      case 'acerto.motoboy': {
        // Acerto do motoboy: baixa as entregas (6.1) que ele ganhou. Só o que ainda está em aberto: o que já foi
        // pago à mão em Contas a pagar não muda. A venda em dinheiro e as gorjetas têm os eventos delas.
        const ids = (p.orderIds as string[] | undefined) ?? [];
        await tx.financialEntry.updateMany({
          where: { tenantId: t, externalKey: { in: ids.map((id) => `delivery:${id}:${String(p.courierId)}`) }, status: 'OPEN' },
          data: { status: 'PAID', paidAt: toDbDate(day), settleMethod: String(p.method ?? 'DINHEIRO'), paidByName: p.userName ? String(p.userName) : null },
        });
        return;
      }
      case 'gorjeta.repassada': {
        const ids = (p.tipIds as string[] | undefined) ?? [];
        await tx.financialEntry.updateMany({
          where: { tenantId: t, externalKey: { in: ids.map((id) => `tip:${id}:out`) }, status: 'OPEN' },
          data: { status: 'PAID', paidAt: toDbDate(day) },
        });
        return;
      }
      default:
        return;
    }
  }

  /** Impostos e taxas do restaurante (zerados até o dono configurar). */
  async rates(db: Tx | PrismaService, tenantId: string) {
    const s = await db.financeSettings.findUnique({ where: { tenantId } });
    return s ?? { salesTaxBps: 0, pixFeeBps: 0, creditFeeBps: 0, cardOnDeliveryFeeBps: 0, targetMarginBps: 2000, cmvTargetBps: 3000, cmvAlertBps: 4000, taxDueDay: 20, fgtsBps: 800, employerInssBps: 0, payDay: 5, opMonthlyCents: null, opWorkDays: null, opUnitsPerDay: null, opSourceMonth: null };
  }

  private order(tx: Tx, id: string) {
    return tx.order.findUnique({
      where: { id },
      select: {
        id: true,
        number: true,
        type: true,
        totemId: true,
        viaPhone: true,
        customerName: true,
        tabId: true, tableName: true,
        totalCents: true,
        platformFeeCents: true,
        channelLink: { select: { externalAmounts: true } },
        promoDiscountCents: true,
        discountCents: true,
        couponCode: true,
        platformDiscountCents: true,
        couponPlatformCents: true,
        loyaltyDiscountCents: true,
        rewardName: true,
        rewardDiscountCents: true,
        clubLevelName: true,
        clubDiscountCents: true,
        referralDiscountCents: true,
        cashbackUsedCents: true,
        paymentMethod: true,
        channel: true,
        externalCode: true,
        payments: { where: { status: 'PAID' }, select: { feeCents: true } },
      },
    });
  }

  /**
   * Rodada cancelada depois de a mesa pagar: a venda da mesa já entrou no caixa, então o consumo vira devolução
   * ao cliente (2.5, em aberto) e o imposto dela sai. A taxa de serviço da rodada também volta ao cliente (11.4)
   * e deixa de ser repassada à equipe, se o repasse ainda não foi pago.
   */
  private async paidTabCancel(tx: Tx, t: string, day: string, orderId: string, serviceCents: number) {
    const order = await this.order(tx, orderId);
    if (!order?.tabId) return;
    await tx.financialEntry.updateMany({
      where: { tenantId: t, externalKey: `order:${orderId}:tax`, status: 'OPEN' },
      data: { status: 'CANCELLED', notes: 'Pedido cancelado' },
    });
    const base = { type: 'PAYABLE' as const, counterparty: order.tableName, day, status: 'OPEN' as EntryStatus, source: 'cardapio' };
    const what = `${order.tableName ?? 'Salão'} · pedido #${order.number}`;
    await this.upsert(tx, t, `order:${orderId}:refund`, { ...base, code: '2.5', description: `Devolução ao cliente · ${what}`, amountCents: order.totalCents, channel: 'LOJA' });
    if (serviceCents <= 0) return;
    await this.upsert(tx, t, `order:${orderId}:service-refund`, { ...base, code: '11.4', description: `Devolução da taxa de serviço ao cliente · ${what}`, amountCents: serviceCents });
    const payout = await tx.financialEntry.findUnique({ where: { tenantId_externalKey: { tenantId: t, externalKey: `tab:${order.tabId}:service-out` } } });
    if (payout?.status !== 'OPEN') return;
    const left = payout.amountCents - serviceCents;
    await tx.financialEntry.update({
      where: { id: payout.id },
      data: left > 0 ? { amountCents: left, notes: 'Menos a taxa devolvida ao cliente' } : { status: 'CANCELLED', notes: 'Taxa devolvida ao cliente' },
    });
  }

  /**
   * Venda de app de delivery: receita na conta do app, comissão 2.2 e, se pago no app, taxa do app 2.3.
   * Pago no app: o app repassa depois (vence em "dias para o repasse"); comissão e taxa saem descontadas no repasse.
   * Pago na entrega (dinheiro/maquininha): recebido quando o pedido é finalizado, como na loja.
   */
  private async marketplaceSale(tx: Tx, t: string, day: string, order: NonNullable<Awaited<ReturnType<GestaoSyncService['order']>>>) {
    const channel = order.channel;
    const label = CHANNEL_LABELS[channel];
    const cfg = await tx.channelSetting.findUnique({ where: { tenantId_channel: { tenantId: t, channel } } });
    const rates = await this.rates(tx, t);
    const method = order.paymentMethod as PaymentMethod;
    const inApp = method === 'APP_ONLINE';
    const payoutDay = addDays(day, cfg?.payoutDays ?? 30);
    const ref = `pedido #${order.number}${order.externalCode ? ` (${label} ${order.externalCode})` : ''}`;
    const base = { day, source: 'cardapio', channel };

    await this.upsert(tx, t, `order:${order.id}:sale`, {
      ...base,
      type: 'RECEIVABLE',
      code: CHANNEL_REVENUE_ACCOUNT[channel],
      description: `Venda ${label} · ${ref}`,
      counterparty: inApp ? label : order.customerName,
      amountCents: order.totalCents,
      dueDay: inApp ? payoutDay : undefined,
      status: 'OPEN',
      paymentMethod: method,
    });
    // Valores informados pelo app (Hub iFood) valem mais que o % configurado.
    const informed = (order.channelLink?.externalAmounts ?? {}) as { commissionCents?: number; paymentFeeCents?: number; ifoodDiscountCents?: number };
    const subsidy = inApp ? Math.max(0, Number(informed.ifoodDiscountCents ?? 0)) : 0;
    if (subsidy > 0) {
      // Desconto bancado pelo app: o cliente pagou menos, mas o app paga essa parte ao restaurante no repasse.
      await this.upsert(tx, t, `order:${order.id}:subsidy`, {
        ...base,
        type: 'RECEIVABLE',
        code: CHANNEL_REVENUE_ACCOUNT[channel],
        description: `Desconto bancado pelo ${label} · ${ref}`,
        counterparty: label,
        amountCents: subsidy,
        dueDay: payoutDay,
        status: 'OPEN',
        paymentMethod: method,
      });
    }
    const commission =
      typeof informed.commissionCents === 'number' ? informed.commissionCents : Math.round((order.totalCents * (cfg?.commissionBps ?? 0)) / 10_000);
    if (commission > 0) {
      await this.upsert(tx, t, `order:${order.id}:commission`, {
        ...base,
        type: 'PAYABLE',
        code: '2.2',
        description: `Comissão ${label} · ${ref}`,
        counterparty: label,
        amountCents: commission,
        dueDay: payoutDay,
        status: 'OPEN',
        paymentMethod: method,
      });
    }
    const feeBps = inApp ? (cfg?.paymentFeeBps ?? 0) : paymentFeeBps(rates, method);
    const fee = inApp && typeof informed.paymentFeeCents === 'number' ? informed.paymentFeeCents : Math.round((order.totalCents * feeBps) / 10_000);
    if (fee > 0) {
      await this.upsert(tx, t, `order:${order.id}:fee`, {
        ...base,
        type: 'PAYABLE',
        code: '2.3',
        description: `Taxa ${inApp ? `pagamento ${label}` : PAYMENT_METHOD_LABELS[method]} · ${ref}`,
        counterparty: inApp ? label : null,
        amountCents: fee,
        dueDay: inApp ? payoutDay : undefined,
        status: 'OPEN',
        paymentMethod: method,
      });
    }
    const tax = Math.round((order.totalCents * rates.salesTaxBps) / 10_000);
    if (tax > 0) {
      await this.upsert(tx, t, `order:${order.id}:tax`, {
        ...base,
        type: 'PAYABLE',
        code: '2.1',
        description: `Imposto sobre a venda · ${ref}`,
        amountCents: tax,
        dueDay: nextMonthDay(day, rates.taxDueDay),
        status: 'OPEN',
      });
    }
  }

  /** Cria o lançamento automático (uma vez só por chave). */
  async upsert(
    tx: Tx,
    tenantId: string,
    externalKey: string,
    e: {
      type: EntryType;
      code: string;
      description: string;
      counterparty?: string | null;
      amountCents: number;
      day: string;
      dueDay?: string;
      /** Dia em que o dinheiro entrou (padrão: o dia da competência). */
      paidDay?: string;
      status: EntryStatus;
      source: string;
      paymentMethod?: string;
      channel?: SalesChannel;
      memo?: boolean;
    },
  ) {
    await this.ensureChart(tenantId, tx);
    const account = await tx.account.findUniqueOrThrow({ where: { tenantId_code: { tenantId, code: e.code } } });
    const date = toDbDate(e.day);
    await tx.financialEntry.upsert({
      where: { tenantId_externalKey: { tenantId, externalKey } },
      update: {},
      create: {
        tenantId,
        externalKey,
        type: e.type,
        accountId: account.id,
        description: e.description,
        counterparty: e.counterparty ?? null,
        amountCents: e.amountCents,
        competenceDate: date,
        dueDate: e.dueDay ? toDbDate(e.dueDay) : date,
        paymentMethod: e.paymentMethod ?? null,
        status: e.status,
        paidAt: e.status === 'PAID' ? (e.paidDay ? toDbDate(e.paidDay) : date) : null,
        source: e.source,
        channel: e.channel ?? null,
        memo: e.memo ?? false,
      },
    });
  }
}

/** Dia N do mês seguinte (ex.: imposto da venda de 25/11 vence 20/12). */
function nextMonthDay(day: string, n: number) {
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m, n)).toISOString().slice(0, 10);
}

/** Data + N dias (ex.: repasse do app 30 dias depois da venda). */
function addDays(day: string, n: number) {
  const d = new Date(`${day}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
