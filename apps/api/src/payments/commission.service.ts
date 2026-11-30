import { Injectable } from '@nestjs/common';
import { commissionCents, type CommissionRate } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';

/** Carteira (walletId) da Restora360 no Asaas que recebe a comissão. Fica só em variável de ambiente. */
export const platformWalletId = (sandbox: boolean, env: Record<string, string | undefined> = process.env) =>
  (sandbox ? env.ASAAS_PLATFORM_WALLET_ID_SANDBOX : env.ASAAS_PLATFORM_WALLET_ID)?.trim() || null;

/**
 * Comissão da Restora360 por venda online.
 * Ordem: taxa própria do restaurante (Tenant.commissionBps/commissionFixedCents) → taxa do plano → padrão da rede (PlatformSettings).
 */
@Injectable()
export class CommissionService {
  constructor(private readonly prisma: PrismaService) {}

  async defaultRate(): Promise<CommissionRate> {
    const s = await this.prisma.platformSettings.findUnique({ where: { id: 'default' } });
    return { bps: s?.commissionBps ?? 0, fixedCents: s?.commissionFixedCents ?? 0 };
  }

  /** Taxa em vigor para o restaurante e de onde ela vem: própria (custom), do plano ou padrão da rede. */
  async rateFor(tenantId: string): Promise<CommissionRate & { custom: boolean; source: 'own' | 'plan' | 'default' }> {
    const t = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { commissionBps: true, commissionFixedCents: true, plan: { select: { commissionBps: true, commissionFixedCents: true } } },
    });
    const custom = t?.commissionBps != null || t?.commissionFixedCents != null;
    if (custom) return { bps: t?.commissionBps ?? 0, fixedCents: t?.commissionFixedCents ?? 0, custom, source: 'own' };
    const plan = t?.plan;
    if (plan && (plan.commissionBps != null || plan.commissionFixedCents != null)) {
      return { bps: plan.commissionBps ?? 0, fixedCents: plan.commissionFixedCents ?? 0, custom: false, source: 'plan' };
    }
    return { ...(await this.defaultRate()), custom: false, source: 'default' };
  }

  async feeFor(tenantId: string, totalCents: number) {
    return commissionCents(totalCents, await this.rateFor(tenantId));
  }
}
