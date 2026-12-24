import { formatBRL } from '@delivery360/shared';
import { brandLogoSvg } from '../brand-logo';
import { fit, renderPng, text } from './daily-report-image';

/** Dados da segunda imagem do informe (gráficos). */
export interface DailyCharts {
  store: string;
  date: string;
  /** Últimos 7 dias terminando no dia do informe (vendas e entregas). */
  last7: { day: string; orders: number; revenueCents: number; deliveries: number }[];
  /** Média por dia da semana nas últimas 4 semanas. */
  weekdays: { label: string; avgRevenueCents: number; orders: number; days: number }[];
  /** Vendas do dia por hora (0 a 23). */
  byHour: { hour: number; orders: number; revenueCents: number }[];
  /** Vendas do dia por canal (só os que venderam). */
  byOrigin: { origin: string; orders: number; revenueCents: number }[];
}

const WEEK_SHORT = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
const BAR = '#ff8a3d';
const WEAK = '#ff5c6c';
const MUTED = '#b9b8c9';
const CARD = '#20202a';

/** R$ curto para cima das barras: "R$ 980", "R$ 1,2 mil", "R$ 15 mil". */
export function shortBRL(cents: number) {
  const reais = cents / 100;
  if (reais < 1000) return `R$ ${Math.round(reais)}`;
  const mil = reais / 1000;
  return `R$ ${mil.toLocaleString('pt-BR', { maximumFractionDigits: mil < 10 ? 1 : 0 })} mil`;
}

/**
 * Dias mais fracos: índices dos `n` menores valores (ignora os sem dado quando `skipEmpty`).
 * Empate: o primeiro na ordem vence (estável).
 */
export function weakest(values: number[], n: number, skipEmpty = false) {
  return values
    .map((v, i) => ({ v, i }))
    .filter((x) => !skipEmpty || x.v > 0)
    .sort((a, b) => a.v - b.v || a.i - b.i)
    .slice(0, n)
    .map((x) => x.i);
}

/** Horário de pico (maior faturamento); null em dia sem venda. */
export function peakHour(rows: DailyCharts['byHour']) {
  const best = rows.reduce<DailyCharts['byHour'][number] | null>((b, r) => (r.revenueCents > (b?.revenueCents ?? 0) ? r : b), null);
  return best ? best.hour : null;
}

const card = (y: number, h: number, title: string, subtitle?: string) =>
  `<rect x="42" y="${y}" width="816" height="${h}" rx="26" fill="${CARD}"/>
   ${text(title, 68, y + 46, 29, '#fff', 700)}
   ${subtitle ? text(subtitle, 68, y + 78, 20, MUTED) : ''}`;

function last7Chart(rows: DailyCharts['last7'], top: number) {
  const h = 380;
  const weak = new Set(weakest(rows.map((r) => r.revenueCents), 1));
  const max = Math.max(1, ...rows.map((r) => r.revenueCents));
  const base = top + 290;
  const area = 170;
  const slot = 760 / Math.max(rows.length, 1);
  const bars = rows.map((r, i) => {
    const x = 70 + i * slot;
    const bh = Math.max(4, Math.round((r.revenueCents / max) * area));
    const last = i === rows.length - 1;
    const color = weak.has(i) && rows.length > 1 ? WEAK : BAR;
    const d = new Date(`${r.day}T12:00:00Z`);
    const label = `${WEEK_SHORT[d.getUTCDay()]} ${r.day.slice(8, 10)}`;
    const cx = x + slot / 2 - 8;
    return `<rect x="${x + 6}" y="${base - bh}" width="${slot - 28}" height="${bh}" rx="8" fill="${color}" opacity="${last ? 1 : 0.8}"/>
      ${text(shortBRL(r.revenueCents), cx, base - bh - 10, 17, '#fff', 700, 'middle')}
      ${text(label, cx, base + 28, 19, last ? '#fff' : MUTED, last ? 700 : 400, 'middle')}
      ${text(`${r.orders} ped.`, cx, base + 54, 17, MUTED, 400, 'middle')}
      ${text(`${r.deliveries} ent.`, cx, base + 76, 17, MUTED, 400, 'middle')}`;
  }).join('');
  return `${card(top, h, 'Últimos 7 dias', 'Faturamento, pedidos e entregas. Em vermelho: o dia mais fraco.')}${bars}`;
}

