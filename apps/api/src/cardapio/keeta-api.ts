import { createHmac } from 'node:crypto';
import { IfoodApiError, type FetchLike } from './ifood-api';

/**
 * Cliente da API Open Delivery da Keeta (open.mykeeta.com), sem Nest.
 *
 * - login: POST /oauth/token (JSON, grant_type=app_level_token) devolve access_token;
 * - toda chamada leva o cabeçalho X-App-Signature: HMAC-SHA256 (chave = client_secret, Base64) de
 *   "URL sem query" + "&chave=valor" da query em ordem alfabética + "&corpo JSON" (corpo vazio ou "{}" fica de fora);
 * - pedidos chegam por eventos: GET /v1/events:polling com x-polling-merchants = o NOSSO código da loja
 *   (o mesmo usado no merchantOnboarding; usamos o id do restaurante no Restora360);
 * - "recebido": POST /v1/events/acknowledgment com [{ id, orderId, eventType }];
 * - pedido: GET /v1/orders/{id}; ações: confirm, readyForPickup, dispatch, requestCancellation.
 *
 * Chaves só do ambiente: KEETA_CLIENT_ID e KEETA_CLIENT_SECRET.
 */

export const KEETA_DEFAULT_URL = 'https://open.mykeeta.com/api/open/opendelivery';

export interface KeetaCredentials {
  clientId: string;
  clientSecret: string;
  baseUrl?: string;
}

export interface KeetaPolledEvent {
  eventId: string;
  eventType: string;
  orderId: string;
  orderURL?: string;
  createdAt?: string;
  metadata?: unknown;
}

export type KeetaOrderAction = 'confirm' | 'readyForPickup' | 'dispatch';
export const KEETA_ORDER_ACTIONS: KeetaOrderAction[] = ['confirm', 'readyForPickup', 'dispatch'];

export function keetaCredentialsFromEnv(env: Record<string, string | undefined> = process.env): KeetaCredentials | null {
  const clientId = env.KEETA_CLIENT_ID?.trim();
  const clientSecret = env.KEETA_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, baseUrl: env.KEETA_API_URL?.trim() || KEETA_DEFAULT_URL };
}

/** Texto assinado (regra da Keeta): URL, query em ordem alfabética e corpo, separados por "&". */
export function keetaSignatureBase(url: string, query: Record<string, string> = {}, body?: string) {
  const params = Object.keys(query)
    .sort()
    .map((k) => `${k}=${query[k] ?? ''}`);
  const parts = [url, ...params];
  if (body && body !== '{}') parts.push(body);
  return parts.join('&');
}

export function keetaSign(secret: string, url: string, query: Record<string, string> = {}, body?: string) {
  return createHmac('sha256', secret).update(keetaSignatureBase(url, query, body), 'utf8').digest('base64');
}

function explain(status: number, text: string) {
  if (status === 401) return 'A Keeta recusou as chaves ou a assinatura (confira KEETA_CLIENT_ID e KEETA_CLIENT_SECRET).';
  if (status === 403) return 'A Keeta negou acesso: a loja ainda não autorizou o aplicativo do Restora360.';
  if (status === 404) return 'A Keeta não achou o que foi pedido (pedido ou loja inexistente).';
  let detail = '';
  try {
    const j = JSON.parse(text) as { message?: string; title?: string; error?: string };
    detail = j.message ?? j.title ?? j.error ?? '';
  } catch {
    detail = text.slice(0, 200);
  }
  return `A Keeta respondeu com erro ${status}${detail ? `: ${detail}` : ''}.`;
}

/** Tempo máximo de uma chamada à Keeta: a busca a cada 30 s não pode ficar presa esperando resposta. */
export const KEETA_TIMEOUT_MS = 15_000;

export class KeetaApiClient {
  private token?: { value: string; expiresAt: number };
  private readonly baseUrl: string;

