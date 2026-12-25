import { BadRequestException, Injectable } from '@nestjs/common';
import { activePromoPrice, buildCmvPanel, comboMinCost, worstFeeBps, type CmvSale, type CostItem, type SalesChannel } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { GestaoService } from './gestao.service';

const day = (d: Date) => d.toISOString().slice(0, 10);

/** Período anterior: o mês passado inteiro quando começa no dia 1; senão, a mesma quantidade de dias. */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  const start = new Date(`${from}T00:00:00Z`);
  const end = new Date(start.getTime() - 86_400_000);
  if (from.endsWith('-01')) return { from: `${day(end).slice(0, 8)}01`, to: day(end) };
  const days = Math.round((new Date(`${to}T00:00:00Z`).getTime() - start.getTime()) / 86_400_000);
  return { from: day(new Date(end.getTime() - days * 86_400_000)), to: day(end) };
}

/** Painel de CMV por prato: vendas concluídas + ficha técnica e foto do cardápio. Só lê; a conta é de `shared/cmv-panel`. */
@Injectable()
export class CmvPanelService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gestao: GestaoService,
  ) {}

  async panel(tenantId: string, from: string, to: string, channel?: SalesChannel) {
    if (from > to) throw new BadRequestException('A data inicial é depois da final.');
    const previous = previousPeriod(from, to);
    const [sold, soldBefore, bpsOf, rates, products] = await Promise.all([
      this.gestao.soldItems(tenantId, from, to, channel),
      this.gestao.soldItems(tenantId, previous.from, previous.to, channel),
      this.gestao.variableBps(tenantId),
      this.gestao.settings(tenantId),
      this.prisma.product.findMany({
        where: { tenantId },
        orderBy: { name: 'asc' },
        select: {
          id: true,
          name: true,
          imageUrl: true,
          active: true,
          isCombo: true,
          priceCents: true,
          promoPriceCents: true,
          promoStartsAt: true,
          promoEndsAt: true,
          costItems: true,
          extraCostBps: true,
          category: { select: { name: true, active: true } },
          optionGroups: { select: { minSelect: true, options: { select: { costCents: true, linkedProduct: { select: { costItems: true } } } } } },
        },
      }),
    ]);
    const facts = (items: typeof sold): CmvSale[] =>
      items.map((i) => ({
        productId: i.productId,
        name: i.name,
        channel: i.order.channel,
        quantity: i.quantity,
        revenueCents: i.totalCents,
        unitCostCents: i.unitCostCents,
        variableCents: Math.round((i.totalCents * bpsOf(i.order.channel, i.order.paymentMethod)) / 10_000),
      }));
    const panel = buildCmvPanel({
      sales: facts(sold),
      previousSales: facts(soldBefore),
      limits: rates,
      targetMarginBps: rates.targetMarginBps,
      defaultVariableBps: rates.salesTaxBps + worstFeeBps(rates),
      products: products.map((p) => {
        const costItems = (p.costItems as unknown as CostItem[]) ?? [];
        // Combo: as escolhas mais baratas de cada etapa obrigatória (mesma estimativa do simulador de promoção).
        const choices = p.isCombo
          ? comboMinCost(
              p.optionGroups.map((g) => ({
                minSelect: g.minSelect,
                options: g.options.map((o) => ({ costCents: o.costCents, linkedCostItems: (o.linkedProduct?.costItems ?? null) as CostItem[] | null })),
              })),
            )
          : 0;
        return {
          id: p.id,
          name: p.name,
          category: p.category.name,
          imageUrl: p.imageUrl,
          active: p.active && p.category.active,
          priceCents: p.priceCents,
          promoPriceCents: activePromoPrice(p),
          extraCostBps: p.extraCostBps,
          costItems: [
            ...costItems.map(({ name, kind, costCents }) => ({ name, kind, costCents })),
            ...(choices > 0 ? [{ name: 'Itens do combo (escolhas mais baratas)', kind: 'PRODUCT' as const, costCents: choices }] : []),
          ],
        };
      }),
    });
    return { from, to, previous, ...panel };
  }
}
