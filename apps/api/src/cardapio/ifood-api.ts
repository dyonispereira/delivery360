/**
 * Cliente da API oficial do iFood (merchant-api.ifood.com.br), sem Nest, para usar no serviço e no script de teste.
 *
 * Como o iFood funciona (aplicativo centralizado):
 * - login: POST /authentication/v1.0/oauth/token (grantType=client_credentials, clientId, clientSecret) devolve um token;
 * - pedidos chegam por eventos: GET /events/v1.0/events:polling a cada 30 s (204 = nada novo);
 *   todo evento recebido precisa de "recebido" (POST /events/v1.0/events/acknowledgment), senão volta no próximo polling;
 * - o evento PLACED só traz o id: o pedido completo vem de GET /order/v1.0/orders/{id};
 * - ações do restaurante: POST /order/v1.0/orders/{id}/confirm, /startPreparation, /readyToPickup, /dispatch.
 *
 * As chaves vêm do ambiente (IFOOD_CLIENT_ID e IFOOD_CLIENT_SECRET); nunca ficam no código.
 */

export const IFOOD_DEFAULT_URL = 'https://merchant-api.ifood.com.br';

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
  status: number;
  ok: boolean;
  text(): Promise<string>;
}>;

export interface IfoodCredentials {
  clientId: string;
  clientSecret: string;
  baseUrl?: string;
}

/** Evento como vem do polling do iFood. */
export interface IfoodPolledEvent {
  id: string;
  code?: string;
  fullCode?: string;
  orderId?: string;
  merchantId?: string;
  createdAt?: string;
  metadata?: Record<string, unknown>;
}

export type IfoodOrderAction = 'confirm' | 'startPreparation' | 'readyToPickup' | 'dispatch';
export const IFOOD_ORDER_ACTIONS: IfoodOrderAction[] = ['confirm', 'startPreparation', 'readyToPickup', 'dispatch'];

/** Código de loja do iFood: UUID (o "Merchant UUID" do portal, não o número). */
export const isIfoodMerchantId = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export class IfoodApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Lê as chaves do ambiente. null = integração real desligada. */
export function ifoodCredentialsFromEnv(env: Record<string, string | undefined> = process.env): IfoodCredentials | null {
  const clientId = env.IFOOD_CLIENT_ID?.trim();
  const clientSecret = env.IFOOD_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, baseUrl: env.IFOOD_API_URL?.trim() || IFOOD_DEFAULT_URL };
}

/** Mensagem curta e sem segredo para mostrar ao dono. */
function explain(status: number, body: string) {
  if (status === 401) return 'O iFood recusou as chaves (Client ID ou Client Secret errados ou vencidos).';
  if (status === 403) return 'O iFood negou acesso: a loja não autorizou este aplicativo ou falta permissão no app.';
  if (status === 404) return 'O iFood não achou o que foi pedido (pedido ou loja inexistente).';
  if (status === 429) return 'Muitas chamadas ao iFood em pouco tempo. Tente de novo em instantes.';
  let detail = '';
  try {
    const j = JSON.parse(body) as { error?: { message?: string }; message?: string };
    detail = j.error?.message ?? j.message ?? '';
  } catch {
    detail = body.slice(0, 200);
  }
  return `O iFood respondeu com erro ${status}${detail ? `: ${detail}` : ''}.`;
}

/** Tempo máximo de uma chamada ao iFood: a busca a cada 30 s não pode ficar presa. */
export const IFOOD_TIMEOUT_MS = 15_000;

export class IfoodApiClient {
  private token?: { value: string; expiresAt: number };
  private readonly baseUrl: string;

  constructor(
    private readonly creds: IfoodCredentials,
    private readonly fetcher: FetchLike = globalThis.fetch as unknown as FetchLike,
    private readonly now: () => number = Date.now,
  ) {
    this.baseUrl = (creds.baseUrl || IFOOD_DEFAULT_URL).replace(/\/+$/, '');
  }