  constructor(
    private readonly creds: KeetaCredentials,
    private readonly fetcher: FetchLike = globalThis.fetch as unknown as FetchLike,
    private readonly now: () => number = Date.now,
  ) {
    this.baseUrl = (creds.baseUrl || KEETA_DEFAULT_URL).replace(/\/+$/, '');
  }

  private async send(method: string, path: string, opts: { query?: Record<string, string>; body?: unknown; headers?: Record<string, string>; auth?: boolean } = {}) {
    const url = `${this.baseUrl}${path}`;
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const qs = opts.query && Object.keys(opts.query).length ? `?${new URLSearchParams(opts.query).toString()}` : '';
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-App-Signature': keetaSign(this.creds.clientSecret, url, opts.query, body),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(opts.auth === false ? {} : { Authorization: `Bearer ${await this.accessToken()}` }),
      ...opts.headers,
    };
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await this.fetcher(`${url}${qs}`, { method, headers, body, signal: AbortSignal.timeout(KEETA_TIMEOUT_MS) });
    } catch (e) {
      const name = (e as Error)?.name;
      if (name === 'TimeoutError' || name === 'AbortError') {
        throw new IfoodApiError(`A Keeta não respondeu em ${KEETA_TIMEOUT_MS / 1000} segundos. Tentamos de novo na próxima busca.`, 504);
      }
      throw e;
    }
    const text = await res.text();
    if (!res.ok) throw new IfoodApiError(explain(res.status, text), res.status);
    return { status: res.status, data: text ? (JSON.parse(text) as unknown) : null };
  }

  async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt - 60_000 > this.now()) return this.token.value;
    const { data } = await this.send('POST', '/oauth/token', {
      auth: false,
      body: { client_id: this.creds.clientId, client_secret: this.creds.clientSecret, grant_type: 'app_level_token' },
    });
    const j = (data ?? {}) as { access_token?: string; expires_in?: number };
    if (!j.access_token) throw new IfoodApiError('A Keeta não devolveu o token de acesso.', 200);
    this.token = { value: j.access_token, expiresAt: this.now() + (j.expires_in ?? 3600) * 1000 };
    return j.access_token;
  }

  /** Liga o nosso código da loja (id do restaurante) ao código da loja na Keeta. */
  async onboard(ourMerchantId: string, keetaMerchantId: number) {
    await this.send('PUT', '/v1/merchantOnboarding', { query: { merchantId: ourMerchantId }, body: { keetaMerchantId } });
  }

  /** Eventos novos das lojas informadas (nossos códigos). 204 = nada novo. */
  async poll(ourMerchantIds: string[]): Promise<KeetaPolledEvent[]> {
    const ids = [...new Set(ourMerchantIds.filter(Boolean))].slice(0, 100);
    if (ids.length === 0) return [];
    const { status, data } = await this.send('GET', '/v1/events:polling', { headers: { 'x-polling-merchants': ids.join(',') } });
    if (status === 204 || !Array.isArray(data)) return [];
    return data as KeetaPolledEvent[];
  }

  async acknowledge(events: KeetaPolledEvent[]) {
    for (let i = 0; i < events.length; i += 1000) {
      const chunk = events.slice(i, i + 1000).map((e) => ({ id: e.eventId, orderId: e.orderId, eventType: e.eventType }));
      if (chunk.length) await this.send('POST', '/v1/events/acknowledgment', { body: chunk });
    }
  }

  async order(orderId: string): Promise<Record<string, unknown>> {
    const { data } = await this.send('GET', `/v1/orders/${encodeURIComponent(orderId)}`);
    return (data ?? {}) as Record<string, unknown>;
  }

  async orderAction(orderId: string, action: KeetaOrderAction, orderExternalCode?: string) {
    const body = action === 'confirm' ? { reason: 'Pedido aceito pelo restaurante', createdAt: new Date(this.now()).toISOString(), ...(orderExternalCode ? { orderExternalCode } : {}) } : undefined;
    await this.send('POST', `/v1/orders/${encodeURIComponent(orderId)}/${action}`, { body });
  }
}