function weekdayChart(rows: DailyCharts['weekdays'], top: number) {
  const h = 420;
  const order = rows.map((r, i) => ({ ...r, i })).sort((a, b) => a.avgRevenueCents - b.avgRevenueCents || a.i - b.i);
  const weak = new Set(weakest(rows.map((r) => r.avgRevenueCents), 2));
  const max = Math.max(1, ...rows.map((r) => r.avgRevenueCents));
  const lines = order.map((r, k) => {
    const y = top + 112 + k * 42;
    const w = Math.max(4, Math.round((r.avgRevenueCents / max) * 470));
    const isWeak = weak.has(r.i);
    return `${text(r.label, 68, y + 22, 21, isWeak ? '#fff' : MUTED, isWeak ? 700 : 400)}
      <rect x="200" y="${y + 4}" width="${w}" height="24" rx="6" fill="${isWeak ? WEAK : BAR}" opacity="${isWeak ? 1 : 0.75}"/>
      ${text(shortBRL(r.avgRevenueCents), 830, y + 22, 20, '#fff', 700, 'end')}`;
  }).join('');
  return `${card(top, h, 'Dias da semana mais fracos', 'Média de faturamento por dia nas últimas 4 semanas.')}${lines}`;
}

function hourChart(rows: DailyCharts['byHour'], top: number) {
  const h = 300;
  const max = Math.max(1, ...rows.map((r) => r.revenueCents));
  const peak = peakHour(rows);
  const base = top + 240;
  const slot = 760 / 24;
  const bars = rows.map((r) => {
    const x = 70 + r.hour * slot;
    const bh = r.revenueCents ? Math.max(4, Math.round((r.revenueCents / max) * 120)) : 2;
    return `<rect x="${x + 3}" y="${base - bh}" width="${slot - 6}" height="${bh}" rx="4" fill="${r.hour === peak ? '#fff' : BAR}"/>
      ${r.hour % 3 === 0 ? text(`${r.hour}h`, x + slot / 2, base + 28, 17, MUTED, 400, 'middle') : ''}`;
  }).join('');
  const sub = peak === null ? 'Sem vendas no dia.' : `Pico às ${peak}h: ${formatBRL(rows[peak].revenueCents)} em ${rows[peak].orders} pedido(s).`;
  return `${card(top, h, 'Vendas por hora', sub)}${bars}`;
}

function originChart(rows: DailyCharts['byOrigin'], top: number) {
  const list = rows.filter((r) => r.orders > 0).sort((a, b) => b.revenueCents - a.revenueCents).slice(0, 6);
  const h = 110 + Math.max(1, list.length) * 46;
  const total = list.reduce((s, r) => s + r.revenueCents, 0) || 1;
  const max = Math.max(1, ...list.map((r) => r.revenueCents));
  const lines = list.length ? list.map((r, k) => {
    const y = top + 98 + k * 46;
    const w = Math.max(4, Math.round((r.revenueCents / max) * 300));
    return `${text(fit(r.origin, 18), 68, y + 22, 21, '#fff')}
      <rect x="310" y="${y + 4}" width="${w}" height="24" rx="6" fill="${BAR}"/>
      ${text(`${Math.round((r.revenueCents / total) * 100)}% · ${shortBRL(r.revenueCents)}`, 830, y + 22, 20, '#fff', 700, 'end')}`;
  }).join('') : text('Sem vendas no dia.', 68, top + 120, 22, MUTED);
  return { svg: `${card(top, h, 'Vendas por canal', 'Participação no faturamento do dia.')}${lines}`, h };
}

/** Segunda imagem do informe: gráficos (mesma largura e estilo da primeira). */
export function dailyChartsPng(data: DailyCharts) {
  let y = 190;
  const parts: string[] = [];
  parts.push(last7Chart(data.last7, y)); y += 380 + 20;
  parts.push(weekdayChart(data.weekdays, y)); y += 420 + 20;
  parts.push(hourChart(data.byHour, y)); y += 300 + 20;
  const origin = originChart(data.byOrigin, y); parts.push(origin.svg); y += origin.h + 40;
  const height = y;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="${height}" font-family="Inter, sans-serif">
    <defs><linearGradient id="brand"><stop stop-color="#ff731c"/><stop offset="1" stop-color="#ef3248"/></linearGradient></defs>
    <rect width="900" height="${height}" fill="#14141b"/><rect width="900" height="10" fill="url(#brand)"/>
    ${brandLogoSvg(42, 22, 156)}
    ${text('Gráficos do dia', 42, 118, 49, '#fff', 700)}
    ${text(`${fit(data.store, 33)}  ·  ${data.date.split('-').reverse().join('/')}`, 42, 161, 25, MUTED)}
    ${parts.join('')}
  </svg>`;
  return renderPng(svg);
}
