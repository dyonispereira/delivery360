import type { MpOrder } from './mercadopago.client';

export type PointKind = 'DEBIT' | 'CREDIT' | 'PIX';
export type PointStatus = 'PENDING' | 'PAID' | 'FAILED' | 'CANCELLED' | 'REFUNDING' | 'REFUNDED';

/** A cobrança some da máquina depois deste tempo sem ninguém passar o cartão. */
export const POINT_EXPIRATION = 'PT10M';

export const UF_NAMES: Record<string, string> = {
  AC: 'Acre', AL: 'Alagoas', AP: 'Amapá', AM: 'Amazonas', BA: 'Bahia', CE: 'Ceará', DF: 'Distrito Federal', ES: 'Espírito Santo', GO: 'Goiás',
  MA: 'Maranhão', MT: 'Mato Grosso', MS: 'Mato Grosso do Sul', MG: 'Minas Gerais', PA: 'Pará', PB: 'Paraíba', PR: 'Paraná', PE: 'Pernambuco',
  PI: 'Piauí', RJ: 'Rio de Janeiro', RN: 'Rio Grande do Norte', RS: 'Rio Grande do Sul', RO: 'Rondônia', RR: 'Roraima', SC: 'Santa Catarina',
  SP: 'São Paulo', SE: 'Sergipe', TO: 'Tocantins',
};

const STATUS: Record<string, PointStatus> = { processed: 'PAID', failed: 'FAILED', canceled: 'CANCELLED', expired: 'CANCELLED', refunded: 'REFUNDED' };

/** Situação da cobrança a partir da order. Situação nova ou desconhecida = ainda esperando. */
export function readPointOrder(o: MpOrder): { status: PointStatus; detail: string | null; kind: PointKind | null; cardBrand: string | null; installments: number | null } {
  const p = o.transactions?.payments?.at(-1);
  const type = p?.payment_method?.type ?? '';
  const status = STATUS[o.status] ?? 'PENDING';
  // Order recusada traz o motivo no pagamento; as outras, na própria order.
  const detail = (status === 'FAILED' ? p?.status_detail : o.status === 'expired' ? 'expired' : (o.status_detail ?? o.status)) ?? null;
  const kind: PointKind | null = type === 'debit_card' ? 'DEBIT' : type === 'credit_card' ? 'CREDIT' : ['qr', 'bank_transfer', 'account_money'].includes(type) ? 'PIX' : null;
  return { status, detail, kind, cardBrand: p?.payment_method?.id ?? null, installments: p?.payment_method?.installments ?? null };
}

/**
 * A situação pode mudar de `from` para `to`? O dinheiro manda: pago nunca volta a esperando ou cancelado por
 * um aviso atrasado, e devolvido é definitivo.
 */
export function canMovePoint(from: string, to: PointStatus) {
  if (from === 'REFUNDED') return false;
  if (from === 'PAID' || from === 'REFUNDING') return to === 'REFUNDED';
  // Recusada, cancelada ou vencida não reabre por aviso atrasado; mas se foi paga, vale o pagamento.
  if (from === 'FAILED' || from === 'CANCELLED') return to !== 'PENDING';
  return true;
}

const REASONS: Record<string, string> = {
  insufficient_amount: 'Cartão sem limite ou saldo suficiente.',
  bad_filled_card_data: 'Dados ou senha do cartão não conferem.',
  required_call_for_authorize: 'O banco pediu autorização do cliente.',
  card_disabled: 'Cartão desativado pelo banco.',
  high_risk: 'O Mercado Pago recusou por segurança.',
  invalid_installments: 'Este cartão não aceita esse parcelamento.',
  max_attempts_exceeded: 'Muitas tentativas com este cartão.',
  processing_error: 'Falha na hora de processar.',
};

/** Texto do caixa para a situação da cobrança. */
export function pointMessage(status: string, detail: string | null): string {
  if (status === 'PAID') return detail === 'partial_refund' ? 'Pagamento aprovado, com parte já estornada na maquininha.' : 'Pagamento aprovado.';
  if (status === 'REFUNDED') return 'Valor devolvido ao cliente.';
  if (status === 'REFUNDING') return 'Devolução em andamento.';
  if (detail === 'not_sent') return 'A cobrança não chegou à maquininha. Pode tentar de novo.';
  if (status === 'FAILED') return `${REASONS[detail ?? ''] ?? 'Pagamento recusado.'} Tente de novo ou use outro cartão.`;
  if (status === 'CANCELLED') return detail === 'expired' ? 'O tempo na maquininha acabou sem pagamento.' : 'Cobrança cancelada.';
  if (detail === 'action_required' || detail === 'check_on_terminal') return 'Confira a tela da maquininha: ela pede uma confirmação.';
  if (detail === 'verifying') return 'Verificando se a cobrança chegou à maquininha. Não cobre de novo ainda.';
  if (detail === 'stone_list') return 'Na lista da maquininha. Abra este pedido nela e peça o cartão ao cliente.';
  if (detail === 'stone_direct') return 'Na tela da maquininha. Peça para o cliente aproximar, inserir ou passar o cartão.';
  if (detail === 'stone_partial') return 'Entrou uma parte. Passe o restante na maquininha ou encerre com o que já foi pago.';
  if (detail === 'at_terminal') return 'Na tela da maquininha. Peça para o cliente aproximar, inserir ou passar o cartão.';
  return 'Enviando para a maquininha...';
}
