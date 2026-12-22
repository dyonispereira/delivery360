import { GatewayError } from './gateway-error';
import type { FetchLike } from './asaas.client';

/** Erro devolvido pela API do Mercado Pago, já traduzido. */
export class MercadoPagoError extends GatewayError {}

/** Conta sem chave Pix ou com a identidade por verificar: o Mercado Pago não gera o QR Code. */
export const isPixBlocked = (e: unknown) => e instanceof MercadoPagoError && /financial identity|key enabled|\b13253\b/i.test(`${e.message} ${e.detail ?? ''}`);

const API = 'https://api.mercadopago.com';

export interface MpPayment {
  id: number | string;
  status: string;
  status_detail?: string;
  external_reference?: string | null;
  transaction_amount?: number;
  fee_details?: { type: string; amount: number; fee_payer?: string }[];
  point_of_interaction?: { transaction_data?: { qr_code?: string; qr_code_base64?: string } };
}

/** Cobrança presencial na maquininha Point (API de Orders). */
export interface MpOrder {
  id: string;
  status: string;
  status_detail?: string;
  external_reference?: string;
  transactions?: { payments?: { id?: string; status?: string; status_detail?: string; payment_method?: { id?: string; type?: string; installments?: number } }[] };
}

export interface MpTerminal {
  id: string;
  pos_id?: number | string | null;
  store_id?: number | string | null;
  external_pos_id?: string | null;
  operating_mode?: 'PDV' | 'STANDALONE' | 'UNDEFINED' | string;
}

export interface MpStoreInput {
  name: string;
  external_id: string;
  location: { street_name: string; street_number: string; city_name: string; state_name: string; latitude: number; longitude: number };
}

export interface MpToken {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  user_id?: number | string;
  public_key?: string;
}

/** Motivos de recusa do cartão, em português simples. */
const DECLINED: Record<string, string> = {
  cc_rejected_bad_filled_card_number: 'Confira o número do cartão.',
  cc_rejected_bad_filled_date: 'Confira a validade do cartão.',
  cc_rejected_bad_filled_security_code: 'Confira o código de segurança (CVV).',
  cc_rejected_bad_filled_other: 'Confira os dados do cartão.',
  cc_rejected_insufficient_amount: 'O cartão está sem limite suficiente.',
  cc_rejected_call_for_authorize: 'O banco pediu para você autorizar esta compra. Fale com o banco ou use outro cartão.',
  cc_rejected_card_disabled: 'Cartão ainda não ativado. Fale com o banco ou use outro cartão.',
  cc_rejected_duplicated_payment: 'Já existe um pagamento igual a este. Use outro cartão se precisar pagar de novo.',
  cc_rejected_max_attempts: 'Limite de tentativas deste cartão. Use outro cartão.',
};
export const declinedMessage = (detail?: string) => DECLINED[detail ?? ''] ?? 'Verifique os dados do cartão ou use outro cartão.';

/** Chamadas ao Mercado Pago com o acesso da conta do restaurante. */
export class MercadoPagoClient {
  constructor(
    private readonly accessToken: string,
    private readonly fetchImpl: FetchLike = fetch as unknown as FetchLike,
  ) {}

