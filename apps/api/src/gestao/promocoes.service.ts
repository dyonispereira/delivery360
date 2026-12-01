import { BadRequestException, Injectable } from '@nestjs/common';
import {
  CHANNEL_LABELS,
  comboMinCost,
  orderItemsResult,
  paymentFeeBps,
  SALES_CHANNELS,
  unitCost,
  type CostItem,
  type SalesChannel,
} from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { GestaoSyncService } from './gestao-sync.service';
import { brtRange } from './indicators';

/** Pedidos que não contam como venda: cancelado e "aguardando pagamento". */
const NOT_SALE = ['CANCELLED', 'AWAITING_PAYMENT'] as const;

interface LossRow {
  channel: SalesChannel;
  productId: string | null;
  name: string;
  isCombo: boolean;
  /** Unidades vendidas com prejuízo. */
  quantity: number;
  /** Unidades vendidas no total (com e sem prejuízo) neste canal. */
  soldQuantity: number;
  grossCents: number;
  discountCents: number;
  deductionsCents: number;
  costCents: number;
  /** Soma das perdas (negativo). */
  lossCents: number;
}

/**
 * Promoções nos apps: alerta de vendas abaixo do custo e base do simulador.
 * Só lê pedidos, ficha técnica e taxas; a conta é a mesma da DRE (regra pura em `@delivery360/shared/promo-loss`).
 */
