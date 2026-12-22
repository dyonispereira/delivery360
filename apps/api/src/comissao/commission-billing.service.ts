import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { commissionCents, orderOrigin, packagePrice, PAYMENT_METHOD_LABELS } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { EventsService } from '../core/events.service';
import { CommissionService } from '../payments/commission.service';
import { AsaasClient, AsaasError, type FetchLike } from '../payments/asaas.client';
import { ONLINE_PROVIDERS, billingStartDay, blockedByOverdue, brazilDay, canClose, daysLate, dueDay, monthLabel, monthRange, planFeeCents, prepaidAwareFeeCents } from './billing-rules';

type TenantBilling = Prisma.TenantGetPayload<{ select: CommissionBillingService['tenantBillingSelect'] }>;

export const PAID_STATUSES = ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'];

/** Conta Asaas da GestorPec, dona da Restora360 (emite a fatura da comissão). Chave só no ambiente. */
export const platformAsaas = (env: Record<string, string | undefined> = process.env) => {
  const apiKey = env.ASAAS_PLATFORM_API_KEY?.trim();
  return apiKey ? { apiKey, sandbox: env.ASAAS_PLATFORM_SANDBOX === 'true' } : null;
};

/** Texto da cobrança no Asaas: "Restora360 11/2026 · mensalidade Gestão 360 + comissão de 12 vendas fora do Asaas". */
export function invoiceDescription(inv: { month: string; salesCount: number; planFeeCents: number; planName: string | null }) {
  const parts = [
    inv.planFeeCents > 0 ? `mensalidade ${inv.planName ?? ''}`.trim() : '',
    inv.salesCount > 0 ? `comissão de ${inv.salesCount} vendas sem split` : '',
  ].filter(Boolean);
  return `Restora360 ${monthLabel(inv.month)} · ${parts.join(' + ')}`;
}

/**
 * Fatura mensal da Restora360 para cada restaurante:
 * - comissão sobre as vendas que NÃO passaram pelo Asaas do restaurante (maquininha, dinheiro, balcão/PDV,
 *   totem pago no caixa, salão). Nas vendas online o split já separou a comissão;
 * - mensalidade do plano (depois do teste grátis; proporcional no primeiro mês).
 * Apps de delivery (iFood, 99, Keeta) ficam fora: a venda é do app.
 * A cobrança do limite do plano grátis usa a mesma tabela (kind FREE_LIMIT), mas quem cuida dela é o FreePlanService.
 */
