import { commissionCents, type CommissionRate } from '@delivery360/shared';

/**
 * Regras puras do relatório financeiro da plataforma (admin): quanto cada restaurante vendeu
 * e quanto a Restora360 ganha em cima disso. Tudo em centavos. Fuso: Brasília (UTC−3 fixo).
 *
 * Cada pedido cai num destes grupos:
 * - apps: iFood, 99Food, Keeta. A venda é do app, não tem comissão nossa.
 * - online: pago pelo Asaas do restaurante (Pix/cartão no site). A comissão sai no split;
 *   se o split não saiu (carteira não configurada, taxa 0 na hora, Asaas recusou), ela vai para a fatura mensal.
 * - fora: balcão, dinheiro, maquininha, salão, totem no caixa. Sem comissão desde 21/12/2026 (decisão do Dyonis);
 *   o que já tinha entrado numa fatura antes continua contando como faturado.
 */
export interface ReportOrder {
  tenantId: string;
  createdAt: Date;
  channel: string;
  totalCents: number;
  /** Comissão que o split do Asaas separou na hora. */
  platformFeeCents: number;
  /** Comissão gravada quando o pedido entrou numa fatura mensal. */
  offlineCommissionCents: number;
  invoiced: boolean;
  paidOnline: boolean;
}

export interface TenantFinance {
  orders: number;
  /** Tudo o que o restaurante vendeu (inclui apps). */
  revenueCents: number;
  appsCount: number;
  appsCents: number;
  onlineCount: number;
  onlineCents: number;
  offlineCount: number;
  offlineCents: number;
  /** Já separado pelo split do Asaas (dinheiro já na conta da GestorPec). */
  splitCents: number;
  /** Já lançado numa fatura mensal. */
  invoicedCents: number;
  /** Ainda vai para a próxima fatura (mês não fechado ou split que não saiu). */
  toInvoiceCents: number;
  /** split + faturado + a faturar. */
  commissionCents: number;
}

const BRT_OFFSET_MS = 3 * 60 * 60 * 1000;

export const emptyFinance = (): TenantFinance => ({
  orders: 0,
  revenueCents: 0,
  appsCount: 0,
  appsCents: 0,
  onlineCount: 0,
  onlineCents: 0,
  offlineCount: 0,
  offlineCents: 0,
  splitCents: 0,
  invoicedCents: 0,
  toInvoiceCents: 0,
  commissionCents: 0,
});

/** Soma um pedido no resumo do restaurante. A taxa é a que vale hoje (para o que ainda não foi cobrado). */
export function addOrder(acc: TenantFinance, o: ReportOrder, rate: CommissionRate): TenantFinance {
  acc.orders += 1;
  acc.revenueCents += o.totalCents;
  if (o.channel !== 'LOJA') {
    acc.appsCount += 1;
    acc.appsCents += o.totalCents;
    return acc;
  }
  if (o.paidOnline) {
    acc.onlineCount += 1;
    acc.onlineCents += o.totalCents;
  } else {
    acc.offlineCount += 1;
    acc.offlineCents += o.totalCents;
  }
  if (o.platformFeeCents > 0) acc.splitCents += o.platformFeeCents;
  else if (o.invoiced) acc.invoicedCents += o.offlineCommissionCents;
  else if (o.paidOnline) acc.toInvoiceCents += commissionCents(o.totalCents, rate);
  acc.commissionCents = acc.splitCents + acc.invoicedCents + acc.toInvoiceCents;
  return acc;
}

export function sumFinance(rows: TenantFinance[]): TenantFinance {
  const t = emptyFinance();
  for (const r of rows) for (const k of Object.keys(t) as (keyof TenantFinance)[]) t[k] += r[k];
  return t;
}

/** Dia (AAAA-MM-DD) ou mês (AAAA-MM) do pedido em Brasília. */
export const bucketOf = (d: Date, by: 'day' | 'month') => new Date(d.getTime() - BRT_OFFSET_MS).toISOString().slice(0, by === 'day' ? 10 : 7);

/** Períodos longos (mais de 62 dias) agrupam por mês; os curtos, por dia. */
export const bucketMode = (from: string, to: string): 'day' | 'month' => ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 62 ? 'month' : 'day');

/** Todos os dias ou meses do período, para o gráfico não pular buracos. */
export function buckets(from: string, to: string, by: 'day' | 'month'): string[] {
  const out: string[] = [];
  if (by === 'day') {
    for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
    return out;
  }
  let [y, m] = from.slice(0, 7).split('-').map(Number);
  const end = to.slice(0, 7);
  for (;;) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    if (key > end) break;
    out.push(key);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

/** Meses (AAAA-MM) que o período toca, para achar as faturas. */
export const monthsIn = (from: string, to: string) => buckets(from, to, 'month');
