import type { CourierFeedbackTag } from './customer-feedback';
/** Tipos e rótulos do módulo Cardápio e pedidos, usados pela web e pelos apps. */

/** DINE_IN = salão (lançado pelo garçom na mesa). COUNTER = venda de balcão (PDV). */
export type OrderType = 'DELIVERY' | 'PICKUP' | 'DINE_IN' | 'COUNTER';
export type OrderStatus = 'AWAITING_PAYMENT' | 'PAID' | 'IN_PREPARATION' | 'READY' | 'OUT_FOR_DELIVERY' | 'COMPLETED' | 'CANCELLED';
/** APP_ONLINE = pago dentro do app de delivery (iFood, 99Food, Keeta); o app repassa depois. */
export type PaymentMethod = 'PIX' | 'CREDIT_CARD' | 'CASH_ON_DELIVERY' | 'CARD_ON_DELIVERY' | 'APP_ONLINE' | 'FIADO';
export type PaymentStatus = 'PENDING' | 'PAID' | 'FAILED' | 'EXPIRED' | 'REFUNDED';

export const TIP_MIN_CENTS = 500;
export const TIP_MAX_CENTS = 20_000;

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  AWAITING_PAYMENT: 'Aguardando pagamento',
  PAID: 'Pedido recebido',
  IN_PREPARATION: 'Em preparo',
  READY: 'Pronto',
  OUT_FOR_DELIVERY: 'Saiu para entrega',
  COMPLETED: 'Entregue',
  CANCELLED: 'Cancelado',
};

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  PIX: 'PIX',
  CREDIT_CARD: 'Cartão de crédito (online)',
  CASH_ON_DELIVERY: 'Dinheiro na entrega',
  CARD_ON_DELIVERY: 'Cartão na entrega (maquininha)',
  APP_ONLINE: 'Pago no app',
  FIADO: 'Fiado (a prazo)',
};

