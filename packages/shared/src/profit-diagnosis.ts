import { formatBRL } from './orders';

/**
 * Diagnóstico de lucro grátis (portal de vendas): com os números do iFood do restaurante (planilha do
 * Portal do Parceiro ou digitados), mostra quanto o iFood leva de cada venda e quanto sobraria se parte
 * dos pedidos viesse pelo canal próprio com a Restora360.
 *
 * É uma estimativa para a conversa de venda: não promete resultado, mostra a conta.
 */

export interface IfoodTotals {
  /** Pedidos concluídos no período da planilha. */
  orders: number;
  /** Dias do período (1 a 366); vira mês de 30 dias. */
  days: number;
  /** Valor dos itens (o que o cliente comprou, sem a taxa de entrega). */
  grossCents: number;
  /** Comissão do iFood. */
  commissionCents: number;
  /** Taxa do pagamento online / transação. */
  paymentFeeCents: number;
  /** Promoções e cupons pagos pela loja. */
  storePromoCents: number;
  /** Mensalidade do plano do iFood (por mês). */
  monthlyFeeCents: number;
}

export interface DiagnosisOptions {
  /** Parte dos pedidos que pode ir para o canal próprio (padrão 30%). */
  migrateBps?: number;
  /** Mensalidade da Restora360 (padrão: plano de entrada R$ 99,90). */
  planCents?: number;
  /** Comissão da Restora360 (só no pago online pelo site; padrão 2,89%). */
  restoraBps?: number;
  /** Parte dos pedidos próprios paga online pelo site (padrão 70%). */
  onlineShareBps?: number;
}

export const DIAGNOSIS_DEFAULTS = { migrateBps: 3000, planCents: 9_990, restoraBps: 289, onlineShareBps: 7000 } as const;

export interface Diagnosis {
  /** Fator para levar o período a 30 dias. */
  monthFactor: number;
  ordersMonth: number;
  grossMonthCents: number;
  ticketCents: number;
  /** Tudo o que o iFood leva no mês: comissão + taxa + promoções da loja + mensalidade. */
  ifoodMonthCents: number;
  /** Quanto o iFood leva de cada R$ 100 vendidos (em pontos-base). */
  ifoodShareBps: number;
  ifoodPerOrderCents: number;
  promoShareBps: number;
  /** Pedidos por mês que passariam para o canal próprio. */
  migratedOrders: number;
  /** iFood que deixaria de ser pago com esses pedidos. */
  ifoodSavedCents: number;
  /** Custo da Restora360 no mês (mensalidade + comissão do online). */
  restoraCents: number;
  /** Sobra a mais no mês (nunca negativa). */
  extraMonthCents: number;
  extraYearCents: number;
  /** Frases curtas para o PDF e para a conversa. */
  findings: string[];
}

const pct = (bps: number) => `${(bps / 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;

export function diagnose(t: IfoodTotals, options: DiagnosisOptions = {}): Diagnosis {
  // Opção vazia (undefined) fica com o padrão.
  const o = { ...DIAGNOSIS_DEFAULTS, ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) };
  const days = Math.min(366, Math.max(1, Math.round(t.days) || 30));
  const factor = 30 / days;
  const m = (c: number) => Math.round(Math.abs(c) * factor);
  const ordersMonth = Math.round(Math.max(0, t.orders) * factor);
  const grossMonth = m(t.grossCents);
  const variableMonth = m(t.commissionCents) + m(t.paymentFeeCents) + m(t.storePromoCents);
  const ifoodMonth = variableMonth + Math.abs(t.monthlyFeeCents);
  const share = grossMonth ? Math.round((ifoodMonth * 10_000) / grossMonth) : 0;
  const promoShare = grossMonth ? Math.round((m(t.storePromoCents) * 10_000) / grossMonth) : 0;
  const ticket = ordersMonth ? Math.round(grossMonth / ordersMonth) : 0;

  // Só os custos que acompanham o pedido saem junto com ele (a mensalidade do iFood continua).
  const migratedGross = Math.round((grossMonth * o.migrateBps) / 10_000);
  const migratedOrders = Math.round((ordersMonth * o.migrateBps) / 10_000);
  const saved = Math.round((variableMonth * o.migrateBps) / 10_000);
  const restora = o.planCents + Math.round((migratedGross * o.onlineShareBps * o.restoraBps) / 100_000_000);
  const extra = Math.max(0, saved - restora);

  const findings: string[] = [];
  if (grossMonth) findings.push(`De cada R$ 100 vendidos no iFood, ${formatBRL(Math.round(share))} ficam com o iFood (${pct(share)}).`);
  if (ordersMonth) findings.push(`Cada pedido de ${formatBRL(ticket)} paga em média ${formatBRL(Math.round(ifoodMonth / ordersMonth))} ao iFood.`);
  if (promoShare >= 300) findings.push(`Promoções pagas pela loja levam ${pct(promoShare)} da venda: vale conferir se cobrem o custo.`);
  if (t.monthlyFeeCents) findings.push(`A mensalidade do iFood (${formatBRL(Math.abs(t.monthlyFeeCents))}) é paga mesmo nos meses fracos.`);
  if (migratedOrders) {
    findings.push(
      extra > 0
        ? `Se ${migratedOrders} pedidos por mês (${pct(o.migrateBps)}) vierem pelo canal próprio, sobram ${formatBRL(extra)} a mais por mês, já pagando a Restora360.`
        : `Com ${migratedOrders} pedidos por mês no canal próprio a conta ainda não fecha: o ganho vem com mais pedidos fora do iFood.`,
    );
  }

  return {
    monthFactor: factor,
    ordersMonth,
    grossMonthCents: grossMonth,
    ticketCents: ticket,
    ifoodMonthCents: ifoodMonth,
    ifoodShareBps: share,
    ifoodPerOrderCents: ordersMonth ? Math.round(ifoodMonth / ordersMonth) : 0,
    promoShareBps: promoShare,
    migratedOrders,
    ifoodSavedCents: saved,
    restoraCents: restora,
    extraMonthCents: extra,
    extraYearCents: extra * 12,
    findings,
  };
}