@Injectable()
export class CommissionBillingService {
  private readonly log = new Logger(CommissionBillingService.name);
  /** Troca nos testes para não chamar o Asaas de verdade. */
  fetchImpl: FetchLike | undefined;
  /** Pagamento do Asaas da GestorPec que não é fatura mensal (ex.: fechamento do portal de vendas). */
  onOtherPayment: ((paymentId: string) => Promise<void>) | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
    private readonly commission: CommissionService,
  ) {}

  /** Asaas da GestorPec (null = chave não configurada). */
  client() {
    const cfg = platformAsaas();
    return cfg ? new AsaasClient(cfg.apiKey, cfg.sandbox, this.fetchImpl) : null;
  }

  async settings() {
    const s = await this.prisma.platformSettings.findUnique({ where: { id: 'default' } });
    return {
      invoiceDueDays: s?.invoiceDueDays ?? 5,
      trialDays: s?.trialDays ?? 7,
      blockOnOverdue: s?.blockOnOverdue ?? false,
      blockAfterDays: s?.blockAfterDays ?? 10,
      asaasConfigured: !!platformAsaas(),
      webhookConfigured: !!process.env.ASAAS_PLATFORM_WEBHOOK_TOKEN,
    };
  }

  async setSettings(actorId: string, dto: { invoiceDueDays: number; blockOnOverdue: boolean; blockAfterDays: number; trialDays?: number }) {
    const before = await this.settings();
    await this.prisma.platformSettings.upsert({ where: { id: 'default' }, update: dto, create: { id: 'default', ...dto } });
    await this.audit.log({ userId: actorId, action: 'commission.billing_settings', entity: 'platform_settings', entityId: 'default', before, after: dto });
    return this.settings();
  }

  /** Vendas do mês que entram na fatura (ainda não faturadas e sem split). */
  private eligible(month: string, tenantId?: string): Prisma.OrderWhereInput {
    return {
      ...(tenantId ? { tenantId } : {}),
      createdAt: monthRange(month),
      channel: 'LOJA',
      status: { notIn: ['CANCELLED', 'AWAITING_PAYMENT'] },
      commissionInvoiceId: null,
      // Comissão só nas vendas online (decisão do Dyonis, 21/12/2026): balcão, salão, totem, dinheiro e maquininha
      // não pagam comissão. Aqui entram só as vendas pagas online pelo gateway em que o split não saiu
      // (carteira da GestorPec não configurada, taxa 0 na hora ou Asaas recusou).
      platformFeeCents: 0,
      payments: { some: { status: 'PAID', provider: { in: ONLINE_PROVIDERS } } },
    };
  }

  /**
   * Mensalidade do restaurante no mês: plano + módulos ligados fora do plano (0 se suspenso/cancelado ou ainda em teste).
   * Começa em billingStartsAt (gravado no fechamento da venda) ou, sem ele, no cadastro + dias de teste grátis.
   */
  private planFee(t: TenantBilling, month: string, trialDays: number) {
    const active = t.modules
      .filter((m) => m.active && (!m.endsAt || m.endsAt >= monthRange(month).gte))
      .map((m) => ({ code: m.moduleCode, name: m.module.name, monthlyCents: m.module.monthlyCents }));
    const pkg = packagePrice(t.plan ? { name: t.plan.name, monthlyCents: t.plan.monthlyCents, modules: t.plan.modules.map((m) => m.moduleCode) } : null, active);
    const planName = pkg.label || t.plan?.name || null;
    if (t.status !== 'ACTIVE' || !pkg.monthlyCents) return { planName, planFeeCents: 0 };
    const start = t.billingStartsAt ? brazilDay(t.billingStartsAt) : billingStartDay(t.createdAt, trialDays);
    if (t.prepaidUntil) {
      // Anual à vista: os 12 meses do pacote já foram pagos; só módulos ligados depois (fora do que foi pago) entram.
      const covered = new Set(t.prepaidModuleCodes);
      const uncoveredCents = pkg.extras.filter((m) => !covered.has(m.code)).reduce((sum, m) => sum + m.monthlyCents, 0);
      const fee = prepaidAwareFeeCents({
        monthlyCents: pkg.monthlyCents, uncoveredCents, month, startDay: start,
        prepaidFromDay: brazilDay(t.createdAt), prepaidUntilDay: brazilDay(t.prepaidUntil),
      });
      return { planName, planFeeCents: fee };
    }
    return { planName, planFeeCents: planFeeCents(pkg.monthlyCents, month, start) };
  }

  private readonly tenantBillingSelect = {
    id: true,
    name: true,
    cnpj: true,
    status: true,
    createdAt: true,
    billingStartsAt: true,
    prepaidUntil: true,
    prepaidModuleCodes: true,
    plan: { select: { name: true, monthlyCents: true, modules: { select: { moduleCode: true } } } },
    modules: { select: { moduleCode: true, active: true, endsAt: true, module: { select: { name: true, monthlyCents: true } } } },
  } as const;

  /** Prévia por restaurante: quantas vendas sem split, quanto daria a comissão e a mensalidade. */
  async preview(month: string) {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new BadRequestException('Informe o mês no formato AAAA-MM.');
    const [orders, invoices, tenants, s] = await Promise.all([
      this.prisma.order.findMany({ where: this.eligible(month), select: { tenantId: true, totalCents: true } }),
      this.prisma.commissionInvoice.findMany({ where: { month, kind: 'MONTHLY', status: { not: 'CANCELLED' } }, select: { tenantId: true } }),
      this.prisma.tenant.findMany({ select: this.tenantBillingSelect, orderBy: { name: 'asc' } }),
      this.settings(),
    ]);
    const rows = [];
    for (const t of tenants) {
      const mine = orders.filter((o) => o.tenantId === t.id);
      const rate = await this.commission.rateFor(t.id);
      rows.push({
        tenantId: t.id,
        name: t.name,
        hasCnpj: !!t.cnpj,
        invoiced: invoices.some((i) => i.tenantId === t.id),
        sales: mine.length,
        salesCents: mine.reduce((s, o) => s + o.totalCents, 0),
        commissionCents: mine.reduce((sum, o) => sum + commissionCents(o.totalCents, rate), 0),
        ...this.planFee(t, month, s.trialDays),
      });
    }
    return { month, canClose: canClose(month), rows };
  }

  /** Fecha o mês: cria uma fatura por restaurante (com comissão) e envia a cobrança ao Asaas da Restora360. */
  async generate(actorId: string, month: string) {
    if (!canClose(month)) throw new BadRequestException('Só dá para fechar um mês que já terminou.');
    const s = await this.settings();
    const tenants = await this.prisma.tenant.findMany({ select: this.tenantBillingSelect });
    const created: string[] = [];
    for (const t of tenants) {
      const tenantId = t.id;
      const { planName, planFeeCents: planFee } = this.planFee(t, month, s.trialDays);
      const rate = await this.commission.rateFor(tenantId);
      const id = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.commissionInvoice.findUnique({ where: { tenantId_month_kind: { tenantId, month, kind: 'MONTHLY' } } });
        if (existing && existing.status !== 'CANCELLED') return null;
        const orders = await tx.order.findMany({ where: this.eligible(month, tenantId), select: { id: true, totalCents: true } });
        const lines = orders.map((o) => ({ id: o.id, totalCents: o.totalCents, fee: commissionCents(o.totalCents, rate) })).filter((l) => l.fee > 0);
        if (!lines.length && !planFee) return null;
        if (existing) await tx.commissionInvoice.delete({ where: { id: existing.id } });
        const inv = await tx.commissionInvoice.create({
          data: {
            tenantId,
            month,
            salesCount: lines.length,
            salesCents: lines.reduce((sum, l) => sum + l.totalCents, 0),
            amountCents: lines.reduce((sum, l) => sum + l.fee, 0) + planFee,
            planFeeCents: planFee,
            planName,
            bps: rate.bps,
            fixedCents: rate.fixedCents,
            dueDate: new Date(`${dueDay(s.invoiceDueDays)}T00:00:00Z`),
          },
        });
        for (const l of lines) {
          await tx.order.updateMany({ where: { id: l.id, commissionInvoiceId: null }, data: { commissionInvoiceId: inv.id, offlineCommissionCents: l.fee } });
        }
        await this.events.publish(tenantId, 'comissao.fatura_gerada', { invoiceId: inv.id }, tx);
        return inv.id;
      });
      if (id) created.push(id);
    }
    await this.audit.log({ userId: actorId, action: 'commission.close_month', entity: 'commission_invoice', entityId: month, after: { invoices: created.length } });
    for (const id of created) await this.bill(id);
    return this.list(month);
  }

  /** Envia (ou reenvia) a cobrança ao Asaas da Restora360. Erro fica anotado na fatura, sem derrubar as outras. */
  async bill(invoiceId: string) {
    const inv = await this.prisma.commissionInvoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { tenant: true } });
    if (inv.externalId || inv.status !== 'OPEN') return inv;
    if (inv.kind === 'FREE_LIMIT') throw new BadRequestException('A cobrança do limite do plano grátis é reenviada sozinha a cada minuto. Confira o erro e o CNPJ do restaurante.');
    const client = this.client();
    const fail = (billingError: string) => this.prisma.commissionInvoice.update({ where: { id: inv.id }, data: { billingError } });
    if (!client) return fail('Asaas da GestorPec não configurado (ASAAS_PLATFORM_API_KEY).');
    if (!inv.tenant.cnpj) return fail('Restaurante sem CNPJ cadastrado: preencha no admin e reenvie.');
    try {
      const customer = await this.asaasCustomer(client, inv.tenant.id);
      const payment = await client.createPayment({
        customer,
        billingType: 'UNDEFINED',
        value: inv.amountCents / 100,
        dueDate: inv.dueDate.toISOString().slice(0, 10),
        description: invoiceDescription(inv),
        externalReference: inv.id,
      });
      return this.prisma.commissionInvoice.update({ where: { id: inv.id }, data: { externalId: payment.id, invoiceUrl: payment.invoiceUrl ?? null, billingError: null } });
    } catch (e) {
      if (!(e instanceof AsaasError)) throw e;
      this.log.warn(`Fatura ${inv.id}: Asaas recusou a cobrança: ${e.message}`);
      return fail(`Asaas: ${e.message}`);
    }
  }

  /** Cadastro do restaurante no Asaas da GestorPec (criado uma vez e guardado). Precisa do CNPJ. */
  async asaasCustomer(client: AsaasClient, tenantId: string) {
    const t = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    if (t.platformCustomerId) return t.platformCustomerId;
    const customer =
      (await client.findCustomerByDocument(t.cnpj!)) ??
      (await client.createCustomer({
        name: t.legalName || t.name,
        cpfCnpj: t.cnpj!,
        email: t.email ?? undefined,
        mobilePhone: t.phone?.replace(/\D/g, '') || undefined,
        externalReference: t.id,
      }));
    await this.prisma.tenant.update({ where: { id: t.id }, data: { platformCustomerId: customer } });
    return customer;
  }

  async resend(invoiceId: string) {
    await this.bill(invoiceId);
    return this.one(invoiceId);
  }

  /** Confere no Asaas as faturas em aberto (caso algum aviso de pagamento não tenha chegado). */
  async refresh() {
    const client = this.client();
    if (!client) throw new BadRequestException('Asaas da GestorPec não configurado (ASAAS_PLATFORM_API_KEY).');
    const open = await this.prisma.commissionInvoice.findMany({ where: { status: 'OPEN', externalId: { not: null } } });
    let paid = 0;
    for (const inv of open) {
      const p = await client.getPayment(inv.externalId!).catch(() => null);
      if (p && PAID_STATUSES.includes(p.status)) paid += (await this.markPaid(inv.id)) ? 1 : 0;
    }
    return { checked: open.length, paid };
  }

  /** Aviso de pagamento do Asaas da Restora360. */
  async webhook(token: string | undefined, body: { event?: string; payment?: { id?: string } }) {
    const expected = process.env.ASAAS_PLATFORM_WEBHOOK_TOKEN ?? '';
    const a = Buffer.from(token ?? '');
    const b = Buffer.from(expected);
    if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException('Token do webhook inválido.');
    if (!body.payment?.id) return { received: true };
    // Estorno/chargeback de uma cobrança que não é fatura mensal (fechamento do portal de vendas): ajusta a comissão do vendedor.
    if (['PAYMENT_REFUNDED', 'PAYMENT_CHARGEBACK_REQUESTED', 'PAYMENT_CHARGEBACK_DISPUTE'].includes(body.event ?? '')) {
      const inv = await this.prisma.commissionInvoice.findUnique({ where: { externalId: body.payment.id } });
      if (!inv) await this.onOtherPayment?.(body.payment.id);
      else if (inv.kind === 'FREE_LIMIT' && inv.status === 'PAID') await this.reverseFreeLimit(inv.id, inv.tenantId);
      return { received: true };
    }
    if (!['PAYMENT_RECEIVED', 'PAYMENT_CONFIRMED'].includes(body.event ?? '')) return { received: true };
    const inv = await this.prisma.commissionInvoice.findUnique({ where: { externalId: body.payment.id } });
    if (inv) await this.markPaid(inv.id);
    else await this.onOtherPayment?.(body.payment.id);
    return { received: true };
  }

  /** Pagamento do limite do plano grátis devolvido (estorno ou chargeback): a loja volta ao grátis e a conta paga sai do financeiro. */
  private reverseFreeLimit(invoiceId: string, tenantId: string) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.commissionInvoice.updateMany({ where: { id: invoiceId, status: 'PAID' }, data: { status: 'CANCELLED', billingError: 'Pagamento devolvido (estorno ou contestação no cartão).' } });
      if (count) await this.events.publish(tenantId, 'comissao.fatura_cancelada', { invoiceId }, tx);
    });
  }

  /** Marca paga (idempotente). Também usado quando o restaurante pagou por fora. */
  async markPaid(invoiceId: string, actorId?: string) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.commissionInvoice.updateMany({ where: { id: invoiceId, status: 'OPEN' }, data: { status: 'PAID', paidAt: new Date() } });
      if (!count) return false;
      const inv = await tx.commissionInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
      await this.events.publish(inv.tenantId, 'comissao.fatura_paga', { invoiceId, day: brazilDay() }, tx);
      if (actorId) await this.audit.log({ tenantId: inv.tenantId, userId: actorId, action: 'commission.invoice_paid', entity: 'commission_invoice', entityId: invoiceId }, tx);
      return true;
    });
  }

  /** Cancela: tira a cobrança do Asaas e libera as vendas para entrar numa nova fatura. */
  async cancel(invoiceId: string, actorId: string | null) {
    const inv = await this.prisma.commissionInvoice.findUnique({ where: { id: invoiceId } });
    if (!inv) throw new NotFoundException('Fatura não encontrada.');
    if (inv.status !== 'OPEN') throw new ConflictException('Só dá para cancelar fatura em aberto.');
    if (inv.externalId) {
      const client = this.client();
      if (client) await client.deletePayment(inv.externalId).catch((e) => this.log.warn(`Não consegui cancelar a cobrança ${inv.externalId} no Asaas: ${e.message}`));
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.commissionInvoice.update({ where: { id: invoiceId }, data: { status: 'CANCELLED' } });
      await tx.order.updateMany({ where: { commissionInvoiceId: invoiceId }, data: { commissionInvoiceId: null, offlineCommissionCents: 0 } });
      await this.events.publish(inv.tenantId, 'comissao.fatura_cancelada', { invoiceId }, tx);
      await this.audit.log({ tenantId: inv.tenantId, userId: actorId, action: 'commission.invoice_cancel', entity: 'commission_invoice', entityId: invoiceId }, tx);
    });
    return this.one(invoiceId);
  }

  private view(inv: Prisma.CommissionInvoiceGetPayload<{ include: { tenant: { select: { name: true } } } }>) {
    // A cobrança do limite do plano grátis não fica "em atraso": enquanto não paga, o cardápio digital só não recebe pedido novo.
    const late = inv.kind === 'FREE_LIMIT' ? 0 : daysLate(inv);
    return {
      id: inv.id,
      tenantId: inv.tenantId,
      tenantName: inv.tenant.name,
      kind: inv.kind,
      coverMonths: inv.coverMonths,
      month: inv.month,
      salesCount: inv.salesCount,
      salesCents: inv.salesCents,
      amountCents: inv.amountCents,
      planFeeCents: inv.planFeeCents,
      planName: inv.planName,
      bps: inv.bps,
      fixedCents: inv.fixedCents,
      status: late > 0 ? ('OVERDUE' as const) : inv.status,
      daysLate: late,
      dueDate: inv.dueDate.toISOString().slice(0, 10),
      invoiceUrl: inv.invoiceUrl,
      sent: !!inv.externalId,
      billingError: inv.billingError,
      paidAt: inv.paidAt,
      createdAt: inv.createdAt,
    };
  }

  async list(month?: string, tenantId?: string) {
    const rows = await this.prisma.commissionInvoice.findMany({
      // Cobrança do limite do plano grátis em aberto aparece em qualquer mês escolhido no admin (a equipe vê se ela não saiu).
      where: { ...(month ? { OR: [{ month }, { kind: 'FREE_LIMIT' as const, status: 'OPEN' as const }] } : {}), ...(tenantId ? { tenantId } : {}) },
      include: { tenant: { select: { name: true } } },
      orderBy: [{ month: 'desc' }, { tenant: { name: 'asc' } }],
      take: 500,
    });
    return rows.map((r) => this.view(r));
  }

  async one(invoiceId: string, tenantId?: string) {
    const inv = await this.prisma.commissionInvoice.findUnique({ where: { id: invoiceId }, include: { tenant: { select: { name: true } } } });
    if (!inv || (tenantId && inv.tenantId !== tenantId)) throw new NotFoundException('Fatura não encontrada.');
    return this.view(inv);
  }

  /** Relatório da fatura: cada venda considerada, com a origem (regra do Dyonis) e a comissão. */
  async detail(invoiceId: string, tenantId?: string) {
    const invoice = await this.one(invoiceId, tenantId);
    const orders = await this.prisma.order.findMany({
      where: { commissionInvoiceId: invoiceId },
      select: { number: true, createdAt: true, type: true, channel: true, totemId: true, viaPhone: true, paymentMethod: true, customerName: true, tableName: true, totalCents: true, offlineCommissionCents: true },
      orderBy: { createdAt: 'asc' },
    });
    return {
      invoice,
      orders: orders.map((o) => ({
        number: o.number,
        createdAt: o.createdAt,
        origin: orderOrigin(o.type, o.channel, !!o.totemId, !!o.viaPhone),
        payment: o.type === 'COUNTER' || o.type === 'DINE_IN' || o.totemId ? 'No caixa' : PAYMENT_METHOD_LABELS[o.paymentMethod],
        customer: o.tableName ?? o.customerName,
        totalCents: o.totalCents,
        commissionCents: o.offlineCommissionCents,
      })),
    };
  }

  /** Para o painel do restaurante: faturas, atraso e se a loja online está bloqueada. */
  async forTenant(tenantId: string) {
    const [invoices, s] = await Promise.all([this.list(undefined, tenantId), this.settings()]);
    const open = invoices.filter((i) => i.status === 'OPEN' || i.status === 'OVERDUE');
    return {
      invoices,
      overdue: open.some((i) => i.daysLate > 0),
      blocked: blockedByOverdue(open.filter((i) => i.kind === 'MONTHLY').map((i) => ({ status: 'OPEN', dueDate: i.dueDate })), s),
      blockAfterDays: s.blockOnOverdue ? s.blockAfterDays : null,
    };
  }

  /** Bloqueio por atraso (desligado por padrão). */
  async isBlocked(tenantId: string) {
    const s = await this.prisma.platformSettings.findUnique({ where: { id: 'default' } });
    if (!s?.blockOnOverdue) return false;
    const open = await this.prisma.commissionInvoice.findMany({ where: { tenantId, status: 'OPEN', kind: 'MONTHLY' }, select: { status: true, dueDate: true } });
    return blockedByOverdue(open, s);
  }
}
