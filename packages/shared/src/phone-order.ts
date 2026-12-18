import type { OrderType, PaymentMethod } from './orders';

/**
 * Pedido por telefone no PDV: o atendente monta os itens e escolhe Retirada no balcão ou Entrega.
 * A origem ("Telefone") e a modalidade (retirada/entrega) são campos separados no pedido.
 */

export type PhoneOrderType = Extract<OrderType, 'PICKUP' | 'DELIVERY'>;

/** Pagar agora (Pix ou cartão no link seguro) ou no local (na retirada/entrega). */
export type PhonePayMoment = 'NOW' | 'ON_SITE';

/** Formas de cada momento. Cartão online = o cliente digita o cartão na página segura do pedido. */
export const PHONE_PAY_OPTIONS: Record<PhonePayMoment, { method: PaymentMethod; label: string }[]> = {
  NOW: [
    { method: 'PIX', label: 'Pix (QR Code / copia e cola)' },
    { method: 'CREDIT_CARD', label: 'Link seguro do cartão' },
  ],
  ON_SITE: [
    { method: 'CASH_ON_DELIVERY', label: 'Dinheiro' },
    { method: 'CARD_ON_DELIVERY', label: 'Cartão ou Pix na maquininha' },
    { method: 'FIADO', label: 'Fiado (anotar na conta do cliente)' },
  ],
};

/** Texto do botão que fecha o atendimento. */
export function phoneOrderAction(type: PhoneOrderType, moment: PhonePayMoment, method?: PaymentMethod): string {
  if (moment === 'NOW') return 'Gerar cobrança';
  if (method === 'FIADO') return 'Registrar pedido no fiado';
  return type === 'DELIVERY' ? 'Registrar pedido e cobrar na entrega' : 'Registrar pedido e cobrar na retirada';
}

export interface PhoneAddressInput {
  street?: string | null;
  number?: string | null;
  /** Bairro da lista (taxa por bairro) ou digitado (taxa por distância). */
  zoneId?: string | null;
  neighborhood?: string | null;
}

/**
 * O que falta para a entrega poder sair: nome, contato e endereço suficiente para o motoboy.
 * Complemento, referência, CEP e cidade são opcionais. Vazio = pode confirmar.
 */
export function phoneOrderMissing(
  type: PhoneOrderType,
  data: { name?: string | null; phone?: string | null; address?: PhoneAddressInput | null },
): string[] {
  const missing: string[] = [];
  const filled = (v?: string | null) => !!v && v.trim().length > 0;
  const digits = (data.phone ?? '').replace(/\D/g, '');
  if (type === 'PICKUP') {
    // Retirada: nome para chamar no balcão e o telefone da ligação, para avisar se precisar.
    if (!filled(data.name)) missing.push('nome para chamada');
    if (digits.length < 10) missing.push('telefone com DDD');
    return missing;
  }
  if (!filled(data.name) || (data.name ?? '').trim().length < 2) missing.push('nome completo');
  if (digits.length < 10) missing.push('WhatsApp/telefone com DDD');
  const a = data.address ?? {};
  if (!filled(a.street)) missing.push('rua');
  if (!filled(a.number)) missing.push('número');
  if (!filled(a.zoneId) && !filled(a.neighborhood)) missing.push('bairro');
  return missing;
}

export interface PaymentSituationInput {
  totalCents: number;
  paymentMethod: PaymentMethod;
  /** Situação do pagamento (o mais recente do pedido). */
  paymentStatus: 'PENDING' | 'PAID' | 'FAILED' | 'EXPIRED' | 'REFUNDED' | null;
  changeForCents?: number | null;
  /** Situação do pedido: Pix/cartão online só sai de "aguardando pagamento" quando o provedor confirma. */
  orderStatus?: string | null;
}

export interface PaymentSituation {
  /** Pago (online confirmado, pago no app ou recebido no caixa): nada a cobrar. */
  paid: boolean;
  /** "Pago", "Cobrar R$ ...", "Aguardando pagamento online". */
  label: string;
  /** Quanto o motoboy (ou o balcão) cobra do cliente. 0 = nada. */
  toCollectCents: number;
  /** Dinheiro: troco a levar (troco para R$ 50 num pedido de R$ 42 = R$ 8). */
  changeCents: number;
  /** Forma escolhida pelo cliente. */
  methodLabel: string;
}

const brl = (c: number) => `R$ ${(c / 100).toFixed(2).replace('.', ',')}`;
const ONLINE: PaymentMethod[] = ['PIX', 'CREDIT_CARD'];

/**
 * Situação do pagamento para quem entrega ou entrega no balcão. Separa a forma escolhida
 * do pagamento pendente e do confirmado: link enviado não é pagamento recebido.
 */
export function paymentSituation(o: PaymentSituationInput): PaymentSituation {
  const methodLabel = {
    PIX: 'Pix online',
    CREDIT_CARD: 'Cartão online',
    CASH_ON_DELIVERY: 'Dinheiro',
    CARD_ON_DELIVERY: 'Cartão/Pix na maquininha',
    FIADO: 'Fiado',
    APP_ONLINE: 'Pago no app',
  }[o.paymentMethod];
  // Fiado: a dívida fica na conta do cliente; ninguém cobra na porta nem no balcão.
  if (o.paymentMethod === 'FIADO') {
    return { paid: true, label: 'Fiado: não cobrar (fica na conta do cliente)', toCollectCents: 0, changeCents: 0, methodLabel };
  }
  const onlineConfirmed = ONLINE.includes(o.paymentMethod) && !!o.orderStatus && o.orderStatus !== 'AWAITING_PAYMENT' && o.orderStatus !== 'CANCELLED';
  if (o.paymentMethod === 'APP_ONLINE' || o.paymentStatus === 'PAID' || onlineConfirmed) {
    return { paid: true, label: 'Pago', toCollectCents: 0, changeCents: 0, methodLabel };
  }
  if (ONLINE.includes(o.paymentMethod)) {
    // Online ainda não confirmado pelo provedor: não manda cobrar de novo na porta.
    return { paid: false, label: 'Aguardando pagamento online', toCollectCents: 0, changeCents: 0, methodLabel };
  }
  const changeCents = o.paymentMethod === 'CASH_ON_DELIVERY' && o.changeForCents && o.changeForCents > o.totalCents ? o.changeForCents - o.totalCents : 0;
  return { paid: false, label: `Cobrar ${brl(o.totalCents)}`, toCollectCents: o.totalCents, changeCents, methodLabel };
}
