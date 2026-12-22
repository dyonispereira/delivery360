/**
 * Acerto do motoboy: o dinheiro que ele recebeu dos clientes e precisa devolver, menos o que ganhou
 * (entregas e gorjetas). Regras puras, usadas pela API; a tela só mostra o resultado.
 */

/** Entregas mais antigas que isso não entram no acerto (o valor delas segue em Contas a pagar). */
export const SETTLEMENT_WINDOW_DAYS = 60;

export const SETTLEMENT_PAYOUTS = ['DINHEIRO', 'PIX'] as const;
/** Como a loja paga quando é ela quem deve ao motoboy. */
export type SettlementPayout = (typeof SETTLEMENT_PAYOUTS)[number];

export interface SettlementOrder {
  status: string;
  paymentMethod: string;
  totalCents: number;
  viaPhone: boolean;
  /** Pedido por telefone: ainda não recebido no caixa ("Receber"). */
  paymentPending: boolean;
}

/**
 * O pedido foi entregue e ninguém prestou conta dele no caixa ainda. Só entram aqui pedidos com entrega concluída:
 * cancelado, então, é o que o iFood (ou outro app) cancelou depois de entregue. O cliente já tinha pago, e o dinheiro
 * continua com o motoboy (a devolução ao cliente fica em Contas a pagar).
 */
const stillWithCourier = (o: SettlementOrder) => (o.status === 'COMPLETED' || o.status === 'CANCELLED') && (!o.viaPhone || o.paymentPending);

/** Dinheiro deste pedido que está com o motoboy: o total pago pelo cliente (o troco já saiu dele). */
export function cashWithCourier(o: SettlementOrder): number {
  return stillWithCourier(o) && o.paymentMethod === 'CASH_ON_DELIVERY' ? o.totalCents : 0;
}

/** Passado na maquininha: só para conferir, não é dinheiro na mão do motoboy. */
export function cardWithCourier(o: SettlementOrder): number {
  return stillWithCourier(o) && o.paymentMethod === 'CARD_ON_DELIVERY' ? o.totalCents : 0;
}

/**
 * Quanto a loja ainda deve por esta entrega. O lançamento do financeiro (6.1) manda: se já foi pago ou
 * cancelado em Contas a pagar, não deve mais nada; se o valor foi corrigido lá, vale o corrigido.
 */
export function feeOwed(eventFeeCents: number, entry: { status: string; amountCents: number } | null | undefined): number {
  if (!entry) return eventFeeCents;
  return entry.status === 'OPEN' ? entry.amountCents : 0;
}

export interface SettlementTotals {
  cashCents: number;
  cardCents: number;
  feesCents: number;
  tipsCents: number;
  /** Positivo: o motoboy entrega para a loja. Negativo: a loja paga ao motoboy. */
  netCents: number;
}

export function settlementTotals(deliveries: { cashCents: number; cardCents: number; feeCents: number }[], tipsCents: number): SettlementTotals {
  const sum = (k: 'cashCents' | 'cardCents' | 'feeCents') => deliveries.reduce((t, d) => t + d[k], 0);
  const cashCents = sum('cashCents');
  const feesCents = sum('feeCents');
  return { cashCents, cardCents: sum('cardCents'), feesCents, tipsCents, netCents: cashCents - feesCents - tipsCents };
}

/** Nada a acertar: sem dinheiro para devolver e sem ganho a pagar. */
export const nothingToSettle = (t: SettlementTotals) => t.cashCents === 0 && t.feesCents === 0 && t.tipsCents === 0;

/**
 * O que muda na gaveta do caixa aberto. O dinheiro dos pedidos por telefone entra como venda recebida
 * (phoneCashCents); o do site e dos apps entra como suprimento, porque a venda já está no financeiro.
 * O que o motoboy ganhou sai como sangria. No fim a gaveta muda exatamente o que trocou de mão em dinheiro:
 * o saldo do acerto, ou zero quando a loja completa a diferença por Pix.
 */
export function drawerMoves(t: SettlementTotals, phoneCashCents: number, payout: SettlementPayout): { supplyCents: number; withdrawCents: number } {
  const earned = t.feesCents + t.tipsCents;
  return {
    supplyCents: t.cashCents - phoneCashCents,
    withdrawCents: payout === 'PIX' ? Math.min(earned, t.cashCents) : earned,
  };
}

/** Linha do acerto na tela da loja. */
export interface CourierSettlementDelivery {
  orderId: string;
  number: number;
  deliveredAt: string;
  customerName: string;
  paymentMethod: string;
  viaPhone: boolean;
  cashCents: number;
  cardCents: number;
  feeCents: number;
}

export interface CourierSettlementRow extends SettlementTotals {
  courier: { id: string; name: string; pixKey: string | null; active: boolean };
  /** Conta as entregas a partir daqui. */
  since: string;
  deliveries: CourierSettlementDelivery[];
  tipsCount: number;
}

export interface CourierSettlementDone extends SettlementTotals {
  id: string;
  courierName: string;
  deliveriesCount: number;
  payout: SettlementPayout | null;
  /** Entrou no caixa aberto (gaveta). */
  inCashSession: boolean;
  userName: string | null;
  createdAt: string;
}

export interface CourierSettlementView {
  /** Caixa aberto: o acerto entra na gaveta dele. */
  cashOpen: boolean;
  couriers: CourierSettlementRow[];
  recent: CourierSettlementDone[];
}
