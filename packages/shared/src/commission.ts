/**
 * Comissão da Restora360 por venda online (Pix e cartão pelo site).
 * O Asaas separa a comissão na hora (split) e manda para a carteira da Restora360; o resto fica com o restaurante.
 * Calculada sobre o valor que o cliente pagou. Dinheiro e maquininha não pagam comissão (não passam pelo Asaas).
 */
export interface CommissionRate {
  /** Percentual em pontos-base (250 = 2,5%). */
  bps: number;
  /** Valor fixo por venda, em centavos. */
  fixedCents: number;
}

/** Limite do percentual (20%) e do fixo (R$ 20,00), para ninguém digitar um valor absurdo. */
export const MAX_COMMISSION_BPS = 2000;
export const MAX_COMMISSION_FIXED_CENTS = 2000;
/** A comissão nunca passa de metade da venda: sobra para a taxa do Asaas e o split não é recusado. */
export const COMMISSION_CAP_SHARE = 0.5;

/** Quanto a Restora360 recebe nesta venda, em centavos. */
export function commissionCents(totalCents: number, rate: CommissionRate): number {
  if (totalCents <= 0) return 0;
  const raw = Math.round((totalCents * Math.max(0, rate.bps)) / 10_000) + Math.max(0, rate.fixedCents);
  return Math.min(raw, Math.floor(totalCents * COMMISSION_CAP_SHARE));
}

/** Taxa que vale para um plano: a do plano, se tiver; senão a padrão da rede (mesma ordem do CommissionService). */
export function planCommissionRate(
  plan: { commissionBps?: number | null; commissionFixedCents?: number | null } | null | undefined,
  defaultRate: CommissionRate,
): CommissionRate {
  if (plan && (plan.commissionBps != null || plan.commissionFixedCents != null)) {
    return { bps: plan.commissionBps ?? 0, fixedCents: plan.commissionFixedCents ?? 0 };
  }
  return { bps: defaultRate.bps, fixedCents: defaultRate.fixedCents };
}

/** O que não paga comissão (decisão de 21/12/2026). Mesmo texto no portal de vendas e na proposta do cliente. */
export const COMMISSION_FREE_SALES = 'Balcão, salão, totem, dinheiro e maquininha não pagam comissão.';

/** Frase da comissão para o cliente: diz a taxa e onde ela vale. */
export function commissionPitch(rate: CommissionRate): { title: string; text: string } {
  const label = commissionLabel(rate);
  if (label === 'sem comissão') return { title: 'Sem comissão por venda', text: 'A Restora360 cobra só a mensalidade.' };
  return {
    title: 'Comissão só no que é pago online',
    text: `${label} por venda paga no site (Pix ou cartão). ${COMMISSION_FREE_SALES}`,
  };
}

/** "2,5% + R$ 0,50", "2%", "R$ 0,99" ou "sem comissão". */
export function commissionLabel(rate: CommissionRate): string {
  const pct = rate.bps > 0 ? `${(rate.bps / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%` : '';
  const fixed = rate.fixedCents > 0 ? `R$ ${(rate.fixedCents / 100).toFixed(2).replace('.', ',')}` : '';
  return [pct, fixed].filter(Boolean).join(' + ') || 'sem comissão';
}
