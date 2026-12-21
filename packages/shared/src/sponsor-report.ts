import { formatBRL } from './orders';

/**
 * Patrocínio de fornecedor nos banners da rede: o fornecedor (bebida, insumo, embalagem...) paga a
 * Restora360 para aparecer nos banners das lojas. O relatório mostra o que ele ganhou (vistas, toques,
 * pedidos, vendas) e o que sobrou para a Restora360 (patrocínio menos a parte do desconto que bancamos).
 */
export interface SponsorStats {
  views: number;
  clicks: number;
  /** Pedidos com o cupom da campanha (sem cancelado nem aguardando pagamento). */
  orders: number;
  salesCents: number;
  discountGivenCents: number;
  /** Parte do desconto bancada pela Restora360 (que o patrocínio cobre). */
  platformCostCents: number;
  /** Valor que o fornecedor paga pelo período da campanha. */
  feeCents: number;
  stores: number;
}

export interface SponsorResult extends SponsorStats {
  /** Toques ÷ vistas (pontos-base). */
  ctrBps: number;
  /** Pedidos ÷ toques (pontos-base). */
  conversionBps: number;
  /** Patrocínio ÷ pedidos (quanto o fornecedor pagou por pedido). */
  feePerOrderCents: number;
  /** Patrocínio ÷ mil vistas (CPM). */
  cpmCents: number;
  /** Patrocínio menos o desconto que a Restora360 bancou. */
  netCents: number;
}

const ratio = (a: number, b: number) => (b > 0 ? Math.round((a * 10_000) / b) : 0);

export function sponsorResult(s: SponsorStats): SponsorResult {
  return {
    ...s,
    ctrBps: ratio(s.clicks, s.views),
    conversionBps: ratio(s.orders, s.clicks),
    feePerOrderCents: s.orders > 0 ? Math.round(s.feeCents / s.orders) : 0,
    cpmCents: s.views > 0 ? Math.round((s.feeCents * 1000) / s.views) : 0,
    netCents: s.feeCents - s.platformCostCents,
  };
}

const pct = (bps: number) => `${(bps / 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
const n = (v: number) => v.toLocaleString('pt-BR');

/** Relatório pronto para mandar ao fornecedor no WhatsApp (negrito do WhatsApp, tópicos curtos). */
export function sponsorReportText(c: { title: string; sponsorName: string; couponCode?: string | null; period: string }, r: SponsorResult): string {
  const lines = [
    `*Restora360 · Relatório do patrocínio*`,
    `*${c.sponsorName}* · campanha "${c.title}"`,
    `Período: ${c.period}`,
    '',
    `*Alcance*`,
    `• ${n(r.views)} vezes que o banner apareceu, em ${n(r.stores)} ${r.stores === 1 ? 'loja' : 'lojas'}`,
    `• ${n(r.clicks)} toques no banner (${pct(r.ctrBps)} de quem viu)`,
  ];
  if (c.couponCode) {
    lines.push(
      '',
      `*Vendas com o cupom ${c.couponCode}*`,
      `• ${n(r.orders)} pedidos${r.clicks > 0 ? ` (${pct(r.conversionBps)} de quem tocou)` : ''}`,
      `• ${formatBRL(r.salesCents)} vendidos`,
      `• ${formatBRL(r.discountGivenCents)} de desconto para o cliente`,
    );
  }
  if (r.feeCents > 0) {
    lines.push('', `*Investimento*`, `• ${formatBRL(r.feeCents)} no período`);
    if (r.views >= 1000) lines.push(`• ${formatBRL(r.cpmCents)} a cada mil vistas`);
    if (r.orders > 0) lines.push(`• ${formatBRL(r.feePerOrderCents)} por pedido`);
  }
  return lines.join('\n');
}
