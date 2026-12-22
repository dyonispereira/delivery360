import { BadRequestException, ConflictException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, type CommissionInvoice } from '@prisma/client';
import { annualQuote, freePlanPrice, freePlanState, type FreePlanMethod, type FreePlanMonths, type FreePlanStatus } from '@delivery360/shared';
import { backgroundJobsEnabled } from '../config/background-jobs';
import { EventsService } from '../core/events.service';
import { AuditService } from '../core/audit.service';
import { AsaasError, type AsaasClient, type CardData } from '../payments/asaas.client';
import { PrismaService } from '../prisma/prisma.service';
import { billingStartsAt } from '../vendas/sales-rules';
import { brazilMonth, dueDay, monthRange } from './billing-rules';
import { CommissionBillingService, PAID_STATUSES } from './commission-billing.service';

/** Trava curta enquanto a cobrança é criada, trocada ou paga no cartão. */
const LOCK_MS = 45_000;
/** De quanto em quanto tempo a rotina cobra quem chegou no limite e confere os pagamentos. */
const TICK_MS = 60_000;
/** O cliente está esperando no checkout: se o Asaas demorar mais que isto, o pedido passa e a rotina cobra depois. */
const CHECKOUT_WAIT_MS = 8_000;

const tenantSelect = {
  id: true,
  name: true,
  legalName: true,
  email: true,
  phone: true,
  cnpj: true,
  prepaidUntil: true,
  plan: { select: { name: true, freeOrdersPerMonth: true, overLimitCents: true } },
} as const;
type FreeTenant = Prisma.TenantGetPayload<{ select: typeof tenantSelect }> & {
  plan: { name: string; freeOrdersPerMonth: number; overLimitCents: number };
};

export interface LimitCardInput {
  card: CardData;
  email: string;
  postalCode: string;
  addressNumber: string;
}

/**
 * Plano grátis até N pedidos por mês (regra pura em `shared/free-plan.ts`).
 * Chegou no limite: a cobrança sai sozinha (1 mês, Pix; o dono pode trocar por 12 meses à vista ou cartão) e o
 * cardápio digital para de receber pedido novo até o pagamento. Pago: sem limite por 1 ou 12 meses a partir do dia.
 * Usa a mesma fatura da Restora360 (`CommissionInvoice` com kind FREE_LIMIT), que vira conta a pagar no financeiro.
 */
