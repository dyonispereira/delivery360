import { BRAND_SIGNATURE, PROFIT_MENU, type CardTone, type ProfitCard } from '@delivery360/shared';
import sharp from 'sharp';
import { escape, renderPng } from './daily-report-image';

/**
 * Imagens do Gerente de lucro no WhatsApp: o menu do dia e o resumo de cada opção.
 * Cabeçalho escuro com a marca Restora360 à esquerda e a logo do restaurante à direita; corpo claro em cartões.
 */
const W = 1080;
const PAD = 56;
const INNER = W - PAD * 2;

const INK = '#1b1411';
const MUTED = '#6b6059';
const LINE = '#eae3dc';
const SURFACE = '#ffffff';
const PAGE = '#f7f2ec';
const BAR = '#f2581d';
const TRACK = '#f4efea';
const TONE: Record<CardTone, string> = { good: '#16653d', bad: '#c71f27', warn: '#8a5606' };
const TONE_DARK: Record<CardTone, string> = { good: '#7fc49a', bad: '#f39590', warn: '#ffcc57' };

/** A fonte embutida não tem emoji: sem isto, o nome do produto sairia com quadradinhos. */
const clean = (s: string) =>
  s.replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{1f1e6}-\u{1f1ff}\ufe0f\u200d\u20e3]/gu, '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/ {2,}/g, ' ').trim();

