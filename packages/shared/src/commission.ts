/**
 * Comissão da Delivery360 por venda online (Pix e cartão pelo site).
 * O Asaas separa a comissão na hora (split) e manda para a carteira da Delivery360; o resto fica com o restaurante.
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

/** Quanto a Delivery360 recebe nesta venda, em centavos. */
export function commissionCents(totalCents: number, rate: CommissionRate): number {
  if (totalCents <= 0) return 0;
  const raw = Math.round((totalCents * Math.max(0, rate.bps)) / 10_000) + Math.max(0, rate.fixedCents);
  return Math.min(raw, Math.floor(totalCents * COMMISSION_CAP_SHARE));
}

/** "2,5% + R$ 0,50", "2%", "R$ 0,99" ou "sem comissão". */
export function commissionLabel(rate: CommissionRate): string {
  const pct = rate.bps > 0 ? `${(rate.bps / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%` : '';
  const fixed = rate.fixedCents > 0 ? `R$ ${(rate.fixedCents / 100).toFixed(2).replace('.', ',')}` : '';
  return [pct, fixed].filter(Boolean).join(' + ') || 'sem comissão';
}