@Injectable()
export class FreePlanService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(FreePlanService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: CommissionBillingService,
    private readonly events: EventsService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    if (!backgroundJobsEnabled()) return;
    this.timer = setInterval(() => void this.tickAll().catch((e) => this.log.error(e)), TICK_MS);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // ---------- Situação da loja ----------

  private async freeTenant(tenantId: string): Promise<FreeTenant | null> {
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: tenantSelect });
    return t?.plan?.freeOrdersPerMonth && t.plan.overLimitCents > 0 ? (t as FreeTenant) : null;
  }

  /** Fim do último período pago (Pix ou cartão do limite, ou anual do portal de vendas). */
  private async coverageEnd(t: FreeTenant): Promise<Date | null> {
    const paid = await this.prisma.commissionInvoice.findMany({
      where: { tenantId: t.id, kind: 'FREE_LIMIT', status: 'PAID', paidAt: { not: null } },
      select: { paidAt: true, coverMonths: true },
    });
    const ends = paid.map((i) => billingStartsAt(i.paidAt!, i.coverMonths));
    if (t.prepaidUntil) ends.push(t.prepaidUntil);
    return ends.length ? new Date(Math.max(...ends.map((d) => d.getTime()))) : null;
  }

  /** Pedidos que contam: cardápio digital (site e robô), no mês de Brasília e depois do último período pago. */
  private usedOrders(tenantId: string, coverageEnd: Date | null, now: Date) {
    const start = monthRange(brazilMonth(now)).gte;
    return this.prisma.order.count({
      where: {
        tenantId,
        channel: 'LOJA',
        type: { in: ['DELIVERY', 'PICKUP'] },
        totemId: null,
        viaPhone: false,
        status: { notIn: ['CANCELLED', 'AWAITING_PAYMENT'] },
        createdAt: { gte: coverageEnd && coverageEnd > start ? coverageEnd : start },
      },
    });
  }

  private openInvoice(tenantId: string) {
    return this.prisma.commissionInvoice.findFirst({ where: { tenantId, kind: 'FREE_LIMIT', status: 'OPEN' }, orderBy: { createdAt: 'desc' } });
  }

  private async statusOf(t: FreeTenant, now = new Date()): Promise<FreePlanStatus> {
    const until = await this.coverageEnd(t);
    const covered = !!until && until > now;
    const [used, invoice, sales] = await Promise.all([
      covered ? 0 : this.usedOrders(t.id, until, now),
      this.openInvoice(t.id),
      this.prisma.salesSettings.findUnique({ where: { id: 'default' }, select: { annualDefaultBps: true } }),
    ]);
    const limit = t.plan.freeOrdersPerMonth;
    const annualBps = sales?.annualDefaultBps ?? 3500;
    const state = freePlanState({ used, limit, covered });
    return {
      planName: t.plan.name,
      limit,
      used,
      remaining: Math.max(0, limit - used),
      state,
      // Sem cobrança emitida a loja não tem como pagar: não trava, e o erro fica para a equipe resolver.
      blocked: state === 'LIMIT' && !!invoice?.externalId,
      coveredUntil: covered ? until.toISOString() : null,
      monthCents: t.plan.overLimitCents,
      annualBps,
      annual: annualQuote(t.plan.overLimitCents, annualBps),
      charge: invoice
        ? {
            id: invoice.id,
            months: invoice.coverMonths === 12 ? 12 : 1,
            method: invoice.payMethod === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'PIX',
            amountCents: invoice.amountCents,
            issued: !!invoice.externalId,
            error: invoice.billingError,
          }
        : null,
    };
  }

  /** Null = o plano da loja não tem limite. */
  async status(tenantId: string): Promise<FreePlanStatus | null> {
    const t = await this.freeTenant(tenantId);
    return t ? this.statusOf(t) : null;
  }

  /** Só leitura (cardápio público e robô): o cardápio digital está parado pelo limite? */
  async isBlocked(tenantId: string) {
    return (await this.status(tenantId))?.blocked ?? false;
  }

  /**
   * Antes de criar um pedido do site: se a loja acabou de chegar no limite, emite a cobrança na hora.
   * Se não deu para emitir (Asaas fora do ar, loja sem CNPJ), o pedido passa.
   */
  async blocksNewOrder(tenantId: string) {
    const t = await this.freeTenant(tenantId);
    if (!t) return false;
    const s = await this.statusOf(t);
    if (s.state !== 'LIMIT' || s.blocked) return s.blocked;
    const giveUp = Date.now() + CHECKOUT_WAIT_MS;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), CHECKOUT_WAIT_MS)));
    try {
      return await Promise.race([this.chargeAtCheckout(t, s, giveUp), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** true = cobrança emitida (o pedido novo é recusado). Outro pedido já está emitindo: espera o resultado dele. */
  private async chargeAtCheckout(t: FreeTenant, now: FreePlanStatus, giveUp: number): Promise<boolean> {
    try {
      const inv = await this.charge(t, now.charge?.months ?? 1, now.charge?.method ?? 'PIX');
      return !!inv.externalId && inv.status === 'OPEN';
    } catch (e) {
      if (e instanceof ConflictException && Date.now() + 500 < giveUp) {
        await new Promise((r) => setTimeout(r, 500));
        const s = await this.statusOf(t);
        return s.state === 'LIMIT' && !s.blocked ? this.chargeAtCheckout(t, s, giveUp) : s.blocked;
      }
      this.log.warn(`Limite do grátis (${t.id}): cobrança não saiu: ${e instanceof Error ? e.message : e}`);
      return false;
    }
  }

  // ---------- Cobrança ----------

  private client(): AsaasClient {
    const client = this.billing.client();
    if (!client) throw new BadRequestException('O pagamento da Restora360 ainda não está configurado. Fale com a nossa equipe.');
    return client;
  }

  private async lock(id: string) {
    const now = new Date();
    const { count } = await this.prisma.commissionInvoice.updateMany({
      where: { id, status: 'OPEN', OR: [{ lockUntil: null }, { lockUntil: { lt: now } }] },
      data: { lockUntil: new Date(now.getTime() + LOCK_MS) },
    });
    if (!count) throw new ConflictException('Já tem um pagamento em andamento. Aguarde alguns segundos e tente de novo.');
  }

  private unlock(id: string) {
    return this.prisma.commissionInvoice.updateMany({ where: { id }, data: { lockUntil: null } });
  }

  /** Cobrança em aberto da loja, criada uma vez só (a chave única segura dois pedidos ao mesmo tempo). */
  private async ensureInvoice(t: FreeTenant, months: FreePlanMonths, method: FreePlanMethod): Promise<CommissionInvoice> {
    const open = await this.openInvoice(t.id);
    if (open) return open;
    const month = brazilMonth();
    const amountCents = await this.price(t, months);
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.commissionInvoice.deleteMany({ where: { tenantId: t.id, month, kind: 'FREE_LIMIT', status: 'CANCELLED' } });
        const inv = await tx.commissionInvoice.create({
          data: {
            tenantId: t.id, month, kind: 'FREE_LIMIT', salesCount: 0, salesCents: 0, bps: 0, fixedCents: 0,
            amountCents, planFeeCents: amountCents, planName: t.plan.name, coverMonths: months, payMethod: method,
            dueDate: new Date(`${dueDay(3)}T00:00:00Z`),
          },
        });
        await this.events.publish(t.id, 'comissao.fatura_gerada', { invoiceId: inv.id }, tx);
        return inv;
      });
    } catch (e) {
      const again = e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' ? await this.openInvoice(t.id) : null;
      if (again) return again;
      throw e;
    }
  }

  private async price(t: FreeTenant, months: FreePlanMonths) {
    const s = await this.prisma.salesSettings.findUnique({ where: { id: 'default' }, select: { annualDefaultBps: true } });
    return freePlanPrice(t.plan.overLimitCents, s?.annualDefaultBps ?? 3500, months);
  }

  /** Deixa a cobrança em aberto com o período e a forma pedidos, já emitida no Asaas. Pode voltar PAGA (o Pix antigo tinha caído). */
  private async charge(t: FreeTenant, months: FreePlanMonths, method: FreePlanMethod): Promise<CommissionInvoice> {
    const inv = await this.ensureInvoice(t, months, method);
    if (inv.externalId && inv.coverMonths === months && inv.payMethod === method) return inv;
    await this.lock(inv.id);
    try {
      const current = await this.prisma.commissionInvoice.findUniqueOrThrow({ where: { id: inv.id } });
      const same = current.coverMonths === months && current.payMethod === method;
      if (current.externalId && same) return current;
      const client = this.client();
      if (current.externalId && (await this.discard(client, current)) === 'PAID') {
        return this.prisma.commissionInvoice.findUniqueOrThrow({ where: { id: inv.id } });
      }
      if (!same) await this.change(current, months, method, await this.price(t, months));
      return await this.issue(client, t, inv.id);
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Erro ao gerar a cobrança.';
      await this.prisma.commissionInvoice.updateMany({ where: { id: inv.id, externalId: null }, data: { billingError: message } });
      if (e instanceof AsaasError) throw new BadRequestException(message);
      throw e;
    } finally {
      await this.unlock(inv.id);
    }
  }

  /** Tira a cobrança antiga do Asaas antes de trocar. Se ela já foi paga, dá baixa e não troca. */
  private async discard(client: AsaasClient, inv: CommissionInvoice): Promise<'PAID' | 'DELETED'> {
    const old = await client.getPayment(inv.externalId!).catch((e) => {
      if (e instanceof AsaasError && e.status === 404) return null;
      throw e;
    });
    if (old && PAID_STATUSES.includes(old.status)) {
      await this.billing.markPaid(inv.id);
      return 'PAID';
    }
    // O Asaas recusa apagar cobrança já paga: nesse caso o erro sobe e nada é trocado.
    if (old && !old.deleted) await client.deletePayment(old.id);
    await this.prisma.commissionInvoice.update({ where: { id: inv.id }, data: { externalId: null, invoiceUrl: null } });
    return 'DELETED';
  }

  /** Troca o período ou a forma: o financeiro cancela a conta a pagar antiga e lança a nova. */
  private change(inv: CommissionInvoice, months: FreePlanMonths, method: FreePlanMethod, amountCents: number) {
    return this.prisma.$transaction(async (tx) => {
      await tx.commissionInvoice.update({
        where: { id: inv.id },
        data: { coverMonths: months, payMethod: method, amountCents, planFeeCents: amountCents, dueDate: new Date(`${dueDay(3)}T00:00:00Z`) },
      });
      if (inv.amountCents === amountCents) return;
      await this.events.publish(inv.tenantId, 'comissao.fatura_cancelada', { invoiceId: inv.id }, tx);
      await this.events.publish(inv.tenantId, 'comissao.fatura_gerada', { invoiceId: inv.id }, tx);
    });
  }

  private async issue(client: AsaasClient, t: FreeTenant, invoiceId: string) {
    const inv = await this.prisma.commissionInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
    if (!t.cnpj) throw new BadRequestException('Falta o CNPJ do restaurante no cadastro. Fale com a nossa equipe para liberar o pagamento.');
    const customer = await this.billing.asaasCustomer(client, t.id);
    const value = inv.amountCents / 100;
    // Se a resposta de uma tentativa anterior se perdeu, a cobrança já existe com a nossa referência.
    const lost = (await client.findPaymentsByReference(inv.id)).find((p) => !p.deleted && p.billingType === inv.payMethod && Math.round(p.value * 100) === inv.amountCents);
    const payment = lost ?? (await client.createPayment({
      customer,
      billingType: inv.payMethod === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'PIX',
      value,
      dueDate: inv.dueDate.toISOString().slice(0, 10),
      description: `Restora360: pedidos sem limite por ${inv.coverMonths === 12 ? '12 meses (à vista)' : '1 mês'}`,
      externalReference: inv.id,
    }));
    return this.prisma.commissionInvoice.update({ where: { id: inv.id }, data: { externalId: payment.id, invoiceUrl: payment.invoiceUrl ?? null, billingError: null } });
  }

  private async payable(tenantId: string) {
    const t = await this.freeTenant(tenantId);
    if (!t) throw new BadRequestException('O plano desta loja não tem limite de pedidos.');
    const until = await this.coverageEnd(t);
    if (until && until > new Date()) throw new BadRequestException('Já está pago: o cardápio digital está sem limite de pedidos.');
    return t;
  }

  /** Dono: QR Code do Pix do período escolhido. */
  async pix(tenantId: string, months: FreePlanMonths) {
    const t = await this.payable(tenantId);
    const inv = await this.charge(t, months, 'PIX');
    if (inv.status === 'PAID') return { status: await this.status(tenantId), pix: null };
    try {
      const qr = await this.client().pixQrCode(inv.externalId!);
      return { status: await this.status(tenantId), pix: { qrCode: qr.encodedImage, copyPaste: qr.payload, amountCents: inv.amountCents, months } };
    } catch (e) {
      if (e instanceof AsaasError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  /** Dono: cartão em uma vez, digitado na nossa tela (os dados só passam para o Asaas, nunca são gravados). */
  async card(tenantId: string, userId: string, months: FreePlanMonths, input: LimitCardInput, remoteIp: string) {
    const t = await this.payable(tenantId);
    const inv = await this.charge(t, months, 'CREDIT_CARD');
    if (inv.status === 'PAID') return this.status(tenantId);
    await this.lock(inv.id);
    try {
      const client = this.client();
      // Clique repetido depois de uma resposta perdida: confere antes de cobrar de novo.
      let payment = await client.getPayment(inv.externalId!);
      if (!PAID_STATUSES.includes(payment.status)) {
        payment = await client.payWithCreditCard(inv.externalId!, {
          creditCard: input.card,
          creditCardHolderInfo: {
            name: t.legalName || t.name, email: input.email, cpfCnpj: t.cnpj!, postalCode: input.postalCode,
            addressNumber: input.addressNumber, mobilePhone: (t.phone ?? '').replace(/\D/g, ''),
          },
          remoteIp,
        });
      }
      if (PAID_STATUSES.includes(payment.status)) await this.billing.markPaid(inv.id);
      await this.audit.log({ tenantId, userId, action: 'free_plan.pay_card', entity: 'commission_invoice', entityId: inv.id, after: { months, amountCents: inv.amountCents, status: payment.status } });
    } catch (e) {
      if (e instanceof AsaasError) throw new BadRequestException(e.message);
      throw e;
    } finally {
      await this.unlock(inv.id);
    }
    return this.status(tenantId);
  }

  /** A tela confere sozinha se o pagamento já caiu (caso o aviso do Asaas atrase). */
  async refresh(tenantId: string) {
    const inv = await this.openInvoice(tenantId);
    const client = this.billing.client();
    if (inv?.externalId && client) {
      const p = await client.getPayment(inv.externalId).catch(() => null);
      if (p && PAID_STATUSES.includes(p.status)) await this.billing.markPaid(inv.id);
    }
    return this.status(tenantId);
  }

  // ---------- Rotina ----------

  /** Cobra quem chegou no limite, confere pagamentos e cancela cobrança que deixou de ser necessária. */
  async tickAll() {
    if (this.running) return;
    this.running = true;
    try {
      const free = await this.prisma.tenant.findMany({
        where: { status: 'ACTIVE', plan: { freeOrdersPerMonth: { gt: 0 }, overLimitCents: { gt: 0 } } },
        select: { id: true },
      });
      const open = await this.prisma.commissionInvoice.findMany({ where: { kind: 'FREE_LIMIT', status: 'OPEN' }, select: { tenantId: true } });
      for (const id of new Set([...free, ...open.map((i) => ({ id: i.tenantId }))].map((t) => t.id))) {
        await this.tick(id).catch((e) => this.log.warn(`Limite do grátis (${id}): ${e instanceof Error ? e.message : e}`));
      }
    } finally {
      this.running = false;
    }
  }

  async tick(tenantId: string) {
    const s = await this.refresh(tenantId);
    if (s?.state === 'LIMIT') {
      if (s.charge?.issued) return;
      const t = await this.freeTenant(tenantId);
      if (t) await this.charge(t, s.charge?.months ?? 1, s.charge?.method ?? 'PIX');
      return;
    }
    const inv = await this.openInvoice(tenantId);
    // Mudou de plano ou virou o mês sem pagar: a cobrança antiga sai. Quem gerou antes do limite, neste mês, continua com ela.
    if (inv && (!s || s.state === 'COVERED' || inv.month !== brazilMonth())) await this.drop(inv);
  }

  private async drop(inv: CommissionInvoice) {
    await this.lock(inv.id);
    try {
      if (inv.externalId && (await this.discard(this.client(), inv)) === 'PAID') return;
      await this.billing.cancel(inv.id, null);
    } finally {
      await this.unlock(inv.id);
    }
  }
}
