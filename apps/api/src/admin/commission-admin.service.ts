import { BadRequestException, Injectable } from '@nestjs/common';
import { commissionLabel } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { CommissionService, platformWalletId } from '../payments/commission.service';
import type { AuthUser } from '../access/access.types';
import type { CommissionRateDto, TenantCommissionDto } from './commission.dto';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Início do dia em Brasília (UTC−3 fixo). */
const startOfDay = (day: string) => new Date(`${day}T03:00:00.000Z`);

/** Admin: comissão da Restora360 (padrão, por restaurante) e o relatório do que ela tem a receber. */
@Injectable()
export class CommissionAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly commission: CommissionService,
  ) {}

  async settings() {
    const rate = await this.commission.defaultRate();
    return {
      default: { ...rate, label: commissionLabel(rate) },
      // Sem a carteira no ambiente, o split não é enviado e nenhuma comissão é cobrada.
      wallet: { production: !!platformWalletId(false), sandbox: !!platformWalletId(true) },
    };
  }

  async setDefault(actor: AuthUser, dto: CommissionRateDto) {
    const before = await this.commission.defaultRate();
    const data = { commissionBps: dto.bps, commissionFixedCents: dto.fixedCents };
    await this.prisma.platformSettings.upsert({ where: { id: 'default' }, update: data, create: { id: 'default', ...data } });
    await this.audit.log({ userId: actor.id, action: 'commission.set_default', entity: 'platform_settings', entityId: 'default', before, after: dto });
    return this.settings();
  }

  async setTenant(actor: AuthUser, tenantId: string, dto: TenantCommissionDto) {
    const before = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { commissionBps: true, commissionFixedCents: true } });
    if (!dto.useDefault && (dto.bps == null || dto.fixedCents == null)) throw new BadRequestException('Informe o percentual e o valor fixo (use 0 para não cobrar).');
    const data = dto.useDefault ? { commissionBps: null, commissionFixedCents: null } : { commissionBps: dto.bps!, commissionFixedCents: dto.fixedCents! };
    await this.prisma.tenant.update({ where: { id: tenantId }, data });
    await this.audit.log({ tenantId, userId: actor.id, action: 'commission.set_tenant', entity: 'tenant', entityId: tenantId, before, after: data });
    const rate = await this.commission.rateFor(tenantId);
    return { ...rate, label: commissionLabel(rate) };
  }

  /**
   * Comissão por restaurante no período (dias em Brasília): vendas online pagas pelo Asaas e o que o split separou.
   * Pedidos cancelados ficam fora (o estorno no Asaas devolve o split).
   */
  async report(from: string, to: string) {
    if (!DAY_RE.test(from) || !DAY_RE.test(to)) throw new BadRequestException('Informe as datas no formato AAAA-MM-DD.');
    if (from > to) throw new BadRequestException('A data inicial é depois da final.');
    const [tenants, defaults, orders] = await Promise.all([
      this.prisma.tenant.findMany({
        select: {
          id: true,
          name: true,
          status: true,
          commissionBps: true,
          commissionFixedCents: true,
          plan: { select: { name: true, commissionBps: true, commissionFixedCents: true } },
          paymentAccount: { select: { sandbox: true } },
        },
        orderBy: { name: 'asc' },
      }),
      this.commission.defaultRate(),
      this.prisma.order.groupBy({
        by: ['tenantId'],
        where: {
          createdAt: { gte: startOfDay(from), lt: new Date(startOfDay(to).getTime() + 86_400_000) },
          status: { notIn: ['CANCELLED', 'AWAITING_PAYMENT'] },
          payments: { some: { status: 'PAID', provider: { in: ['asaas', 'fake'] } } },
        },
        _count: { _all: true },
        _sum: { totalCents: true, platformFeeCents: true },
      }),
    ]);
    const rows = tenants.map((t) => {
      // Mesma ordem do CommissionService.rateFor: própria → plano → padrão da rede.
      const custom = t.commissionBps != null || t.commissionFixedCents != null;
      const fromPlan = !custom && !!t.plan && (t.plan.commissionBps != null || t.plan.commissionFixedCents != null);
      const rate = custom
        ? { bps: t.commissionBps ?? 0, fixedCents: t.commissionFixedCents ?? 0 }
        : fromPlan
          ? { bps: t.plan!.commissionBps ?? 0, fixedCents: t.plan!.commissionFixedCents ?? 0 }
          : defaults;
      const g = orders.find((o) => o.tenantId === t.id);
      return {
        tenantId: t.id,
        name: t.name,
        status: t.status,
        asaasConnected: !!t.paymentAccount,
        sandbox: t.paymentAccount?.sandbox ?? false,
        custom,
        planRate: fromPlan ? t.plan!.name : null,
        ...rate,
        label: commissionLabel(rate),
        orders: g?._count._all ?? 0,
        salesCents: g?._sum.totalCents ?? 0,
        commissionCents: g?._sum.platformFeeCents ?? 0,
      };
    });
    const sum = (k: 'orders' | 'salesCents' | 'commissionCents') => rows.reduce((s, r) => s + r[k], 0);
    return { from, to, rows, totals: { orders: sum('orders'), salesCents: sum('salesCents'), commissionCents: sum('commissionCents') } };
  }
}