@Injectable()
export class PromocoesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sync: GestaoSyncService,
  ) {}

  /** Itens vendidos com prejuízo no período, por canal e por produto. */
  async loss(tenantId: string, from: string, to: string) {
    if (from > to) throw new BadRequestException('A data inicial é depois da final.');
    const { start, end } = brtRange(from, to);
    const [orders, rates, settings] = await Promise.all([
      this.prisma.order.findMany({
        where: { tenantId, status: { notIn: [...NOT_SALE] }, createdAt: { gte: start, lt: end } },
        select: {
          id: true,
          channel: true,
          paymentMethod: true,
          subtotalCents: true,
          deliveryFeeCents: true,
          totalCents: true,
          couponPlatformCents: true,
          platformDiscountCents: true,
          channelLink: { select: { externalAmounts: true } },
          items: { select: { productId: true, name: true, quantity: true, totalCents: true, unitCostCents: true } },
        },
      }),
      this.sync.rates(this.prisma, tenantId),
      this.prisma.channelSetting.findMany({ where: { tenantId } }),
    ]);

    const combos = new Set(
      (await this.prisma.product.findMany({ where: { tenantId, isCombo: true }, select: { id: true } })).map((p) => p.id),
    );
    const rows = new Map<string, LossRow>();
    const sold = new Map<string, number>();
    const ordersWithLoss = new Map<SalesChannel, Set<string>>();
    let unknownCost = 0;
    for (const o of orders) {
      const channel = o.channel;
      const cfg = settings.find((s) => s.channel === channel);
      const app = channel !== 'LOJA';
      const inApp = o.paymentMethod === 'APP_ONLINE';
      const informed = (o.channelLink?.externalAmounts ?? {}) as { commissionCents?: number; paymentFeeCents?: number; ifoodDiscountCents?: number };
      // Mesma conta do lançamento automático (gestao-sync): comissão, taxa e imposto sobre o que o cliente pagou.
      const commissionCents = !app
        ? 0
        : typeof informed.commissionCents === 'number'
          ? informed.commissionCents
          : Math.round((o.totalCents * (cfg?.commissionBps ?? 0)) / 10_000);
      const feeBps = inApp ? (cfg?.paymentFeeBps ?? 0) : paymentFeeBps(rates, o.paymentMethod);
      const feeCents = inApp && typeof informed.paymentFeeCents === 'number' ? informed.paymentFeeCents : Math.round((o.totalCents * feeBps) / 10_000);
      const taxCents = Math.round((o.totalCents * rates.salesTaxBps) / 10_000);
      // Desconto de qualquer tipo = o que faltou entre itens + entrega e o total cobrado.
      const discountCents = Math.max(0, o.subtotalCents + o.deliveryFeeCents - o.totalCents);
      // Parte do desconto que volta ao restaurante: bancada pelo app ou pela Restora360.
      const subsidyCents = app ? Math.max(0, Number(informed.ifoodDiscountCents ?? 0)) : o.couponPlatformCents + o.platformDiscountCents;
      const results = orderItemsResult({ items: o.items, discountCents, subsidyCents, commissionCents, feeCents, taxCents });
      o.items.forEach((item, k) => {
        const key = `${channel}|${item.productId ?? item.name}`;
        sold.set(key, (sold.get(key) ?? 0) + item.quantity);
        const r = results[k];
        if (r.unknownCost) {
          unknownCost += item.quantity;
          return;
        }
        if (r.profitCents >= 0) return;
        const row = rows.get(key) ?? {
          channel,
          productId: item.productId,
          name: item.name,
          isCombo: !!item.productId && combos.has(item.productId),
          quantity: 0,
          soldQuantity: 0,
          grossCents: 0,
          discountCents: 0,
          deductionsCents: 0,
          costCents: 0,
          lossCents: 0,
        };
        row.quantity += item.quantity;
        row.grossCents += r.grossCents;
        row.discountCents += r.discountCents;
        row.deductionsCents += r.deductionsCents;
        row.costCents += r.costCents;
        row.lossCents += r.profitCents;
        rows.set(key, row);
        const set = ordersWithLoss.get(channel) ?? new Set<string>();
        set.add(o.id);
        ordersWithLoss.set(channel, set);
      });
    }
    const list = [...rows.entries()].map(([key, r]) => ({ ...r, soldQuantity: sold.get(key) ?? r.quantity })).sort((a, b) => a.lossCents - b.lossCents);
    const channels = SALES_CHANNELS.map((channel) => {
      const mine = list.filter((r) => r.channel === channel);
      return {
        channel,
        label: CHANNEL_LABELS[channel],
        orders: ordersWithLoss.get(channel)?.size ?? 0,
        quantity: mine.reduce((s, r) => s + r.quantity, 0),
        lossCents: mine.reduce((s, r) => s + r.lossCents, 0),
      };
    }).filter((c) => c.quantity > 0);
    return {
      from,
      to,
      totalLossCents: list.reduce((s, r) => s + r.lossCents, 0),
      quantity: list.reduce((s, r) => s + r.quantity, 0),
      channels,
      rows: list,
      /** Unidades vendidas sem ficha técnica: ficam de fora do alerta. */
      unknownCost,
    };
  }

  /** O que o simulador precisa: produtos com preço por canal e custo, taxas dos apps e imposto. */
  async simulatorBase(tenantId: string) {
    const [products, rates, settings] = await Promise.all([
      this.prisma.product.findMany({
        where: { tenantId },
        orderBy: [{ isCombo: 'desc' }, { name: 'asc' }],
        select: {
          id: true,
          name: true,
          isCombo: true,
          priceCents: true,
          channelPrices: true,
          costItems: true,
          optionGroups: {
            select: {
              minSelect: true,
              options: { select: { costCents: true, linkedProduct: { select: { costItems: true } } } },
            },
          },
        },
      }),
      this.sync.rates(this.prisma, tenantId),
      this.prisma.channelSetting.findMany({ where: { tenantId } }),
    ]);
    return {
      salesTaxBps: rates.salesTaxBps,
      targetMarginBps: rates.targetMarginBps,
      channels: settings
        .filter((s) => s.channel !== 'LOJA')
        .map((s) => ({ channel: s.channel, label: CHANNEL_LABELS[s.channel], active: s.active, commissionBps: s.commissionBps, paymentFeeBps: s.paymentFeeBps })),
      products: products.map((p) => {
        // Combo: soma o custo das opções mais baratas de cada etapa obrigatória (estimativa; o dono pode ajustar).
        const linked = (o: { costCents: number; linkedProduct: { costItems: unknown } | null }) => ({
          costCents: o.costCents,
          linkedCostItems: (o.linkedProduct?.costItems ?? null) as CostItem[] | null,
        });
        const costCents =
          unitCost((p.costItems as unknown as CostItem[]) ?? []) +
          (p.isCombo ? comboMinCost(p.optionGroups.map((g) => ({ minSelect: g.minSelect, options: g.options.map(linked) }))) : 0);
        return { id: p.id, name: p.name, isCombo: p.isCombo, priceCents: p.priceCents, channelPrices: (p.channelPrices ?? {}) as Partial<Record<SalesChannel, number>>, costCents };
      }),
    };
  }
}
