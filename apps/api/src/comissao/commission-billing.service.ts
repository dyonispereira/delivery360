import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { Prisma, type CommissionInvoice } from '@prisma/client';
import { commissionCents, orderOrigin, packagePrice, PAYMENT_METHOD_LABELS } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { EventsService } from '../core/events.service';
import { CommissionService } from '../payments/commission.service';
import { AsaasClient, AsaasError, type FetchLike } from '../payments/asaas.client';
import { MONTH_RE, ONLINE_PROVIDERS, billingStartDay, blockedByOverdue, brazilDay, brazilMonth, canClose, closedMonths, daysLate, dueDay, monthLabel, monthlyFeeCents, monthRange } from './billing-rules';

type TenantBilling = Prisma.TenantGetPayload<{ select: CommissionBillingService['tenantBillingSelect'] }>;

export const PAID_STATUSES = ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'];
/** Pagamento devolvido ao cliente ou contestado no cartão. */
export const REVERSED_STATUSES = ['REFUNDED', 'REFUND_REQUESTED', 'REFUND_IN_PROGRESS', 'CHARGEBACK_REQUESTED', 'CHARGEBACK_DISPUTE', 'AWAITING_CHARGEBACK_REVERSAL'];
/** Trava curta enquanto a cobrança é criada ou apagada no Asaas (dois cliques não cobram duas vezes). */
const LOCK_MS = 45_000;
/** Quantos meses encerrados ficam guardados antes de uma mudança de plano, módulo ou preço. */
const FROZEN_MONTHS = 3;
/** Outra pessoa fechando o mesmo mês ao mesmo tempo: a fatura desta loja já foi criada por ela. */
const alreadyClosed = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2025', 'P2034'].includes(e.code);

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
 * - comissão só das vendas pagas online em que o split não saiu. Balcão, salão, totem, dinheiro e maquininha não pagam;
 * - mensalidade do plano e dos módulos (depois do teste grátis; proporcional no primeiro mês), menos o desconto do contrato.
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
    if (dto.trialDays !== undefined && dto.trialDays !== before.trialDays) await this.freezeClosedMonths({});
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
   * Mensalidade do restaurante no mês: plano + módulos ligados fora do plano, menos o desconto do contrato
   * (0 se suspenso/cancelado ou ainda em teste). Módulo com data de fim está em teste grátis e não é cobrado.
   * Começa em billingStartsAt (gravado no fechamento da venda) ou, sem ele, no cadastro + dias de teste grátis.
   * Mês guardado antes de uma mudança de plano, módulo ou preço (`billingSnapshots`) vale o que foi guardado.
   */
  private planFee(t: TenantBilling, month: string, trialDays: number): { planName: string | null; planFeeCents: number; frozen: boolean } {
    const saved = t.billingSnapshots.find((x) => x.month === month);
    if (saved) return { planName: saved.planName, planFeeCents: saved.planFeeCents, frozen: true };
    const active = t.modules
      .filter((m) => m.active && !m.endsAt && (!m.startsAt || m.startsAt < monthRange(month).lt))
      .map((m) => ({ code: m.moduleCode, name: m.module.name, monthlyCents: m.module.monthlyCents }));
    const priced = (p: TenantBilling['plan']) => (p ? { name: p.name, monthlyCents: p.monthlyCents, modules: p.modules.map((m) => m.moduleCode) } : null);
    const pkg = packagePrice(priced(t.plan), active);
    const planName = pkg.label || t.plan?.name || null;
    if (t.status !== 'ACTIVE' || !pkg.monthlyCents) return { planName, planFeeCents: 0, frozen: false };

    const covered = new Set(t.prepaidUntil ? t.prepaidModuleCodes : []);
    const onSince = (code: string) => {
      const at = t.modules.find((m) => m.moduleCode === code)?.startsAt;
      return at ? brazilDay(at) : '';
    };
    const extras = pkg.extras.map((m) => ({ monthlyCents: m.monthlyCents, fromDay: onSince(m.code), covered: covered.has(m.code) }));
    const extrasCents = pkg.extras.reduce((sum, m) => sum + m.monthlyCents, 0);
    const planCents = pkg.monthlyCents - extrasCents;
    const startDay = t.billingStartsAt ? brazilDay(t.billingStartsAt) : billingStartDay(t.createdAt, trialDays);
    const fee = monthlyFeeCents({
      month, startDay, planCents, extras, discountCents: t.monthlyDiscountCents,
      prepaid: t.prepaidUntil ? { fromDay: brazilDay(t.createdAt), untilDay: brazilDay(t.prepaidUntil), upgrade: this.prepaidUpgrade(t, planCents, extras) } : undefined,
    });
    return { planName, planFeeCents: fee, frozen: false };
  }

  /** Anual à vista que trocou para um pacote mais caro: a diferença por mês, a partir da troca. */
  private prepaidUpgrade(t: TenantBilling, planCents: number, extras: { monthlyCents: number; covered: boolean }[]) {
    if ((t.plan?.id ?? null) === t.prepaidPlanId) return undefined;
    const paidModules = t.modules.filter((m) => t.prepaidModuleCodes.includes(m.moduleCode)).map((m) => ({ code: m.moduleCode, name: m.module.name, monthlyCents: m.module.monthlyCents }));
    const p = t.prepaidPlan;
    const paid = packagePrice(p ? { name: p.name, monthlyCents: p.monthlyCents, modules: p.modules.map((m) => m.moduleCode) } : null, paidModules).monthlyCents;
    const now = planCents + extras.filter((e) => e.covered).reduce((sum, e) => sum + e.monthlyCents, 0);
    return now > paid ? { monthlyCents: now - paid, fromDay: t.planChangedAt ? brazilDay(t.planChangedAt) : '' } : undefined;
  }

  /**
   * Antes de mudar plano, módulo, preço, desconto ou status: guarda a mensalidade dos meses já encerrados, para a mudança
   * de hoje não alterar a fatura do mês passado que ainda não foi fechada. O que já está guardado não muda.
   * Restaurante em implantação fica fora: a mensalidade dele só passa a valer quando é liberado.
   */
  async freezeClosedMonths(where: Prisma.TenantWhereInput) {
    const s = await this.settings();
    const tenants = await this.prisma.tenant.findMany({ where: { AND: [where, { status: { not: 'ONBOARDING' } }] }, select: this.tenantBillingSelect });
    const data = tenants.flatMap((t) =>
      closedMonths(FROZEN_MONTHS)
        .filter((month) => month >= brazilMonth(t.createdAt) && !t.billingSnapshots.some((x) => x.month === month))
        .map((month) => {
          const { planName, planFeeCents } = this.planFee(t, month, s.trialDays);
          return { tenantId: t.id, month, planName, planFeeCents };
        }),
    );
    if (data.length) await this.prisma.tenantBillingSnapshot.createMany({ data, skipDuplicates: true });
  }

  /** Corrigir cadastro errado: esquece o mês guardado e volta a calcular com o plano e os módulos de hoje. */
  async unfreeze(actorId: string, tenantId: string, month: string) {
    const before = await this.prisma.tenantBillingSnapshot.findUnique({ where: { tenantId_month: { tenantId, month } } });
    if (!before) throw new NotFoundException('Este mês já é calculado com o plano atual.');
    await this.prisma.tenantBillingSnapshot.delete({ where: { tenantId_month: { tenantId, month } } });
    await this.audit.log({ tenantId, userId: actorId, action: 'commission.recalculate_month', entity: 'tenant', entityId: tenantId, before });
    return this.preview(month);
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
    prepaidPlanId: true,
    prepaidPlan: { select: { name: true, monthlyCents: true, modules: { select: { moduleCode: true } } } },
    planChangedAt: true,
    monthlyDiscountCents: true,
    billingSnapshots: { select: { month: true, planName: true, planFeeCents: true } },
    plan: { select: { id: true, name: true, monthlyCents: true, modules: { select: { moduleCode: true } } } },
    modules: { select: { moduleCode: true, active: true, startsAt: true, endsAt: true, module: { select: { name: true, monthlyCents: true } } } },
  } as const;

  /** Prévia por restaurante: quantas vendas sem split, quanto daria a comissão e a mensalidade. */
  async preview(month: string) {
    if (!MONTH_RE.test(month)) throw new BadRequestException('Informe o mês no formato AAAA-MM.');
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
      const close = this.prisma.$transaction(async (tx) => {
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
      const id = await close.catch((e) => {
        if (alreadyClosed(e)) return null;
        throw e;
      });
      if (id) created.push(id);
    }
    await this.audit.log({ userId: actorId, action: 'commission.close_month', entity: 'commission_invoice', entityId: month, after: { invoices: created.length } });
    // Envia as novas e também as que ficaram para trás (queda no meio do fechamento anterior).
    const unsent = await this.prisma.commissionInvoice.findMany({ where: { month, kind: 'MONTHLY', status: 'OPEN', externalId: null }, select: { id: true } });
    for (const { id } of unsent) {
      await this.bill(id).catch((e) => {
        // Conflito = outra pessoa já está enviando esta. Qualquer outro erro não pode parar as faturas das outras lojas.
        if (!(e instanceof ConflictException)) this.log.error(`Fatura ${id}: não foi enviada: ${e instanceof Error ? e.message : e}`);
      });
    }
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
    await this.lock(inv.id);
    try {
      const customer = await this.asaasCustomer(client, inv.tenant.id);
      // Se a resposta de uma tentativa anterior se perdeu, a cobrança já existe com a nossa referência.
      const lost = (await this.livePayments(client, inv.id)).find((p) => Math.round(p.value * 100) === inv.amountCents);
      const payment = lost ?? (await client.createPayment({
        customer,
        billingType: 'UNDEFINED',
        value: inv.amountCents / 100,
        dueDate: inv.dueDate.toISOString().slice(0, 10),
        description: invoiceDescription(inv),
        externalReference: inv.id,
      }));
      const sent = await this.prisma.commissionInvoice.update({ where: { id: inv.id }, data: { externalId: payment.id, invoiceUrl: payment.invoiceUrl ?? null, billingError: null } });
      if (lost && PAID_STATUSES.includes(lost.status)) await this.markPaid(inv.id);
      return sent;
    } catch (e) {
      if (!(e instanceof AsaasError)) throw e;
      this.log.warn(`Fatura ${inv.id}: Asaas recusou a cobrança: ${e.message}`);
      return fail(`Asaas: ${e.message}`);
    } finally {
      await this.unlock(inv.id);
    }
  }

  private async lock(id: string) {
    const now = new Date();
    const { count } = await this.prisma.commissionInvoice.updateMany({
      where: { id, status: 'OPEN', OR: [{ lockUntil: null }, { lockUntil: { lt: now } }] },
      data: { lockUntil: new Date(now.getTime() + LOCK_MS) },
    });
    if (!count) throw new ConflictException('Esta fatura está sendo atualizada agora. Espere alguns segundos e tente de novo.');
  }

  private unlock(id: string) {
    return this.prisma.commissionInvoice.updateMany({ where: { id }, data: { lockUntil: null } });
  }

  /** Cobranças desta fatura que ainda valem no Asaas (não apagadas nem devolvidas). */
  private async livePayments(client: AsaasClient, invoiceId: string) {
    return (await client.findPaymentsByReference(invoiceId)).filter((p) => !p.deleted && !REVERSED_STATUSES.includes(p.status));
  }

  /**
   * Tira a cobrança do Asaas antes de cancelar ou dar baixa à mão, para o restaurante não pagar duas vezes.
   * Se ela já foi paga, dá baixa e devolve 'PAID'. Sem confirmação do Asaas, recusa: nada muda aqui.
   */
  private async withdraw(inv: CommissionInvoice): Promise<'PAID' | 'GONE'> {
    const client = this.client();
    if (!client) {
      if (inv.externalId) throw new ConflictException('O Asaas da GestorPec não está configurado: não dá para conferir se esta fatura já foi paga.');
      return 'GONE';
    }
    try {
      const live = inv.externalId
        ? [await client.getPayment(inv.externalId).catch((e) => {
            if (e instanceof AsaasError && e.status === 404) return null;
            throw e;
          })].filter((p) => p !== null && !p.deleted)
        : await this.livePayments(client, inv.id);
      for (const p of live) {
        if (PAID_STATUSES.includes(p!.status)) {
          await this.prisma.commissionInvoice.update({ where: { id: inv.id }, data: { externalId: p!.id } });
          await this.markPaid(inv.id);
          return 'PAID';
        }
        await client.deletePayment(p!.id);
      }
      return 'GONE';
    } catch (e) {
      if (!(e instanceof AsaasError)) throw e;
      this.log.warn(`Fatura ${inv.id}: não consegui tirar a cobrança do Asaas: ${e.message}`);
      throw new ConflictException(`O Asaas não confirmou a retirada da cobrança (${e.message}). Nada mudou: tente de novo em alguns minutos.`);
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
    // Estorno/chargeback. Cobrança que não é fatura nossa = fechamento do portal de vendas (ajusta a comissão do vendedor).
    if (['PAYMENT_REFUNDED', 'PAYMENT_CHARGEBACK_REQUESTED', 'PAYMENT_CHARGEBACK_DISPUTE'].includes(body.event ?? '')) {
      const inv = await this.prisma.commissionInvoice.findUnique({ where: { externalId: body.payment.id } });
      if (!inv) await this.onOtherPayment?.(body.payment.id);
      else if (inv.status === 'PAID') await (inv.kind === 'FREE_LIMIT' ? this.reverseFreeLimit(inv.id, inv.tenantId) : this.reverseMonthly(inv));
      return { received: true };
    }
    if (!['PAYMENT_RECEIVED', 'PAYMENT_CONFIRMED'].includes(body.event ?? '')) return { received: true };
    const inv = await this.prisma.commissionInvoice.findUnique({ where: { externalId: body.payment.id } });
    if (!inv) {
      if (!(await this.paidByReference(body.payment.id))) await this.onOtherPayment?.(body.payment.id);
    } else if (!(await this.markPaid(inv.id)) && inv.status === 'CANCELLED') await this.paidAfterCancel(inv);
    return { received: true };
  }

  /** Pagou uma cobrança que não está mais ligada à fatura (contestação ganha, resposta perdida): acha pela referência. */
  private async paidByReference(paymentId: string) {
    const known = await this.prisma.salesCharge.findUnique({ where: { asaasPaymentId: paymentId }, select: { id: true } });
    const client = known ? null : this.client();
    const p = await client?.getPayment(paymentId);
    if (!p?.externalReference || !/^[0-9a-f-]{36}$/i.test(p.externalReference) || !PAID_STATUSES.includes(p.status)) return false;
    const inv = await this.prisma.commissionInvoice.findUnique({ where: { id: p.externalReference } });
    if (!inv) return false;
    if (inv.status !== 'OPEN') {
      if (inv.status === 'CANCELLED') await this.paidAfterCancel(inv);
      return true;
    }
    // Uma cobrança nova no lugar desta não pode continuar valendo.
    if (inv.externalId && (await this.withdraw(inv)) === 'PAID') return true;
    await this.prisma.commissionInvoice.update({ where: { id: inv.id }, data: { externalId: p.id, invoiceUrl: p.invoiceUrl ?? null } });
    await this.markPaid(inv.id);
    return true;
  }

  /** Dinheiro que entrou numa fatura já cancelada: fica anotado para a equipe devolver ou abater. */
  private async paidAfterCancel(inv: CommissionInvoice) {
    const billingError = 'Esta fatura foi paga no Asaas depois de cancelada. Confira e devolva ou abata o valor.';
    if (inv.billingError === billingError) return;
    await this.prisma.commissionInvoice.update({ where: { id: inv.id }, data: { billingError } });
    await this.audit.log({ tenantId: inv.tenantId, action: 'commission.invoice_paid_after_cancel', entity: 'commission_invoice', entityId: inv.id, after: { amountCents: inv.amountCents } });
  }

  /** Fatura mensal paga e devolvida: volta a ficar em aberto, com prazo novo, e a conta a pagar volta ao financeiro. */
  private async reverseMonthly(inv: CommissionInvoice) {
    const { invoiceDueDays } = await this.settings();
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.commissionInvoice.updateMany({
        where: { id: inv.id, status: 'PAID' },
        data: {
          status: 'OPEN', paidAt: null, externalId: null, invoiceUrl: null, dueDate: new Date(`${dueDay(invoiceDueDays)}T00:00:00Z`),
          billingError: 'O pagamento foi devolvido (estorno ou contestação no cartão). Fale com o restaurante e envie de novo ao Asaas.',
        },
      });
      if (!count) return;
      await this.events.publish(inv.tenantId, 'comissao.fatura_cancelada', { invoiceId: inv.id }, tx);
      await this.events.publish(inv.tenantId, 'comissao.fatura_gerada', { invoiceId: inv.id }, tx);
      await this.audit.log({ tenantId: inv.tenantId, action: 'commission.invoice_reversed', entity: 'commission_invoice', entityId: inv.id, after: { amountCents: inv.amountCents } }, tx);
    });
  }

  /** Pagamento do limite do plano grátis devolvido (estorno ou chargeback): a loja volta ao grátis e a conta paga sai do financeiro. */
  private reverseFreeLimit(invoiceId: string, tenantId: string) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.commissionInvoice.updateMany({ where: { id: invoiceId, status: 'PAID' }, data: { status: 'CANCELLED', billingError: 'Pagamento devolvido (estorno ou contestação no cartão).' } });
      if (count) await this.events.publish(tenantId, 'comissao.fatura_cancelada', { invoiceId }, tx);
    });
  }

  /** Marca paga (idempotente). */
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

  private async openInvoice(invoiceId: string, message: string) {
    const inv = await this.prisma.commissionInvoice.findUnique({ where: { id: invoiceId } });
    if (!inv) throw new NotFoundException('Fatura não encontrada.');
    if (inv.status !== 'OPEN') throw new ConflictException(message);
    return inv;
  }

  /** O restaurante pagou por fora: tira a cobrança do Asaas (para ele não pagar de novo) e dá baixa. */
  async payOutside(invoiceId: string, actorId: string) {
    const { id } = await this.openInvoice(invoiceId, 'Esta fatura não está em aberto.');
    await this.lock(id);
    try {
      const inv = await this.prisma.commissionInvoice.findUniqueOrThrow({ where: { id } });
      if ((await this.withdraw(inv)) === 'GONE') {
        await this.prisma.commissionInvoice.update({ where: { id }, data: { invoiceUrl: null } });
        await this.markPaid(id, actorId);
      }
    } finally {
      await this.unlock(id);
    }
    return this.one(id);
  }

  /** Cancela: tira a cobrança do Asaas e libera as vendas para entrar numa nova fatura. Já paga no Asaas: dá baixa e não cancela. */
  async cancel(invoiceId: string, actorId: string) {
    const { id } = await this.openInvoice(invoiceId, 'Só dá para cancelar fatura em aberto.');
    await this.lock(id);
    try {
      const inv = await this.prisma.commissionInvoice.findUniqueOrThrow({ where: { id } });
      if ((await this.withdraw(inv)) === 'PAID') throw new ConflictException('Esta fatura já foi paga no Asaas. Demos baixa nela em vez de cancelar.');
      await this.close(inv, actorId);
    } finally {
      await this.unlock(id);
    }
    return this.one(id);
  }

  /** Cancela aqui dentro uma fatura cuja cobrança já saiu do Asaas. */
  async close(inv: Pick<CommissionInvoice, 'id' | 'tenantId'>, actorId: string | null) {
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.commissionInvoice.updateMany({ where: { id: inv.id, status: 'OPEN' }, data: { status: 'CANCELLED' } });
      if (!count) throw new ConflictException('A fatura acabou de mudar de situação. Atualize a página.');
      await tx.order.updateMany({ where: { commissionInvoiceId: inv.id }, data: { commissionInvoiceId: null, offlineCommissionCents: 0 } });
      await this.events.publish(inv.tenantId, 'comissao.fatura_cancelada', { invoiceId: inv.id }, tx);
      await this.audit.log({ tenantId: inv.tenantId, userId: actorId, action: 'commission.invoice_cancel', entity: 'commission_invoice', entityId: inv.id }, tx);
    });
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
