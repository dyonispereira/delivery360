import type { CustomerOrderHistoryItem, RebuyHint, TopItem } from './customer-insights';
/**
 * Carteira de clientes: score de 0 a 100 de cada cliente, com os fatores que somaram ou tiraram pontos.
 * Os pesos são da loja (Store.customerScoreWeights); vazio = o padrão abaixo.
 * Cancelamento por culpa da loja aparece no cliente, mas não tira ponto dele.
 */

/** Quem causou o cancelamento: o cliente, a loja, ou pagamento não feito (Pix/cartão que venceu). */
export type CancelCause = 'CUSTOMER' | 'STORE' | 'PAYMENT';
export const CANCEL_CAUSES: CancelCause[] = ['CUSTOMER', 'STORE', 'PAYMENT'];
export const CANCEL_CAUSE_LABELS: Record<CancelCause, string> = {
  CUSTOMER: 'Motivo do cliente',
  STORE: 'Motivo da loja',
  PAYMENT: 'Pagamento não feito',
};

/** Causa provável pela ocorrência do motoboy (ninguém atendeu, recusou, endereço não achado = cliente). */
export function causeFromDeliveryIssue(issue: string | null | undefined): CancelCause | null {
  return issue === 'CUSTOMER_ABSENT' || issue === 'CUSTOMER_REFUSED' || issue === 'ADDRESS_NOT_FOUND' ? 'CUSTOMER' : null;
}

export interface CustomerScoreWeights {
  /** Pontos de partida. */
  base: number;
  /** Por pedido entregue/concluído. */
  perOrder: number;
  /** Teto do que os pedidos somam. */
  perOrderCap: number;
  /** Por cancelamento causado pelo cliente (valor positivo, é tirado). */
  customerCancel: number;
  /** Por reclamação do motoboy (difícil de achar, demorou, ausente, grosseria, endereço errado). */
  complaint: number;
  /** Por elogio do motoboy ("Tudo certo"). */
  praise: number;
  /** Fiado vencido em aberto (uma vez). */
  fiadoOverdue: number;
  /** Sem pedir há mais de 60 dias (uma vez). */
  inactive: number;
}

export const DEFAULT_SCORE_WEIGHTS: CustomerScoreWeights = {
  base: 50,
  perOrder: 3,
  perOrderCap: 30,
  customerCancel: 10,
  complaint: 5,
  praise: 1,
  fiadoOverdue: 15,
  inactive: 10,
};

export const SCORE_WEIGHT_LABELS: Record<keyof CustomerScoreWeights, string> = {
  base: 'Pontos de partida',
  perOrder: 'Por pedido concluído (+)',
  perOrderCap: 'Máximo somado pelos pedidos',
  customerCancel: 'Por cancelamento do cliente (−)',
  complaint: 'Por reclamação do motoboy (−)',
  praise: 'Por "tudo certo" do motoboy (+)',
  fiadoOverdue: 'Fiado vencido (−)',
  inactive: 'Sem pedir há 60 dias (−)',
};

/** Pesos salvos pela loja, completados com o padrão (valores inválidos voltam ao padrão). */
export function scoreWeights(saved: unknown): CustomerScoreWeights {
  const out = { ...DEFAULT_SCORE_WEIGHTS };
  if (saved && typeof saved === 'object') {
    for (const k of Object.keys(out) as (keyof CustomerScoreWeights)[]) {
      const v = (saved as Record<string, unknown>)[k];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100) out[k] = Math.round(v);
    }
  }
  return out;
}

export interface CustomerScoreInput {
  completedOrders: number;
  customerCancels: number;
  storeCancels: number;
  complaints: number;
  praises: number;
  fiadoOverdueCents: number;
  /** Dias desde o último pedido (null = nunca pediu). */
  daysSinceLastOrder: number | null;
}

/** Faixas: 75+ Ótimo, 50+ Bom (cliente novo começa aqui), 30+ Atenção, abaixo de 30 Risco. */
export type ScoreBand = 'OTIMO' | 'BOM' | 'ATENCAO' | 'RISCO';
export const SCORE_BAND_LABELS: Record<ScoreBand, string> = { OTIMO: 'Ótimo', BOM: 'Bom', ATENCAO: 'Atenção', RISCO: 'Risco' };

export function scoreBand(score: number): ScoreBand {
  return score >= 75 ? 'OTIMO' : score >= 50 ? 'BOM' : score >= 30 ? 'ATENCAO' : 'RISCO';
}

export interface ScoreFactor {
  label: string;
  points: number;
}

export function customerScore(i: CustomerScoreInput, w: CustomerScoreWeights = DEFAULT_SCORE_WEIGHTS) {
  const factors: ScoreFactor[] = [{ label: 'Pontos de partida', points: w.base }];
  const orders = Math.min(w.perOrderCap, i.completedOrders * w.perOrder);
  if (orders) factors.push({ label: `${i.completedOrders} pedido(s) concluído(s)`, points: orders });
  if (i.praises && w.praise) factors.push({ label: `${i.praises} "tudo certo" do motoboy`, points: i.praises * w.praise });
  if (i.customerCancels && w.customerCancel) factors.push({ label: `${i.customerCancels} cancelamento(s) do cliente`, points: -i.customerCancels * w.customerCancel });
  if (i.complaints && w.complaint) factors.push({ label: `${i.complaints} reclamação(ões) do motoboy`, points: -i.complaints * w.complaint });
  if (i.fiadoOverdueCents > 0 && w.fiadoOverdue) factors.push({ label: 'Fiado vencido em aberto', points: -w.fiadoOverdue });
  if (i.daysSinceLastOrder != null && i.daysSinceLastOrder > 60 && w.inactive) factors.push({ label: `Sem pedir há ${i.daysSinceLastOrder} dias`, points: -w.inactive });
  if (i.storeCancels) factors.push({ label: `${i.storeCancels} cancelamento(s) da loja (não conta)`, points: 0 });
  const score = Math.max(0, Math.min(100, factors.reduce((s, f) => s + f.points, 0)));
  return { score, band: scoreBand(score), factors };
}

/** Linha da carteira de clientes. */
export interface CustomerWalletRow {
  id: string;
  name: string;
  phone: string;
  score: number;
  band: ScoreBand;
  completedOrders: number;
  spentCents: number;
  avgTicketCents: number;
  lastOrderAt: string | null;
  customerCancels: number;
  storeCancels: number;
  complaints: number;
  fiadoOpenCents: number;
  fiadoOverdueCents: number;
  /** Item que o cliente mais pede (pedidos concluídos). */
  favoriteItem: string | null;
}

export interface CustomerWalletDetail extends CustomerWalletRow {
  factors: ScoreFactor[];
  createdAt: string;
  /** Total de pedidos do cliente (a lista traz os mais recentes). */
  ordersTotal: number;
  orders: { id: string; number: number; createdAt: string; status: string; totalCents: number; origin: string; cancelCause: CancelCause | null; cancelNote: string | null; items: CustomerOrderHistoryItem[] }[];
  /** Itens mais pedidos por ele (pedidos concluídos). */
  topItems: TopItem[];
  rebuy: RebuyHint | null;
  /** Hora em que ele mais pede, no fuso da loja. */
  peakHour: number | null;
  /** Autorizou receber ofertas no WhatsApp. */
  marketingConsent: boolean;
  /** Mensagem pronta da oferta do item favorito (só com autorização). */
  rebuyMessage: string | null;
  feedbacks: { orderNumber: number; createdAt: string; courierName: string; tags: string[]; note: string | null }[];
}
