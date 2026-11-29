import { Injectable } from '@nestjs/common';
import { commissionCents, type CommissionRate } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';

/** Carteira (walletId) da Delivery360 no Asaas que recebe a comissão. Fica só em variável de ambiente. */
export const platformWalletId = (sandbox: boolean, env: Record<string, string | undefined> = process.env) =>
  (sandbox ? env.ASAAS_PLATFORM_WALLET_ID_SANDBOX : env.ASAAS_PLATFORM_WALLET_ID)?.trim() || null;

/**
 * Comissão da Delivery360 por venda online.
 * Padrão da rede (PlatformSettings) ou o valor próprio do restaurante (Tenant.commissionBps/commissionFixedCents).
 */
@Injectable()
export class CommissionService {
  constructor(private readonly prisma: PrismaService) {}

  async defaultRate(): Promise<CommissionRate> {
    const s = await this.prisma.platformSettings.findUnique({ where: { id: 'default' } });
    return { bps: s?.commissionBps ?? 0, fixedCents: s?.commissionFixedCents ?? 0 };
  }

  /** Taxa em vigor para o restaurante e se ela é própria (custom) ou a padrão. */
  async rateFor(tenantId: string): Promise<CommissionRate & { custom: boolean }> {
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { commissionBps: true, commissionFixedCents: true } });
    const custom = t?.commissionBps != null || t?.commissionFixedCents != null;
    if (custom) return { bps: t?.commissionBps ?? 0, fixedCents: t?.commissionFixedCents ?? 0, custom };
    return { ...(await this.defaultRate()), custom: false };
  }

  async feeFor(tenantId: string, totalCents: number) {
    return commissionCents(totalCents, await this.rateFor(tenantId));
  }
}
