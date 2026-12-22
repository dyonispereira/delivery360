/** Por onde o restaurante recebe as vendas pagas online. O vendedor pergunta no fechamento da venda. */
export const PAYMENT_PROVIDERS = ['asaas', 'mercadopago'] as const;
export type PaymentProviderChoice = (typeof PAYMENT_PROVIDERS)[number];
export const PAYMENT_PROVIDER_LABELS: Record<PaymentProviderChoice, string> = { asaas: 'Asaas', mercadopago: 'Mercado Pago' };
export const paymentProviderLabel = (p?: string | null) => PAYMENT_PROVIDER_LABELS[p as PaymentProviderChoice] ?? null;