  private static async request<T>(fetchImpl: FetchLike, method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<T> {
    let res;
    try {
      res = await fetchImpl(`${API}${path}`, {
        method,
        headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new MercadoPagoError('O Mercado Pago não respondeu. Tente de novo em instantes.', 503);
    }
    const text = await res.text().catch(() => '');
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* resposta que não é JSON: cai na mensagem geral */
    }
    if (!res.ok) {
      const e = json as { message?: string; cause?: { code?: string | number; description?: string }[]; errors?: { code?: string; message?: string }[] } | null;
      if (res.status === 401) throw new MercadoPagoError('A conexão com o Mercado Pago não vale mais. Conecte a conta da loja de novo.', 401);
      throw new MercadoPagoError(e?.cause?.find((c) => c.description)?.description || e?.message || e?.errors?.[0]?.message || 'O Mercado Pago recusou o pedido.', res.status, text.slice(0, 500));
    }
    return json as T;
  }

  /** Troca o código da autorização (ou o token de renovação) pelo acesso à conta do restaurante. */
  static oauthToken(app: { clientId: string; clientSecret: string }, grant: { code: string; redirectUri: string; test: boolean } | { refreshToken: string }, fetchImpl?: FetchLike) {
    const body = {
      client_id: app.clientId,
      client_secret: app.clientSecret,
      ...('code' in grant
        ? { grant_type: 'authorization_code', code: grant.code, redirect_uri: grant.redirectUri, ...(grant.test ? { test_token: 'true' } : {}) }
        : { grant_type: 'refresh_token', refresh_token: grant.refreshToken }),
    };
    return MercadoPagoClient.request<MpToken>(fetchImpl ?? (fetch as unknown as FetchLike), 'POST', '/oauth/token', {}, body);
  }

  /** Número da conta dona da aplicação (a da GestorPec). */
  static async appOwnerId(app: { clientId: string; clientSecret: string }, fetchImpl?: FetchLike) {
    const body = { client_id: app.clientId, client_secret: app.clientSecret, grant_type: 'client_credentials' };
    const t = await MercadoPagoClient.request<MpToken>(fetchImpl ?? (fetch as unknown as FetchLike), 'POST', '/oauth/token', {}, body);
    return t.user_id != null ? String(t.user_id) : null;
  }

  private call<T>(method: string, path: string, body?: unknown, idempotencyKey?: string, headers: Record<string, string> = {}) {
    return MercadoPagoClient.request<T>(
      this.fetchImpl,
      method,
      path,
      { authorization: `Bearer ${this.accessToken}`, ...(idempotencyKey ? { 'x-idempotency-key': idempotencyKey } : {}), ...headers },
      body,
    );
  }

  me() {
    return this.call<{ id: number; nickname?: string; first_name?: string; last_name?: string; company?: { brand_name?: string } }>('GET', '/users/me');
  }

  createPayment(body: Record<string, unknown>, idempotencyKey: string) {
    return this.call<MpPayment>('POST', '/v1/payments', body, idempotencyKey);
  }

  getPayment(id: string) {
    return this.call<MpPayment>('GET', `/v1/payments/${encodeURIComponent(id)}`);
  }

  /** Pagamentos feitos com a nossa referência (cada tentativa de cartão é um pagamento novo). */
  async findByReference(reference: string) {
    const r = await this.call<{ results?: MpPayment[] }>('GET', `/v1/payments/search?external_reference=${encodeURIComponent(reference)}&sort=date_created&criteria=desc`);
    return r?.results ?? [];
  }

  cancelPayment(id: string) {
    return this.call<MpPayment>('PUT', `/v1/payments/${encodeURIComponent(id)}`, { status: 'cancelled' });
  }

  // ---------- Maquininha Point ----------

  createStore(accountId: string, body: MpStoreInput) {
    return this.call<{ id: number | string }>('POST', `/users/${encodeURIComponent(accountId)}/stores`, body);
  }

  createPos(body: { store_id: string; name: string; external_id: string }, idempotencyKey: string) {
    return this.call<{ id: number | string }>('POST', '/v2/pos', body, idempotencyKey);
  }

  async terminals() {
    const r = await this.call<{ data?: { terminals?: MpTerminal[] } }>('GET', '/terminals/v1/list?limit=50');
    return r?.data?.terminals ?? [];
  }

  setTerminalMode(id: string, mode: 'PDV' | 'STANDALONE') {
    return this.call<unknown>('PATCH', '/terminals/v1/setup', { terminals: [{ id, operating_mode: mode }] });
  }

  createOrder(body: Record<string, unknown>, idempotencyKey: string) {
    return this.call<MpOrder>('POST', '/v1/orders', body, idempotencyKey);
  }

  getOrder(id: string) {
    return this.call<MpOrder>('GET', `/v1/orders/${encodeURIComponent(id)}`);
  }

  /** O cabeçalho deixa cancelar também a cobrança que já apareceu na tela da máquina (a resposta final vem depois). */
  cancelOrder(id: string, idempotencyKey: string) {
    return this.call<MpOrder | null>('POST', `/v1/orders/${encodeURIComponent(id)}/cancel`, undefined, idempotencyKey, { 'x-allow-cancelable-status': 'at_terminal' });
  }

  /** Devolve o valor total ao cartão do cliente (até 90 dias). */
  refundOrder(id: string, idempotencyKey: string) {
    return this.call<MpOrder>('POST', `/v1/orders/${encodeURIComponent(id)}/refund`, undefined, idempotencyKey);
  }
}
