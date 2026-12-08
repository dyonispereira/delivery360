/**
 * Tráfego pago (regras puras, sem banco).
 * A equipe Restora360 lança os números do anúncio (investimento, impressões, alcance, cliques) por dia;
 * os pedidos contam para a campanha pelo link (utm_campaign) ou pelo cupom divulgado no anúncio.
 * Valores em centavos. Faturamento = o que o cliente pagou (`totalCents`), igual ao caixa.
 * Fuso: Brasília (UTC−3 fixo), os mesmos utilitários dos indicadores.
 */
import { addDays, brtParts, rollup, type Grain } from '../gestao/indicators';

export type Platform = 'META' | 'GOOGLE' | 'TIKTOK' | 'OTHER';

export const PLATFORM_LABEL: Record<Platform, string> = { META: 'Meta (Instagram/Facebook)', GOOGLE: 'Google', TIKTOK: 'TikTok', OTHER: 'Outro' };

export interface CampaignRule {
  id: string;
  utmCampaign: string;
  couponCode: string | null;
  /** Dias de Brasília (AAAA-MM-DD). Vazio = sem limite. */
  startsAt: string | null;
  endsAt: string | null;
}

export interface OrderFact {
  id: string;
  customerId: string;
  createdAt: Date;
  totalCents: number;
  utmCampaign: string | null;
  couponCode: string | null;
}

export interface MetricFact {
  campaignId: string;
  /** Dia AAAA-MM-DD. */
  day: string;
  spendCents: number;
  impressions: number;
  reach: number;
  clicks: number;
}

