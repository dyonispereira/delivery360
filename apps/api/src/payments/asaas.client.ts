import { GatewayError } from './gateway-error';

/** Erro devolvido pela API do Asaas, com a mensagem dela (em português). */
export class AsaasError extends GatewayError {}

/**
 * Avisos de cobrança que a conta do restaurante manda: pagamento (confirmado/recebido), estorno e chargeback
 * (contestação no cartão). Sem os de estorno, venda devolvida continuava como receita.
 */
export const PAYMENT_WEBHOOK_EVENTS = [
  'PAYMENT_RECEIVED',
  'PAYMENT_CONFIRMED',
  'PAYMENT_REFUNDED',
  'PAYMENT_PARTIALLY_REFUNDED',
  'PAYMENT_CHARGEBACK_REQUESTED',
  'PAYMENT_CHARGEBACK_DISPUTE',
  'PAYMENT_AWAITING_CHARGEBACK_REVERSAL',
];

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

export const ASAAS_URL = { sandbox: 'https://api-sandbox.asaas.com/v3', production: 'https://api.asaas.com/v3' };

export interface AsaasPayment {
  id: string;
  status: string;
  value: number;
  netValue?: number;
  billingType: string;
  /** Página de pagamento do Asaas (fatura); no cartão, é onde o cliente digita os dados. */
  invoiceUrl?: string;
  deleted?: boolean;
  externalReference?: string | null;
}

export interface CardData {
  holderName: string;
  number: string;
  expiryMonth: string;
  expiryYear: string;
  ccv: string;
}

export interface CardHolder {
  name: string;
  email: string;
  cpfCnpj: string;
  postalCode: string;
  addressNumber: string;
  mobilePhone: string;
}

/**
 * Cliente mínimo da API v3 do Asaas (só o que o Pix e o cartão da loja usam).
 * Docs: https://docs.asaas.com/reference — autenticação pelo header access_token; User-Agent obrigatório.
 */
export class AsaasClient {
  private readonly base: string;

  constructor(
    private readonly apiKey: string,
    sandbox: boolean,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
  ) {
    this.base = sandbox ? ASAAS_URL.sandbox : ASAAS_URL.production;
  }

  private async call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    let res;
    try {
      res = await this.fetchImpl(`${this.base}${path}`, {
        method,
        signal,
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'Restora360', access_token: this.apiKey },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new AsaasError('Não foi possível falar com o Asaas agora. Tente de novo em instantes.', 503);
    }
    let json: Record<string, unknown>;
    try {
      const text = await res.text();
      json = text ? JSON.parse(text) : {};
    } catch {
      throw new AsaasError('O Asaas não retornou uma resposta válida.', res.ok ? 502 : res.status);
    }
    if (!res.ok) {
      if (res.status === 401) throw new AsaasError('Chave da API do Asaas inválida ou de outro ambiente (sandbox x produção).', 401);
      const errors = (json.errors as { description?: string }[] | undefined) ?? [];
      throw new AsaasError(errors.map((e) => e.description).filter(Boolean).join(' ') || `Erro do Asaas (${res.status}).`, res.status);
    }
    return json as T;
  }

  accountInfo() {
    return this.call<{ name?: string; companyName?: string; tradingName?: string }>('GET', '/myAccount/commercialInfo/', undefined, AbortSignal.timeout(15_000));
  }

  /**
   * Chaves Pix ativas da conta. Sem nenhuma, o Asaas cria a cobrança mas não gera o QR Code do Pix
   * (o cliente só veria o link da fatura). Docs: GET /v3/pix/addressKeys.
   */
  async activePixKeys() {
    const r = await this.call<{ data?: { id: string; type?: string; status?: string }[] }>('GET', '/pix/addressKeys?status=ACTIVE&limit=10', undefined, AbortSignal.timeout(8_000));
    return (r.data ?? []).filter((k) => !k.status || k.status === 'ACTIVE');
  }

  async findCustomerByDocument(cpfCnpj: string) {
    const r = await this.call<{ data: { id: string }[] }>('GET', `/customers?cpfCnpj=${encodeURIComponent(cpfCnpj)}&limit=1`);
    return r.data[0]?.id ?? null;
  }

  async createCustomer(input: { name: string; cpfCnpj: string; mobilePhone?: string; email?: string; externalReference?: string }) {
    const r = await this.call<{ id: string }>('POST', '/customers', { ...input, notificationDisabled: true });
    return r.id;
  }

  /**
   * Cria a cobrança. Com split, o Asaas separa o valor fixo (em reais) e manda para a carteira indicada
   * (a da Restora360) quando o pagamento cai; o resto fica na conta do restaurante.
   */
  createPayment(input: {
    customer: string;
    /** UNDEFINED: o pagador escolhe boleto, Pix ou cartão na fatura do Asaas. */
    billingType: 'PIX' | 'CREDIT_CARD' | 'UNDEFINED';
    value: number;
    dueDate: string;
    description: string;
    externalReference?: string;
    split?: { walletId: string; fixedValue: number; description?: string }[];
  }) {
    return this.call<AsaasPayment>('POST', '/payments', input);
  }

  /**
   * Paga a cobrança com o cartão digitado no checkout da loja (checkout transparente).
   * Não é idempotente: se a resposta não chegar, consulte a cobrança antes de tentar de novo.
   */
  payWithCreditCard(id: string, input: { creditCard: CardData; creditCardHolderInfo: CardHolder; remoteIp: string }) {
    return this.call<AsaasPayment>('POST', `/payments/${encodeURIComponent(id)}/payWithCreditCard`, input, AbortSignal.timeout(60_000));
  }

  /** Cobranças com a nossa referência (para não criar outra se a resposta da criação se perdeu). */
  async findPaymentsByReference(externalReference: string) {
    const r = await this.call<{ data: AsaasPayment[] }>('GET', `/payments?externalReference=${encodeURIComponent(externalReference)}&limit=10`);
    return r.data ?? [];
  }

  getPayment(id: string) {
    // Tempo limite: a rotina que expira pedidos consulta várias cobranças seguidas e não pode travar.
    return this.call<AsaasPayment>('GET', `/payments/${encodeURIComponent(id)}`, undefined, AbortSignal.timeout(8_000));
  }

  pixQrCode(id: string) {
    return this.call<{ encodedImage: string; payload: string; expirationDate?: string }>('GET', `/payments/${encodeURIComponent(id)}/pixQrCode`, undefined, AbortSignal.timeout(5_000));
  }

  deletePayment(id: string) {
    return this.call<{ deleted: boolean }>('DELETE', `/payments/${encodeURIComponent(id)}`, undefined, AbortSignal.timeout(8_000));
  }

  async createWebhook(input: { url: string; email: string; authToken: string }) {
    const r = await this.call<{ id: string }>('POST', '/webhooks', {
      name: 'Restora360',
      url: input.url,
      email: input.email,
      authToken: input.authToken,
      enabled: true,
      interrupted: false,
      apiVersion: 3,
      sendType: 'SEQUENTIALLY',
      events: PAYMENT_WEBHOOK_EVENTS,
    });
    return r.id;
  }

  /** Atualiza os avisos de um webhook que já existe (os outros campos ficam como estão). */
  async updateWebhookEvents(id: string) {
    await this.call<{ id: string }>('PUT', `/webhooks/${encodeURIComponent(id)}`, { events: PAYMENT_WEBHOOK_EVENTS }, AbortSignal.timeout(8_000));
  }

  deleteWebhook(id: string) {
    return this.call<{ deleted: boolean }>('DELETE', `/webhooks/${encodeURIComponent(id)}`);
  }
}
