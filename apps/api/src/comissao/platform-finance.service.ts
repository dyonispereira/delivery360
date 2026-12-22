import { BadRequestException, Injectable } from '@nestjs/common';
import { commissionLabel, type CommissionRate } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { daysLate, ONLINE_PROVIDERS } from './billing-rules';
import { addOrder, bucketMode, bucketOf, buckets, emptyFinance, monthsIn, sumFinance, type TenantFinance } from './platform-report';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Início do dia em Brasília (UTC−3 fixo). */
const startOfDay = (day: string) => new Date(`${day}T03:00:00.000Z`);

interface InvoiceTotals {
  count: number;
  amountCents: number;
  paidCents: number;
  openCents: number;
  overdueCents: number;
}
const emptyInvoices = (): InvoiceTotals => ({ count: 0, amountCents: 0, paidCents: 0, openCents: 0, overdueCents: 0 });

/**
 * Relatório financeiro da plataforma (só super admin): faturamento de cada restaurante,
 * comissão da Restora360 (split + fatura mensal) e situação das faturas, por período.
 * Pedidos cancelados ou esperando pagamento ficam fora.
 */
@Injectable()
export class PlatformFinanceService {
  constructor(private readonly prisma: PrismaService) {}

  async report(from: string, to: string) {
    if (!DAY_RE.test(from) || !DAY_RE.test(to)) throw new BadRequestException('Informe as datas no formato AAAA-MM-DD.');
    if (from > to) throw new BadRequestException('A data inicial é depois da final.');
    const [tenants, settings, orders, invoices] = await Promise.all([
      this.prisma.tenant.findMany({
        select: {
          id: true,
          name: true,
          status: true,
          commissionBps: true,
          commissionFixedCents: true,
          plan: { select: { name: true, commissionBps: true, commissionFixedCents: true } },
          paymentAccount: { select: { sandbox: true, provider: true } },
        },
        orderBy: { name: 'asc' },
      }),
      this.prisma.platformSettings.findUnique({ where: { id: 'default' } }),
      this.prisma.order.findMany({
        where: {
          createdAt: { gte: startOfDay(from), lt: new Date(startOfDay(to).getTime() + 86_400_000) },
          status: { notIn: ['CANCELLED', 'AWAITING_PAYMENT'] },
        },
        select: {
          tenantId: true,
          createdAt: true,
          channel: true,
          totalCents: true,
          platformFeeCents: true,
          offlineCommissionCents: true,
          commissionInvoiceId: true,
          payments: { where: { status: 'PAID', provider: { in: ONLINE_PROVIDERS } }, select: { id: true }, take: 1 },
        },
      }),
      this.prisma.commissionInvoice.findMany({
        where: { month: { in: monthsIn(from, to) }, status: { not: 'CANCELLED' } },
        select: { tenantId: true, month: true, status: true, dueDate: true, amountCents: true },
      }),
    ]);

    const defaults: CommissionRate = { bps: settings?.commissionBps ?? 0, fixedCents: settings?.commissionFixedCents ?? 0 };
    // Mesma ordem do CommissionService.rateFor: própria do restaurante → do plano → padrão da rede.
    const rates = new Map<string, CommissionRate & { custom: boolean; planRate: string | null }>();
    for (const t of tenants) {
      const custom = t.commissionBps != null || t.commissionFixedCents != null;
      const plan = t.plan && (t.plan.commissionBps != null || t.plan.commissionFixedCents != null) ? t.plan : null;
      rates.set(
        t.id,
        custom
          ? { bps: t.commissionBps ?? 0, fixedCents: t.commissionFixedCents ?? 0, custom, planRate: null }
          : plan
            ? { bps: plan.commissionBps ?? 0, fixedCents: plan.commissionFixedCents ?? 0, custom, planRate: plan.name }
            : { ...defaults, custom, planRate: null },
      );
    }

    const by = bucketMode(from, to);
    const keys = buckets(from, to, by);
    const perTenant = new Map<string, TenantFinance>(tenants.map((t) => [t.id, emptyFinance()]));
    const perBucket = new Map<string, TenantFinance>(keys.map((k) => [k, emptyFinance()]));
    for (const o of orders) {
      const rate = rates.get(o.tenantId) ?? { ...defaults, custom: false, planRate: null };
      const row = { ...o, invoiced: !!o.commissionInvoiceId, paidOnline: o.payments.length > 0 };
      addOrder(perTenant.get(o.tenantId) ?? emptyFinance(), row, rate);
      const b = perBucket.get(bucketOf(o.createdAt, by));
      if (b) addOrder(b, row, rate);
    }

    const invByTenant = new Map<string, InvoiceTotals>();
    const invTotals = emptyInvoices();
    for (const inv of invoices) {
      const acc = invByTenant.get(inv.tenantId) ?? emptyInvoices();
      invByTenant.set(inv.tenantId, acc);
      for (const a of [acc, invTotals]) {
        a.count += 1;
        a.amountCents += inv.amountCents;
        if (inv.status === 'PAID') a.paidCents += inv.amountCents;
        else {
          a.openCents += inv.amountCents;
          if (daysLate(inv) > 0) a.overdueCents += inv.amountCents;
        }
      }
    }

    const rows = tenants.map((t) => {
      const rate = rates.get(t.id)!;
      return {
        tenantId: t.id,
        name: t.name,
        status: t.status,
        asaasConnected: !!t.paymentAccount,
        paymentProvider: t.paymentAccount?.provider ?? null,
        sandbox: t.paymentAccount?.sandbox ?? false,
        custom: rate.custom,
        planRate: rate.planRate,
        bps: rate.bps,
        fixedCents: rate.fixedCents,
        label: commissionLabel(rate),
        ...perTenant.get(t.id)!,
        invoices: invByTenant.get(t.id) ?? emptyInvoices(),
      };
    });
    const totals = sumFinance(rows);
    return {
      from,
      to,
      by,
      rows,
      totals: { ...totals, invoices: invTotals },
      series: keys.map((k) => {
        const b = perBucket.get(k)!;
        return { key: k, revenueCents: b.revenueCents, splitCents: b.splitCents, invoiceCents: b.invoicedCents + b.toInvoiceCents, commissionCents: b.commissionCents };
      }),
    };
  }
}