/** Código do link: minúsculo, sem acento, só letras, números e hífen (ex.: "Pizza Sexta" -> "pizza-sexta"). */
export function slugUtm(raw: string) {
  return raw
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/**
 * De qual campanha é o pedido. O link vale primeiro (o cliente clicou no anúncio);
 * o cupom só conta dentro das datas da campanha (o mesmo cupom pode ser usado fora dela).
 */
export function attribute(order: OrderFact, campaigns: CampaignRule[]): string | null {
  const utm = order.utmCampaign ? slugUtm(order.utmCampaign) : '';
  if (utm) {
    const byLink = campaigns.find((c) => c.utmCampaign === utm);
    if (byLink) return byLink.id;
  }
  const code = order.couponCode?.trim().toUpperCase();
  if (code) {
    const day = brtParts(order.createdAt).day;
    const byCoupon = campaigns.find(
      (c) => c.couponCode && c.couponCode.toUpperCase() === code && (!c.startsAt || day >= c.startsAt) && (!c.endsAt || day <= c.endsAt),
    );
    if (byCoupon) return byCoupon.id;
  }
  return null;
}

export interface Kpis {
  spendCents: number;
  impressions: number;
  reach: number;
  clicks: number;
  orders: number;
  revenueCents: number;
  newCustomers: number;
  /** Cliques / impressões, em % (uma casa). */
  ctrPct: number | null;
  /** Pedidos / cliques, em % (uma casa). */
  conversionPct: number | null;
  costPerOrderCents: number | null;
  costPerClickCents: number | null;
  ticketCents: number | null;
  /** Faturamento / investimento (ex.: 4.25 = cada R$ 1 virou R$ 4,25 em vendas). */
  roas: number | null;
}

const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
const div = (a: number, b: number) => (b > 0 ? Math.round(a / b) : null);

export function kpis(s: { spendCents: number; impressions: number; reach: number; clicks: number; orders: number; revenueCents: number; newCustomers: number }): Kpis {
  return {
    ...s,
    ctrPct: pct(s.clicks, s.impressions),
    conversionPct: pct(s.orders, s.clicks),
    costPerOrderCents: div(s.spendCents, s.orders),
    costPerClickCents: div(s.spendCents, s.clicks),
    ticketCents: div(s.revenueCents, s.orders),
    roas: s.spendCents > 0 ? Math.round((s.revenueCents / s.spendCents) * 100) / 100 : null,
  };
}

export interface ReportInput {
  from: string;
  to: string;
  campaigns: (CampaignRule & { name: string; platform: Platform })[];
  metrics: MetricFact[];
  orders: OrderFact[];
  /** Clientes cujo primeiro pedido na loja está entre os pedidos da lista (cliente novo). */
  firstOrderIds: Set<string>;
  whatsappReplies?: ReadonlyMap<string | null, number>;
}

type Daily = { day: string; spendCents: number; impressions: number; reach: number; clicks: number; orders: number; revenueCents: number; newCustomers: number };

/** Relatório do período: totais, cada campanha e a série por dia, semana e mês. */
export function report(input: ReportInput) {
  const { from, to } = input;
  const empty = (day: string): Daily => ({ day, spendCents: 0, impressions: 0, reach: 0, clicks: 0, orders: 0, revenueCents: 0, newCustomers: 0 });
  const daily = new Map<string, Daily>();
  for (let d = from; d <= to; d = addDays(d, 1)) daily.set(d, empty(d));
  const per = new Map(input.campaigns.map((c) => [c.id, empty('')]));

  for (const m of input.metrics) {
    if (m.day < from || m.day > to) continue;
    const c = per.get(m.campaignId);
    if (!c) continue;
    for (const t of [c, daily.get(m.day)!]) {
      t.spendCents += m.spendCents;
      t.impressions += m.impressions;
      t.reach += m.reach;
      t.clicks += m.clicks;
    }
  }
  for (const o of input.orders) {
    const day = brtParts(o.createdAt).day;
    if (day < from || day > to) continue;
    const id = attribute(o, input.campaigns);
    if (!id) continue;
    const isNew = input.firstOrderIds.has(o.id) ? 1 : 0;
    for (const t of [per.get(id)!, daily.get(day)!]) {
      t.orders++;
      t.revenueCents += o.totalCents;
      t.newCustomers += isNew;
    }
  }

  const days = [...daily.values()];
  const sum = (k: keyof Omit<Daily, 'day'>) => days.reduce((s, d) => s + d[k], 0);
  const total = kpis({
    spendCents: sum('spendCents'),
    impressions: sum('impressions'),
    reach: sum('reach'),
    clicks: sum('clicks'),
    orders: sum('orders'),
    revenueCents: sum('revenueCents'),
    newCustomers: sum('newCustomers'),
  });
  const series = (grain: Grain) =>
    rollup(days, grain, from, to).map((b) => ({
      key: b.key,
      label: b.label,
      from: b.from,
      to: b.to,
      spendCents: b.spendCents,
      orders: b.orders,
      revenueCents: b.revenueCents,
      roas: b.spendCents > 0 ? Math.round((b.revenueCents / b.spendCents) * 100) / 100 : null,
    }));

  return {
    from,
    to,
    total,
    whatsappReplies: [...(input.whatsappReplies?.values() ?? [])].reduce((sum, count) => sum + count, 0),
    campaigns: input.campaigns
      .map((c) => {
        const { day: _day, ...s } = per.get(c.id)!;
        return { id: c.id, name: c.name, platform: c.platform, platformLabel: PLATFORM_LABEL[c.platform], utmCampaign: c.utmCampaign, couponCode: c.couponCode, whatsappReplies: input.whatsappReplies?.get(c.id) ?? 0, ...kpis(s) };
      })
      .filter((c) => c.spendCents > 0 || c.orders > 0 || c.whatsappReplies > 0)
      .sort((a, b) => b.revenueCents - a.revenueCents || b.spendCents - a.spendCents),
    byDay: days.map((d) => ({ key: d.day, label: `${d.day.slice(8)}/${d.day.slice(5, 7)}`, from: d.day, to: d.day, spendCents: d.spendCents, orders: d.orders, revenueCents: d.revenueCents, roas: d.spendCents > 0 ? Math.round((d.revenueCents / d.spendCents) * 100) / 100 : null })),
    byWeek: series('week'),
    byMonth: series('month'),
  };
}

export type TrafficReport = ReturnType<typeof report>;

// ---------- Planilha (CSV) ----------

export interface CsvRow {
  line: number;
  day: string;
  utmCampaign: string;
  spendCents: number;
  impressions: number;
  reach: number;
  clicks: number;
}

const HEADERS: Record<string, keyof Omit<CsvRow, 'line'>> = {
  data: 'day',
  dia: 'day',
  campanha: 'utmCampaign',
  codigo: 'utmCampaign',
  utm: 'utmCampaign',
  utm_campaign: 'utmCampaign',
  investimento: 'spendCents',
  valor: 'spendCents',
  gasto: 'spendCents',
  impressoes: 'impressions',
  alcance: 'reach',
  cliques: 'clicks',
};

const plain = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

/** "1.234,56", "1234.56", "R$ 50" -> centavos. */
export function parseMoney(raw: string): number | null {
  let s = raw.replace(/r\$|\s/gi, '');
  if (!s) return 0;
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

const parseInt0 = (raw: string) => {
  const s = raw.replace(/[.\s]/g, '');
  if (!s) return 0;
  const n = Number(s);
  return Number.isInteger(n) && n >= 0 ? n : null;
};

/** "29/11/2026" ou "2026-11-29" -> "2026-11-29". */
export function parseDay(raw: string): string | null {
  const s = raw.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  let iso = m ? s : null;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  if (!iso) return null;
  const d = new Date(`${iso}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}

/**
 * Lê a planilha exportada (separada por ";" ou ",", com cabeçalho).
 * Colunas: data; campanha (o código do link); investimento; impressões; alcance; cliques.
 */
export function parseCsv(text: string): { rows: CsvRow[]; errors: string[] } {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/).map((l) => l.trim());
  const first = lines.findIndex((l) => l);
  if (first < 0) return { rows: [], errors: ['A planilha está vazia.'] };
  const sep = lines[first].includes(';') ? ';' : lines[first].includes('\t') ? '\t' : ',';
  const head = lines[first].split(sep).map((h) => HEADERS[plain(h).replace(/\s+/g, '_')] ?? HEADERS[plain(h)]);
  const missing = (['day', 'utmCampaign', 'spendCents'] as const).filter((k) => !head.includes(k));
  if (missing.length) return { rows: [], errors: ['O cabeçalho precisa ter as colunas data, campanha e investimento (e, se tiver, impressoes, alcance e cliques).'] };

  const rows: CsvRow[] = [];
  const errors: string[] = [];
  for (let i = first + 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const cells = lines[i].split(sep).map((c) => c.trim().replace(/^"|"$/g, ''));
    const get = (k: keyof Omit<CsvRow, 'line'>) => {
      const idx = head.indexOf(k);
      return idx >= 0 ? (cells[idx] ?? '') : '';
    };
    const line = i + 1;
    const day = parseDay(get('day'));
    const utmCampaign = slugUtm(get('utmCampaign'));
    const spendCents = parseMoney(get('spendCents'));
    const impressions = parseInt0(get('impressions'));
    const reach = parseInt0(get('reach'));
    const clicks = parseInt0(get('clicks'));
    if (!day) errors.push(`Linha ${line}: data inválida (use 29/11/2026).`);
    else if (!utmCampaign) errors.push(`Linha ${line}: falta o código da campanha.`);
    else if (spendCents === null || impressions === null || reach === null || clicks === null) errors.push(`Linha ${line}: número inválido.`);
    else rows.push({ line, day, utmCampaign, spendCents, impressions, reach, clicks });
  }
  return { rows, errors };
}