/** Largura aproximada do texto na Inter (o desenho é SVG puro, sem medidor de texto). */
function textWidth(s: string, size: number, bold: boolean) {
  let w = 0;
  for (const c of s) {
    if (/[ilIj.,:;'|!·]/.test(c)) w += 0.29;
    else if (/[ \u00a0frt()\-/]/.test(c)) w += 0.38;
    else if (/[mwMW%]/.test(c)) w += 0.9;
    else if (/[A-ZÀ-Ý0-9$+−–]/.test(c)) w += 0.67;
    else w += 0.58;
  }
  return w * size * (bold ? 1.05 : 1);
}

function truncate(raw: string, size: number, bold: boolean, max: number) {
  const s = clean(raw);
  if (textWidth(s, size, bold) <= max) return s;
  const chars = Array.from(s);
  while (chars.length > 1 && textWidth(`${chars.join('')}…`, size, bold) > max) chars.pop();
  return `${chars.join('').trimEnd()}…`;
}

function wrap(raw: string, size: number, max: number, lines = 3) {
  const out: string[] = [];
  let cur = '';
  for (const word of clean(raw).split(' ')) {
    const next = cur ? `${cur} ${word}` : word;
    if (cur && textWidth(next, size, false) > max) {
      out.push(cur);
      cur = word;
    } else cur = next;
  }
  if (cur) out.push(cur);
  const kept = out.slice(0, lines);
  if (out.length > lines) kept[lines - 1] = `${kept[lines - 1]}…`;
  return kept.map((l) => truncate(l, size, false, max));
}

/** Diminui a letra até caber; no limite, corta com reticências. */
function shrink(raw: string, size: number, min: number, bold: boolean, max: number) {
  const s = clean(raw);
  let n = size;
  while (n > min && textWidth(s, n, bold) > max) n -= 2;
  return { size: n, text: truncate(s, n, bold, max) };
}

interface TextOpts { bold?: boolean; anchor?: 'start' | 'middle' | 'end'; spacing?: number }
const t = (value: string, x: number, y: number, size: number, fill: string, o: TextOpts = {}) =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" font-weight="${o.bold ? 700 : 400}" text-anchor="${o.anchor ?? 'start'}"${o.spacing ? ` letter-spacing="${o.spacing}"` : ''}>${escape(value)}</text>`;

const DEFS = `<defs>
  <linearGradient id="fire" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#ffb81c"/><stop offset=".45" stop-color="#ff7a1a"/><stop offset="1" stop-color="#e5252a"/></linearGradient>
  <linearGradient id="fireLine"><stop stop-color="#ffb81c"/><stop offset=".45" stop-color="#ff7a1a"/><stop offset="1" stop-color="#e5252a"/></linearGradient>
  <radialGradient id="night" cx="0" cy="0" r="1.15"><stop stop-color="#4a2410"/><stop offset=".5" stop-color="#1f1612"/><stop offset="1" stop-color="#120d0b"/></radialGradient>
  <clipPath id="logo"><circle cx="${W - PAD - 64}" cy="116" r="60"/></clipPath>
</defs>`;

/** Marca Restora360 (mesma chama de components/icons.tsx) e nome. */
const BRAND = `<rect x="${PAD}" y="80" width="72" height="72" rx="20" fill="url(#fire)"/>
  <g transform="translate(${PAD + 13} 93) scale(1.92)">
    <path fill="#fff" d="M12 22c-4.2 0-7.5-2.9-7.5-7 0-3.4 2.3-5.6 4-7.2.2 2 1.3 3.2 2.4 3.8C11 8.2 12.3 5 15.5 2.8c-.4 3.4 3.8 5.9 4.2 9.6.6 5-2.9 9.6-7.7 9.6z"/>
    <path fill="#14110f" opacity=".35" d="M12 22c-1.9 0-3.3-1.3-3.3-3.2 0-1.6 1-2.7 2.1-3.7.2 1 .8 1.6 1.6 1.6.3-1.1.8-2.1 1.6-2.7.4 1.3 1.1 2.2 1.1 3.8 0 2.4-1.4 4.2-3.1 4.2z"/>
  </g>
  <text x="${PAD + 92}" y="130" font-size="38" font-weight="700" fill="#fff">Restora<tspan fill="#ff8a3d">360</tspan></text>`;

const initials = (store: string) => {
  const words = clean(store).split(' ').filter((w) => /^[\p{L}\d]/u.test(w));
  return ((words[0]?.[0] ?? 'R') + (words[1]?.[0] ?? '')).toUpperCase();
};

function storeLogo(store: string, logo: Buffer | null) {
  const cx = W - PAD - 64;
  return `<circle cx="${cx}" cy="116" r="64" fill="url(#fire)"/><circle cx="${cx}" cy="116" r="60" fill="#fff"/>${
    logo
      ? `<image x="${cx - 60}" y="56" width="120" height="120" clip-path="url(#logo)" preserveAspectRatio="xMidYMid slice" href="data:image/png;base64,${logo.toString('base64')}"/>`
      : t(initials(store), cx, 133, 46, '#cc4007', { bold: true, anchor: 'middle' })
  }`;
}

function header(height: number, store: string, logo: Buffer | null) {
  return `<rect width="${W}" height="${height}" fill="url(#night)"/><rect width="${W}" height="8" fill="url(#fireLine)"/>${BRAND}${storeLogo(store, logo)}`;
}

const footer = (y: number, at: string) =>
  `<rect x="${PAD}" y="${y}" width="${INNER}" height="2" fill="${LINE}"/>${t(BRAND_SIGNATURE, PAD, y + 44, 24, MUTED)}${t(at, W - PAD, y + 44, 24, MUTED, { anchor: 'end' })}`;

const page = (height: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" font-family="Inter, sans-serif">${DEFS}<rect width="${W}" height="${height}" fill="${PAGE}"/>${body}</svg>`;

/** SVG → JPG (o WhatsApp mostra na conversa sem precisar abrir). */
async function jpg(svg: string) {
  return sharp(renderPng(svg)).flatten({ background: PAGE }).jpeg({ quality: 90, chromaSubsampling: '4:4:4' }).toBuffer();
}

/** Logo do restaurante em PNG quadrado, seja qual for o formato enviado. Imagem ruim = null (entram as iniciais). */
export async function squareLogo(bytes: Buffer): Promise<Buffer | null> {
  try {
    return await sharp(bytes, { limitInputPixels: 40_000_000 }).rotate().resize(240, 240, { fit: 'contain', background: '#ffffff' }).flatten({ background: '#ffffff' }).png().toBuffer();
  } catch {
    return null;
  }
}

export interface CardImageOptions {
  logo: Buffer | null;
  /** "23/12/2026 às 09:00", no relógio da loja. */
  at: string;
}

export function profitCardSvg(card: ProfitCard, o: CardImageOptions) {
  const out: string[] = [];
  // Cabeçalho: marca e logo, título, e o número principal em destaque.
  const title = shrink(card.title, 58, 40, true, INNER);
  const hero = shrink(card.hero.value, 92, 44, true, INNER);
  const tiles = card.tiles.slice(0, 3);
  const headerH = (card.hero.detail ? 548 : 500) + (tiles.length ? 84 : 16);
  out.push(header(headerH, card.store, o.logo));
  out.push(t(truncate(`${card.store}  ·  ${card.period}`, 28, false, INNER), PAD, 236, 28, '#d8cec5'));
  out.push(t(title.text, PAD, 302, title.size, '#fff', { bold: true }));
  out.push(t(truncate(card.hero.label, 28, false, INNER), PAD, 380, 28, '#ffab75', { bold: true }));
  out.push(t(hero.text, PAD, 470, hero.size, card.hero.tone ? TONE_DARK[card.hero.tone] : '#fff', { bold: true, spacing: -1.5 }));
  if (card.hero.detail) out.push(t(truncate(card.hero.detail, 28, false, INNER), PAD, 524, 28, '#d8cec5'));

  let y = headerH;
  if (tiles.length) {
    // Os cartões ficam sobre a borda do cabeçalho.
    const top = headerH - 52;
    const gap = 20;
    const w = (INNER - gap * (tiles.length - 1)) / tiles.length;
    // Mesmo tamanho de letra nos cartões: vale o que cabe no valor mais comprido.
    const size = Math.min(...tiles.map((tile) => shrink(tile.value, 42, 26, true, w - 48).size));
    tiles.forEach((tile, i) => {
      const x = PAD + i * (w + gap);
      const v = shrink(tile.value, size, 26, true, w - 48);
      const label = shrink(tile.label, 25, 20, false, w - 48);
      out.push(`<rect x="${x}" y="${top}" width="${w}" height="136" rx="22" fill="${SURFACE}" stroke="${LINE}" stroke-width="2"/>`);
      out.push(t(label.text, x + 24, top + 50, label.size, MUTED));
      out.push(t(v.text, x + 24, top + 104, v.size, tile.tone ? TONE[tile.tone] : INK, { bold: true }));
    });
    y = top + 136;
  }
  y += 32;

  for (const s of card.sections) {
    const rowH = (r: (typeof s.rows)[number]) => (r.detail ? 88 : 64) + (r.share === undefined ? 0 : 22);
    const h = 88 + s.rows.reduce((sum, r) => sum + rowH(r), 0) + 12;
    out.push(`<rect x="${PAD}" y="${y}" width="${INNER}" height="${h}" rx="26" fill="${SURFACE}" stroke="${LINE}" stroke-width="2"/>`);
    out.push(t(truncate(s.title, 32, true, INNER - 72), PAD + 36, y + 60, 32, INK, { bold: true }));
    let ry = y + 88;
    s.rows.forEach((r, i) => {
      const x = PAD + 36;
      const right = W - PAD - 36;
      const w = right - x;
      const value = truncate(r.value, 30, true, w * 0.5);
      if (i > 0 && r.share === undefined) out.push(`<rect x="${x}" y="${ry}" width="${w}" height="2" fill="${TRACK}"/>`);
      out.push(t(truncate(r.label, 30, false, w - textWidth(value, 30, true) - 28), x, ry + 42, 30, INK));
      out.push(t(value, right, ry + 42, 30, r.tone ? TONE[r.tone] : INK, { bold: true, anchor: 'end' }));
      if (r.detail) out.push(t(truncate(r.detail, 24, false, w), x, ry + 74, 24, MUTED));
      if (r.share !== undefined) {
        const by = ry + (r.detail ? 88 : 58);
        out.push(`<rect x="${x}" y="${by}" width="${w}" height="10" rx="5" fill="${TRACK}"/>`);
        if (r.share > 0) out.push(`<rect x="${x}" y="${by}" width="${Math.max(10, w * r.share)}" height="10" rx="5" fill="${BAR}"/>`);
      }
      ry += rowH(r);
    });
    y += h + 24;
  }

  if (card.notes.length) {
    const lines = card.notes.map((n) => wrap(n, 25, INNER - 40));
    for (const l of lines) {
      out.push(`<circle cx="${PAD + 8}" cy="${y + 20}" r="5" fill="${BAR}"/>`);
      l.forEach((text, i) => out.push(t(text, PAD + 30, y + 28 + i * 34, 25, '#544b45')));
      y += l.length * 34 + 12;
    }
    y += 20;
  }
  out.push(footer(y, o.at));
  return page(Math.round(y + 80), out.join(''));
}

export const profitCardJpg = (card: ProfitCard, o: CardImageOptions) => jpg(profitCardSvg(card, o));

export interface MenuImage {
  store: string;
  /** "quarta, 23/12". */
  day: string;
  greeting: string;
  /** Vendas de ontem já escritas; null = sem venda ontem. */
  yesterday: { sales: string; orders: string; profit: string } | null;
}

export function profitMenuSvg(m: MenuImage, o: CardImageOptions) {
  const out: string[] = [];
  const headerH = 520;
  out.push(header(headerH, m.store, o.logo));
  out.push(t(truncate(`${m.store}  ·  ${m.day}`, 28, false, INNER), PAD, 236, 28, '#d8cec5'));
  out.push(t(`${m.greeting}! O que você quer ver hoje?`, PAD, 296, 46, '#fff', { bold: true }));
  out.push(`<rect x="${PAD}" y="336" width="${INNER}" height="136" rx="22" fill="#fff" fill-opacity=".07" stroke="#fff" stroke-opacity=".16" stroke-width="2"/>`);
  if (m.yesterday) {
    const cells: [string, string][] = [['Vendas de ontem', m.yesterday.sales], ['Pedidos', m.yesterday.orders], ['Lucro dos pratos', m.yesterday.profit]];
    cells.forEach(([label, value], i) => {
      const x = PAD + 32 + i * (INNER / 3);
      const v = shrink(value, 40, 26, true, INNER / 3 - 48);
      out.push(t(label, x, 386, 24, '#ffab75'), t(v.text, x, 440, v.size, '#fff', { bold: true }));
    });
  } else out.push(t('Ontem não teve pedido concluído.', PAD + 32, 414, 30, '#fff'));

  // Opções em duas colunas, lidas de cima para baixo.
  const gap = 20;
  const w = (INNER - gap) / 2;
  const h = 108;
  const perCol = Math.ceil(PROFIT_MENU.length / 2);
  let y = headerH + 36;
  const labelSize = Math.min(...PROFIT_MENU.map((op) => shrink(op.label, 30, 26, true, w - 120).size));
  PROFIT_MENU.forEach((op, i) => {
    const x = PAD + Math.floor(i / perCol) * (w + gap);
    const oy = y + (i % perCol) * (h + 14);
    out.push(`<rect x="${x}" y="${oy}" width="${w}" height="${h}" rx="22" fill="${SURFACE}" stroke="${LINE}" stroke-width="2"/>`);
    out.push(`<rect x="${x + 20}" y="${oy + 20}" width="68" height="68" rx="18" fill="${INK}"/>`);
    out.push(t(String(i + 1), x + 54, oy + 66, 34, '#ffb81c', { bold: true, anchor: 'middle' }));
    out.push(t(op.label, x + 108, oy + 50, labelSize, INK, { bold: true }));
    out.push(t(truncate(op.hint, 23, false, w - 128), x + 108, oy + 82, 23, MUTED));
  });
  // Espaço que sobra na segunda coluna quando o número de opções é ímpar.
  if (PROFIT_MENU.length % 2) {
    const x = PAD + w + gap;
    const oy = y + (perCol - 1) * (h + 14);
    out.push(`<rect x="${x}" y="${oy}" width="${w}" height="${h}" rx="22" fill="#fff5ee" stroke="#ffcfae" stroke-width="2"/>`);
    out.push(t('Ou escreva sua dúvida', x + 28, oy + 50, 30, '#842b0c', { bold: true }), t('do seu jeito, que eu respondo', x + 28, oy + 82, 23, '#842b0c'));
  }
  y += perCol * (h + 14) + 14;
  out.push(`<rect x="${PAD}" y="${y}" width="${INNER}" height="112" rx="22" fill="${INK}"/>`);
  out.push(t('Responda com o número da opção', W / 2, y + 48, 32, '#fff', { bold: true, anchor: 'middle' }));
  out.push(t('Pode pedir mais de uma: 1, 3 e 5', W / 2, y + 86, 26, '#ffab75', { anchor: 'middle' }));
  y += 112 + 32;
  out.push(footer(y, o.at));
  return page(y + 80, out.join(''));
}

export const profitMenuJpg = (m: MenuImage, o: CardImageOptions) => jpg(profitMenuSvg(m, o));
