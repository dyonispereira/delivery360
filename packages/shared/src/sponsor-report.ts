import { formatBRL } from './orders';

/**
 * Patrocínio nos banners da rede: uma empresa de OUTRO ramo (academia, loja, oficina, farmácia...) paga a
 * Restora360 para aparecer nos banners das lojas. Só o admin vende. Nunca do ramo alimentício, para não
 * concorrer com os restaurantes (regra do Dyonis, 21/12/2026). O relatório mostra o que ele ganhou (vistas, toques,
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
  /** Valor que o patrocinador paga pelo período da campanha. */
  feeCents: number;
  stores: number;
}

export interface SponsorResult extends SponsorStats {
  /** Toques ÷ vistas (pontos-base). */
  ctrBps: number;
  /** Pedidos ÷ toques (pontos-base). */
  conversionBps: number;
  /** Patrocínio ÷ pedidos (quanto o patrocinador pagou por pedido). */
  feePerOrderCents: number;
  /** Patrocínio ÷ mil vistas (CPM). */
  cpmCents: number;
  /** Patrocínio menos o desconto que a Restora360 bancou. */
  netCents: number;
}

/**
 * Palavras do ramo alimentício: patrocinador com uma delas no ramo ou no nome é recusado.
 * Terminada em * vale como começo de palavra (pizz* pega pizzaria); sem * só a palavra inteira (bar não pega barbearia).
 */
export const SPONSOR_FOOD_WORDS = [
  'aliment*', 'comida*', 'restaurant*', 'lanch*', 'pizz*', 'hamburg*', 'burger*', 'delivery', 'food', 'padari*', 'confeitari*',
  'doceria*', 'doce', 'doces', 'bolo', 'bolos', 'sorvet*', 'acai', 'acougue*', 'hortifrut*', 'mercado', 'mercados', 'supermercad*',
  'atacad*', 'distribuidor*', 'bebida*', 'cervej*', 'refrigerant*', 'suco*', 'cafe', 'cafes', 'cafeteri*', 'bar', 'bares',
  'chop*', 'espetinh*', 'churrasc*', 'sushi*', 'pastel*', 'pasteis', 'salgad*', 'marmit*', 'cozinha*', 'frigorific*', 'laticini*',
  'embalage*', 'insumo*', 'agua mineral',
];

const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Motivo para recusar o patrocinador (ramo vazio ou alimentício) ou null se pode. */
export function sponsorProblem(name: string, segment: string | null | undefined): string | null {
  if (!segment?.trim()) return 'Informe o ramo do patrocinador (ex.: academia, loja de celular, oficina).';
  const text = ` ${plain(`${name} ${segment}`).replace(/[^a-z0-9]+/g, ' ')} `;
  const hit = SPONSOR_FOOD_WORDS.some((w) => (w.endsWith('*') ? text.includes(` ${w.slice(0, -1)}`) : text.includes(` ${w} `)));
  return hit ? 'Patrocinador do ramo alimentício não pode: ele concorre com os restaurantes. Venda para outros ramos (academia, loja, oficina, farmácia...).' : null;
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

/** Relatório pronto para mandar ao patrocinador no WhatsApp (negrito do WhatsApp, tópicos curtos). */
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
