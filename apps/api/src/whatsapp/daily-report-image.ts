import { Resvg } from '@resvg/resvg-js';
import { brandLogoSvg } from '../brand-logo';
import { formatBRL } from '@delivery360/shared';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

// Fonte própria: o servidor do Render pode não ter fontes instaladas (texto sumiria do PNG).
const FONT_DIR = join(__dirname, '..', '..', 'assets', 'fonts');
const FONTS = ['Inter-Regular.otf', 'Inter-Bold.otf'].map((f) => join(FONT_DIR, f)).filter((f) => existsSync(f));

export interface DailyProduct {
  name: string;
  quantity: number;
  revenueCents: number;
}

interface DailyImage {
  store: string;
  date: string;
  revenueCents: number;
  orders: number;
  /** Entregas concluídas no dia (null = loja sem entrega). */
  deliveries?: number | null;
  netProfitCents: number;
  top: DailyProduct[];
  bottom: DailyProduct[];
}

export const escape = (text: string) => text.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]!);
export const text = (value: string, x: number, y: number, size: number, fill: string, weight = 400, anchor = 'start') =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" font-weight="${weight}" text-anchor="${anchor}">${escape(value)}</text>`;

export function fit(value: string, limit: number) {
  const chars = Array.from(value.replace(/[\x00-\x1f]/g, ' '));
  return chars.length > limit ? `${chars.slice(0, limit - 1).join('')}…` : chars.join('');
}

function table(title: string, products: DailyProduct[], top: number) {
  return `<rect x="42" y="${top}" width="816" height="532" rx="26" fill="#20202a"/>
    ${text(title, 68, top + 48, 31, '#fff', 700)}
    ${text('Produto', 68, top + 88, 22, '#b9b8c9')}
    ${text('Unid.', 618, top + 88, 22, '#b9b8c9', 400, 'end')}
    ${text('Faturamento', 827, top + 88, 22, '#b9b8c9', 400, 'end')}
    ${products.length ? products.map((p, i) => {
      const y = top + 123 + i * 41;
      return `<path d="M68 ${y - 23}H827" stroke="#363643"/>
        ${text(`${i + 1}. ${fit(p.name, 34)}`, 68, y, 23, '#fff')}
        ${text(p.quantity.toLocaleString('pt-BR'), 618, y, 23, '#fff', 700, 'end')}
        ${text(formatBRL(p.revenueCents), 827, y, 23, '#fff', 400, 'end')}`;
    }).join('') : text('Sem produtos no período', 68, top + 135, 24, '#b9b8c9')}`;
}

export function dailyReportPng(data: DailyImage) {
  const metrics: [string, string, string][] = [
    ['Faturamento', formatBRL(data.revenueCents), '#fff'],
    ['Vendas', data.orders.toLocaleString('pt-BR'), '#fff'],
    ...(data.deliveries != null ? [['Entregas', data.deliveries.toLocaleString('pt-BR'), '#fff'] as [string, string, string]] : []),
    ['Resultado DRE', formatBRL(data.netProfitCents), data.netProfitCents < 0 ? '#ffa1a5' : '#76edbe'],
  ];
  // 3 ou 4 cartões dividindo a largura (816 px úteis).
  const gap = 9;
  const w = Math.floor((816 - gap * (metrics.length - 1)) / metrics.length);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="1490" font-family="Inter, sans-serif">
    <defs><linearGradient id="brand"><stop stop-color="#ff731c"/><stop offset="1" stop-color="#ef3248"/></linearGradient></defs>
    <rect width="900" height="1490" fill="#14141b"/><rect width="900" height="10" fill="url(#brand)"/>
    ${brandLogoSvg(42, 22, 156)}
    ${text('Informe diário de vendas', 42, 118, 49, '#fff', 700)}
    ${text(`${fit(data.store, 33)}  ·  ${data.date.split('-').reverse().join('/')}`, 42, 161, 25, '#b9b8c9')}
    ${metrics.map(([label, value, color], i) => {
      const x = 42 + i * (w + gap);
      const size = metrics.length > 3 ? (value.length > 11 ? 21 : 27) : value.length > 14 ? 23 : 30;
      return `<rect x="${x}" y="190" width="${w}" height="106" rx="20" fill="#282834"/>
        ${text(label, x + 14, 227, 22, '#b9b8c9')}
        ${text(value, x + 14, 268, size, color, 700)}`;
    }).join('')}
    ${text(data.top[0] ? `Mais vendido: ${fit(data.top[0].name, 40)} · ${data.top[0].quantity} un.` : 'Nenhum produto vendido no dia', 42, 340, 23, '#ff9662', 700)}
    ${table('Top 10 mais vendidos', data.top, 366)}
    ${table('Top 10 menos vendidos', data.bottom, 915)}
    ${text('Resultado conforme DRE do período. Ranking por unidades.', 42, 1477, 19, '#b9b8c9')}
  </svg>`;
  return renderPng(svg);
}

/** SVG → PNG com a fonte embutida. */
export function renderPng(svg: string) {
  return new Resvg(svg, { font: { fontFiles: FONTS, loadSystemFonts: !FONTS.length, defaultFontFamily: 'Inter' } }).render().asPng();
}