/** Centavos -> "R$ 12,50". */
export function formatBRL(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

/**
 * Valor digitado em reais -> centavos. Retorna null se inválido.
 * "12,50", "12.50" e "12" -> 1250; "1.250,50" -> 125050.
 * Sem vírgula, ponto seguido de grupos de 3 números é milhar (jeito brasileiro): "1.000" -> 100000, "1.250" -> 125000.
 */
export function parseBRL(input: string): number | null {
  const clean = input.replace(/[^\d,.-]/g, '').trim();
  if (!clean) return null;
  const normalized = clean.includes(',')
    ? clean.replace(/\./g, '').replace(',', '.')
    : /^\d{1,3}(\.\d{3})+$/.test(clean)
      ? clean.replace(/\./g, '')
      : clean;
  const value = Number(normalized);
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.round(value * 100);
}

export interface PublicOption {
  id: string;
  name: string;
  priceCents: number;
  available: boolean;
  /** No combo: o produto do cardápio que esta opção representa (para mostrar a foto). */
  productId?: string | null;
  /** Foto do adicional (ou do produto ligado, no combo). */
  imageUrl?: string | null;
}
export interface PublicOptionGroup {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  options: PublicOption[];
}
export interface PublicProduct {
  id: string;
  name: string;
  description: string | null;
  /** Preço de hoje (já com a promoção). */
  priceCents: number;
  /** Na promoção: o preço normal, para mostrar riscado. */
  listPriceCents: number | null;
  /** Na promoção: quando ela acaba (null = sem data). */
  promoEndsAt: string | null;
  imageUrl: string | null;
  available: boolean;
  /** Combo: as etapas são os grupos de opções. */
  isCombo?: boolean;
  /** Combo: quanto sairiam os itens comprados separados (null se não compensa mostrar). */
  comboSeparateCents?: number | null;
  optionGroups: PublicOptionGroup[];
}
export interface PublicStore {
  store: {
    slug: string;
    displayName: string;
    description: string | null;
    logoUrl: string | null;
    coverUrl: string | null;
    whatsapp: string | null;
    isOpen: boolean;
    /** Fechada pelo botão "Fechar cardápio digital": consulta o cardápio, mas não finaliza pedido (nem agendado). */
    digitalMenuPaused?: boolean;
    /** Fechada pelo horário automático: quando abre (ISO). */
    opensAt?: string | null;
    acceptsDelivery: boolean;
    acceptsPickup: boolean;
    minOrderCents: number;
    paymentMethods: PaymentMethod[];
    /** O Pix desta loja pede CPF (exigência do Asaas). */
    pixNeedsDocument?: boolean;
    estimatedMinutes: number;
    /** Fuso da loja (IANA). Os horários da página saem nele. */
    timezone?: string;
    /** Pedido agendado: dias e horários (ISO) que o cliente pode escolher agora. null = loja não agenda. */
    schedule?: { days: { date: string; label: string; slots: string[] }[] } | null;
    /** Nota média das avaliações (null com menos de 3 avaliações). */
    rating: { average: number; count: number } | null;
    /** Pergunta o aniversário no carrinho (mensagem de parabéns no WhatsApp ligada). */
    askBirthday?: boolean;
    /** Meta Pixel e Google Analytics 4 do restaurante. null = desligado. */
    tracking?: { metaPixelId: string | null; gaMeasurementId: string | null };
    /** Taxa por distância (raio). null = taxa por bairro. */
    deliveryByDistance?: {
      tiers: { upToKm: number; feeCents: number }[];
      maxKm: number;
      /** Dá para achar a localização pelo endereço digitado (sem isso, só pela localização do celular). */
      addressLookup: boolean;
    } | null;
    /** Cidade da loja ("Sinop - MT"). */
    city?: string | null;
  };
  categories: { id: string; name: string; products: PublicProduct[] }[];
  /** Produtos mais pedidos nos últimos 30 dias, do mais para o menos pedido. */
  topProductIds: string[];
  /** "Peça também" no carrinho: do maior para o menor lucro por real vendido. */
  upsellProductIds: string[];
  /** Bairros atendidos, com a cidade de cada um (vazia = loja sem cidade). */
  zones: { id: string; name: string; city?: string; feeCents: number }[];
  /** Cupons que a loja mostra para todos (os outros só com o código). */
  coupons: PublicCoupon[];
  /** Descontos especiais automáticos (impulso Restora360): o cliente não faz nada, o carrinho já desconta. */
  offers: PublicOffer[];
  /** Banners das campanhas: divulgação da rede intercalada com as ofertas da loja. */
  banners: PublicBanner[];
}

export interface PublicBanner {
  id: string;
  title: string;
  subtitle: string | null;
  imageUrl: string;
  /** Cupom da campanha: tocar no banner já aplica no carrinho. */
  couponCode: string | null;
  label: string | null;
  /** true = divulgação da Restora360 em todas as lojas. */
  network: boolean;
  /** A arte já tem o texto: mostrar a imagem inteira, sem título por cima. */
  fullArt?: boolean;
  /** Empresa (de outro ramo) que patrocina o banner ("Oferecimento"). */
  sponsorName?: string | null;
}

export interface PublicOffer {
  /** "R$ 8,00 off em Calabresa". */
  label: string;
  type: 'PERCENT' | 'FIXED' | 'FREE_DELIVERY';
  /** Vazio = vale para o pedido inteiro. */
  productIds: string[];
  minOrderCents: number;
  firstOrderOnly: boolean;
  weekdays: number[];
  endsAt: string | null;
}

export interface PublicCoupon {
  code: string;
  /** "15% off até R$ 20,00 acima de R$ 50,00". */
  label: string;
  description: string | null;
  type: 'PERCENT' | 'FIXED' | 'FREE_DELIVERY';
  /** Só vale para estes produtos ou combos (vazio = pedido inteiro). */
  productIds: string[];
  minOrderCents: number;
  firstOrderOnly: boolean;
  /** Dias em que vale (0 = domingo). Vazio = todos. */
  weekdays: number[];
  endsAt: string | null;
}

/** Conta do carrinho calculada pelo servidor (com cupom). */
export interface OrderQuote {
  subtotalCents: number;
  promoDiscountCents: number;
  deliveryFeeCents: number;
  discountCents: number;
  /** promoExcluded: o cupom não vale nos itens em promoção do carrinho. */
  coupon: { code: string; label: string; discountCents: number; promoExcluded: boolean } | null;
  /** Desconto especial automático (impulso Restora360), somado ao cupom. */
  platformDiscountCents: number;
  /** Fidelidade: saldo do cliente, clube, prêmio escolhido e indicação. */
  loyalty?: QuoteLoyalty;
  totalCents: number;
  /** Entrega sem bairro escolhido: a taxa ainda não entrou. */
  zonePending: boolean;
  /** Taxa por distância: metros da loja até o cliente (null = por bairro). */
  distanceMeters?: number | null;
}

export interface QuoteLoyalty {
  points: number;
  level: { name: string; discountBps: number; freeDelivery: boolean } | null;
  clubDiscountCents: number;
  /** O cliente tem nível, mas usou cupom (não soma). */
  clubBlockedByCoupon: boolean;
  reward: { id: string; name: string; discountCents: number; points: number } | null;
  referralDiscountCents: number;
  /** Por que a indicação não entrou (null = entrou ou não veio código). */
  referralNote: string | null;
  /** Cashback: saldo do cliente e quanto entra neste pedido (se ele marcou para usar). */
  cashback?: { enabled: boolean; balanceCents: number; usedCents: number; bps: number; minOrderCents: number; note: string | null };
  totalCents: number;
  /** Tem telefone, mas o WhatsApp não foi confirmado: pontos e cashback só aparecem depois do código. */
  confirmNeeded?: boolean;
}

export type RewardType = 'FIXED' | 'FREE_DELIVERY' | 'PRODUCT';

/** Programa de fidelidade como a loja mostra. */
export interface PublicLoyalty {
  program: {
    pointsEnabled: boolean;
    pointsPerReal: number;
    expireDays: number;
    rewards: { id: string; name: string; pointsCost: number; type: RewardType; valueCents: number; productId: string | null; minOrderCents: number }[];
    levels: { name: string; minPoints: number; discountBps: number; freeDelivery: boolean }[];
    referral: { friendCents: number; minOrderCents: number; referrerPoints: number } | null;
    cashback?: { bps: number; expireDays: number; minOrderCents: number } | null;
  } | null;
  customer: {
    points: number;
    cashbackCents?: number;
    earned12m?: number;
    level: { name: string; discountBps: number; freeDelivery: boolean } | null;
    next: { name: string; missing: number } | null;
    known: boolean;
  } | null;
  /** Veio telefone sem a confirmação do WhatsApp: o saldo só aparece depois do código. */
  confirmNeeded?: boolean;
}

export interface OrderTracking {
  trackingCode: string;
  /** Pedido por telefone: código de entrega sorteado (vazio = 4 últimos números do telefone). */
  deliveryCode?: string | null;
  /** Só na criação: o número já tinha cadastro e o aniversário/ofertas só salvam depois de confirmar o WhatsApp. */
  preferencesPending?: boolean;
  number: number;
  status: OrderStatus;
  type: OrderType;
  createdAt: string;
  /** Pedido agendado: quando o cliente quer receber/retirar. */
  scheduledFor?: string | null;
  customerName: string;
  address: { street: string; number: string; complement: string | null; zone: string } | null;
  items: {
    /** Para o "Pedir de novo" (null se o produto foi apagado). */
    productId: string | null;
    name: string;
    quantity: number;
    unitPriceCents: number;
    totalCents: number;
    notes: string | null;
    options: { optionId: string | null; groupName: string; name: string; priceCents: number }[];
  }[];
  subtotalCents: number;
  /** Economia com preço de/por. */
  promoDiscountCents: number;
  /** Desconto do cupom. */
  discountCents: number;
  couponCode: string | null;
  /** Desconto especial automático. */
  platformDiscountCents: number;
  /** Fidelidade: prêmio por pontos, clube e indicação (soma em loyaltyDiscountCents). */
  loyaltyDiscountCents?: number;
  rewardName?: string | null;
  rewardDiscountCents?: number;
  pointsSpent?: number;
  clubLevelName?: string | null;
  clubDiscountCents?: number;
  referralDiscountCents?: number;
  cashbackUsedCents?: number;
  loyalty?: {
    pointsEnabled: boolean;
    /** Pontos deste pedido (ganhos, ou a ganhar quando for entregue). */
    orderPoints: number;
    orderPointsEarned: boolean;
    /** Saldo do cliente; null quando o pedido não foi feito com o WhatsApp confirmado. */
    balance: number | null;
    referral: { code: string; friendCents: number; referrerPoints: number; minOrderCents: number } | null;
    /** Cashback deste pedido (ganho, ou a ganhar quando for entregue) e o saldo. */
    cashback?: { orderCents: number; earned: boolean; balanceCents: number | null; expireDays: number } | null;
  } | null;
  deliveryFeeCents: number;
  totalCents: number;
  paymentMethod: PaymentMethod;
  changeForCents: number | null;
  payment: { status: PaymentStatus; pixCopyPaste: string | null; pixQrImage?: string | null; pixCheckoutUrl?: string | null; /** Cartão: mostra o formulário do cartão na página do pedido (checkout transparente). */ cardForm?: boolean; /** Mercado Pago: chave pública para trocar o cartão por um token no navegador. */ cardPublicKey?: string | null; expiresAt: string | null; canSimulate: boolean } | null;
  history: { status: OrderStatus; createdAt: string }[];
  store: { slug: string; displayName: string; whatsapp: string | null; estimatedMinutes: number; timezone?: string } | null;
  courierName: string | null;
  /** Posição ao vivo do motoboy (null fora da entrega ou sem sinal recente). */
  courierLocation: { lat: number; lng: number; at: string } | null;
  /** Mapa da entrega: loja e endereço do cliente (null em retirada, mesa ou pedido encerrado). */
  map?: { store: { lat: number; lng: number } | null; destination: { lat: number; lng: number } | null } | null;
  /** O motoboy não conseguiu entregar e o restaurante ainda vai decidir (reenviar ou cancelar). */
  deliveryIssue: boolean;
  /** Avaliação já feita (null = ainda pode avaliar, se o pedido foi concluído). */
  rating: OrderRating | null;
  canRate: boolean;
  /** Primeiro nome do motoboy que entregou (para a gorjeta). */
  tipCourierName: string | null;
  canTip: boolean;
  tip: { status: PaymentStatus; amountCents: number; pixCopyPaste: string | null; pixQrImage?: string | null; expiresAt: string | null; canSimulate: boolean } | null;
}

// ---------- Entregas: ocorrências e avaliação ----------

export type DeliveryFailReason = 'ADDRESS_NOT_FOUND' | 'CUSTOMER_ABSENT' | 'CUSTOMER_REFUSED' | 'OTHER';

export const DELIVERY_FAIL_LABELS: Record<DeliveryFailReason, string> = {
  ADDRESS_NOT_FOUND: 'Endereço não localizado',
  CUSTOMER_ABSENT: 'Cliente não atende / ninguém no local',
  CUSTOMER_REFUSED: 'Cliente recusou / não quer mais o pedido',
  OTHER: 'Outro motivo',
};

/** Uma tentativa de entrega registrada pelo motoboy (não pode ser alterada por ele depois). */
export interface DeliveryAttemptInfo {
  id: string;
  outcome: 'DELIVERED' | 'FAILED';
  failReason: DeliveryFailReason | null;
  note: string | null;
  receiverName: string | null;
  code: string | null;
  courierName: string;
  courierPlate: string | null;
  /** Como foi com o cliente, na visão do motoboy (ver COURIER_FEEDBACK_TAGS). */
  customerTags: CourierFeedbackTag[];
  customerNote: string | null;
  /** Item 07: entregue fora da ordem sugerida pelo GPS (código de OUT_OF_ORDER_REASONS). */
  outOfOrderReason?: string | null;
  outOfOrderNote?: string | null;
  batchNumber: number | null;
  lat: number | null;
  lng: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface OrderRating {
  store: number;
  delivery: number | null;
  comment: string | null;
  at: string;
}

export const RATING_LABELS = ['', 'Péssimo', 'Ruim', 'Regular', 'Bom', 'Excelente'] as const;
