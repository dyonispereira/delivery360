import { Injectable } from '@nestjs/common';
import {
  DEFAULT_TIMEZONE,
  IFOOD_DEFAULT_COMMISSION_BPS,
  IFOOD_DEFAULT_PAYMENT_FEE_BPS,
  ifoodRatesLabel,
  ifoodSavings,
  monthLabel,
  monthOf,
  monthRange,
  shiftMonth,
  type IfoodRates,
} from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { CommissionService } from '../payments/commission.service';

/** Contador "você deixou de pagar ao iFood" da Home. Mês em Brasília, como os relatórios. */
@Injectable()
export class IfoodSavingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly commission: CommissionService,
  ) {}

  async summary(tenantId: string, now = new Date()) {
    const setting = await this.prisma.channelSetting.findUnique({
      where: { tenantId_channel: { tenantId, channel: 'IFOOD' } },
      select: { commissionBps: true, paymentFeeBps: true },
    });
    // Loja que preencheu a comissão do iFood em Canais de venda usa a dela; senão, o plano mais barato do iFood.
    const fromSettings = !!setting && setting.commissionBps > 0;
    const rates: IfoodRates = fromSettings
      ? { commissionBps: setting.commissionBps, paymentFeeBps: setting.paymentFeeBps }
      : { commissionBps: IFOOD_DEFAULT_COMMISSION_BPS, paymentFeeBps: IFOOD_DEFAULT_PAYMENT_FEE_BPS };
    const restora = await this.commission.rateFor(tenantId);
    const month = monthOf(now, DEFAULT_TIMEZONE);
    const [current, previous] = await Promise.all([this.month(tenantId, month, rates, restora), this.month(tenantId, shiftMonth(month, -1), rates, restora)]);
    return { rates: { ...rates, label: ifoodRatesLabel(rates), fromSettings }, current, previous };
  }

  private async month(tenantId: string, month: string, rates: IfoodRates, restora: { bps: number; fixedCents: number }) {
    const { from, to } = monthRange(month, DEFAULT_TIMEZONE);
    const orders = await this.prisma.order.findMany({
      where: { tenantId, channel: 'LOJA', type: { in: ['DELIVERY', 'PICKUP'] }, status: { not: 'CANCELLED' }, createdAt: { gte: from, lt: to } },
      select: { type: true, channel: true, status: true, totemId: true, subtotalCents: true, discountCents: true, totalCents: true, paymentMethod: true },
    });
    const r = ifoodSavings(
      orders.map((o) => ({ ...o, fromTotem: o.totemId != null })),
      rates,
      restora,
    );
    return { month, label: monthLabel(month), ...r };
  }
}