  /** Token de acesso; renova 1 minuto antes de vencer. */
  async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt - 60_000 > this.now()) return this.token.value;
    const body = new URLSearchParams({ grantType: 'client_credentials', clientId: this.creds.clientId, clientSecret: this.creds.clientSecret }).toString();
    const res = await this.fetcher(`${this.baseUrl}/authentication/v1.0/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body,
      signal: AbortSignal.timeout(IFOOD_TIMEOUT_MS),
    });
    const text = await res.text();
    if (!res.ok) throw new IfoodApiError(explain(res.status, text), res.status);
    const j = JSON.parse(text) as { accessToken?: string; expiresIn?: number };
    if (!j.accessToken) throw new IfoodApiError('O iFood não devolveu o token de acesso.', res.status);
    this.token = { value: j.accessToken, expiresAt: this.now() + (j.expiresIn ?? 3600) * 1000 };
    return j.accessToken;
  }

  private async call(method: string, path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}): Promise<{ status: number; data: unknown }> {
    const send = async () =>
      this.fetcher(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${await this.accessToken()}`,
          Accept: 'application/json',
          ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          ...opts.headers,
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(IFOOD_TIMEOUT_MS),
      });
    let res = await send();
    if (res.status === 401) {
      // Token revogado antes da hora: pede outro uma vez.
      this.token = undefined;
      res = await send();
    }
    const text = await res.text();
    if (!res.ok) throw new IfoodApiError(explain(res.status, text), res.status);
    return { status: res.status, data: text ? (JSON.parse(text) as unknown) : null };
  }

  /** Lojas que autorizaram o aplicativo (na loja de teste, aparece ela). */
  async merchants(): Promise<{ id: string; name?: string }[]> {
    const { data } = await this.call('GET', '/merchant/v1.0/merchants');
    return Array.isArray(data) ? (data as { id: string; name?: string }[]) : [];
  }

  /** Situação da loja no iFood (aberta, fechada, motivos). */
  async merchantStatus(merchantId: string) {
    const { data } = await this.call('GET', `/merchant/v1.0/merchants/${encodeURIComponent(merchantId)}/status`);
    return data;
  }

  /** Eventos novos. Sem lojas informadas, traz de todas as que autorizaram o app. */
  async poll(merchantIds: string[] = []): Promise<IfoodPolledEvent[]> {
    // O iFood recusa a busca inteira se um código não for UUID (ex.: lojas simuladas "xxx-ifood-001").
    const valid = [...new Set(merchantIds.map((m) => m.trim()).filter(isIfoodMerchantId))].slice(0, 100);
    if (merchantIds.length && valid.length === 0) return [];
    const headers = valid.length ? { 'x-polling-merchants': valid.join(',') } : undefined;
    const { status, data } = await this.call('GET', '/events/v1.0/events:polling', { headers });
    if (status === 204 || !Array.isArray(data)) return [];
    return data as IfoodPolledEvent[];
  }

  /** Avisa o iFood que os eventos foram recebidos (máximo 2000 por chamada). */
  async acknowledge(eventIds: string[]) {
    for (let i = 0; i < eventIds.length; i += 2000) {
      const chunk = eventIds.slice(i, i + 2000).map((id) => ({ id }));
      if (chunk.length) await this.call('POST', '/events/v1.0/events/acknowledgment', { body: chunk });
    }
  }

  /** Pedido completo (itens, valores, cliente, endereço). */
  async order(orderId: string): Promise<Record<string, unknown>> {
    const { data } = await this.call('GET', `/order/v1.0/orders/${encodeURIComponent(orderId)}`);
    return (data ?? {}) as Record<string, unknown>;
  }

  /** Confirmar, iniciar preparo, pronto para retirar ou despachar. O iFood responde 202 (assíncrono). */
  async orderAction(orderId: string, action: IfoodOrderAction) {
    await this.call('POST', `/order/v1.0/orders/${encodeURIComponent(orderId)}/${action}`);
  }
}

/** Evento do polling no formato que o Hub já entende (o mesmo do webhook simulado). */
export function polledToHubEvent(e: IfoodPolledEvent, order?: Record<string, unknown>) {
  return {
    id: e.id,
    fullCode: e.fullCode ?? e.code,
    orderId: e.orderId,
    merchantId: e.merchantId,
    createdAt: e.createdAt,
    ...(e.metadata ? { metadata: e.metadata } : {}),
    ...(order ? { order } : {}),
  };
}
