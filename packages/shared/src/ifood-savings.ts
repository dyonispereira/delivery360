import { commissionCents, type CommissionRate } from './commission';

/**
 * Economia com o iFood: quanto o restaurante deixou de pagar ao iFood porque o pedido veio pelo canal próprio
 * (cardápio digital, WhatsApp ou telefone) em vez do app.
 *
 * É uma estimativa: aplica nos pedidos próprios de entrega e retirada a taxa que o iFood cobraria
 * (comissão sobre os itens + taxa do pagamento online) e desconta a comissão da Restora360, que só existe
 * no que foi pago online pelo site (Pix e cartão pelo Asaas).
 * Balcão, totem e salão ficam de fora: esse cliente não pediria pelo iFood.
 */

/**
 * Taxas usadas quando a loja não preencheu o iFood em "Canais de venda": plano Básico (entrega própria),
 * 12% sobre os itens e 3,2% do pagamento online. É o plano mais barato do iFood, para não exagerar a economia.
 */
export const IFOOD_DEFAULT_COMMISSION_BPS = 1200;
export const IFOOD_DEFAULT_PAYMENT_FEE_BPS = 320;

export interface SavingsOrder {
  type: 'DELIVERY' | 'PICKUP' | 'DINE_IN' | 'COUNTER';
  channel: 'LOJA' | 'IFOOD' | 'FOOD99' | 'KEETA';
  status: string;
  /** Pedido do totem (vai como balcão). */
  fromTotem?: boolean;
  subtotalCents: number;
  discountCents: number;
  totalCents: number;
  paymentMethod: string;
}

export interface IfoodRates {
  commissionBps: number;
  paymentFeeBps: number;
}

export interface IfoodSavings {
  /** Pedidos próprios de entrega e retirada que entraram na conta. */
  orders: number;
  /** O que esses clientes pagaram. */
  salesCents: number;
  /** O que o iFood cobraria nesses pedidos. */
  ifoodCents: number;
  /** Comissão da Restora360 nesses pedidos (só os pagos online). */
  restoraCents: number;
  /** ifoodCents − restoraCents (nunca negativo). */
  savedCents: number;
}

/** Pago online pelo site (Asaas): o único pagamento com comissão da Restora360. */
export function isOnlinePayment(method: string): boolean {
  return method === 'PIX' || method === 'CREDIT_CARD';
}

/** Pedido que conta: canal próprio, entrega ou retirada, não cancelado. */
export function countsForIfoodSavings(o: SavingsOrder): boolean {
  return o.channel === 'LOJA' && (o.type === 'DELIVERY' || o.type === 'PICKUP') && !o.fromTotem && o.status !== 'CANCELLED';
}

/** Taxa do iFood num pedido: comissão sobre os itens (já com desconto) + taxa do pagamento online sobre o total. */
export function ifoodFeeCents(o: Pick<SavingsOrder, 'subtotalCents' | 'discountCents' | 'totalCents'>, rates: IfoodRates): number {
  const items = Math.max(0, o.subtotalCents - Math.max(0, o.discountCents));
  const commission = Math.round((items * Math.max(0, rates.commissionBps)) / 10_000);
  const payment = Math.round((Math.max(0, o.totalCents) * Math.max(0, rates.paymentFeeBps)) / 10_000);
  return commission + payment;
}

export function ifoodSavings(orders: SavingsOrder[], rates: IfoodRates, restoraRate: CommissionRate): IfoodSavings {
  let count = 0;
  let sales = 0;
  let ifood = 0;
  let restora = 0;
  for (const o of orders) {
    if (!countsForIfoodSavings(o)) continue;
    count += 1;
    sales += Math.max(0, o.totalCents);
    ifood += ifoodFeeCents(o, rates);
    if (isOnlinePayment(o.paymentMethod)) restora += commissionCents(o.totalCents, restoraRate);
  }
  return { orders: count, salesCents: sales, ifoodCents: ifood, restoraCents: restora, savedCents: Math.max(0, ifood - restora) };
}

/** "12% + 3,2%". */
export function ifoodRatesLabel(r: IfoodRates): string {
  const pct = (bps: number) => `${(bps / 100).toLocaleString('pt-BR', { maximumFractionDigits: 2 })}%`;
  return r.paymentFeeBps > 0 ? `${pct(r.commissionBps)} + ${pct(r.paymentFeeBps)}` : pct(r.commissionBps);
}
