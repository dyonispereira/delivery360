import { createHmac, timingSafeEqual } from 'node:crypto';

type Env = Record<string, string | undefined>;

/** Aplicação da GestorPec no Mercado Pago: é por ela que as lojas autorizam a conexão e que a comissão chega. */
export function mercadoPagoApp(env: Env = process.env) {
  const clientId = env.MERCADOPAGO_CLIENT_ID?.trim();
  const clientSecret = env.MERCADOPAGO_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, publicKey: env.MERCADOPAGO_PUBLIC_KEY?.trim() || null, test: env.MERCADOPAGO_SANDBOX === 'true' };
}

const apiBase = (env: Env) => (env.PUBLIC_API_URL ?? '').replace(/\/+$/, '');
export const mercadoPagoRedirectUrl = (env: Env = process.env) => (apiBase(env) ? `${apiBase(env)}/public/mercadopago/retorno` : null);
export const mercadoPagoWebhookUrl = (tenantId: string, env: Env = process.env) =>
  apiBase(env) ? `${apiBase(env)}/public/webhooks/mercadopago/${tenantId}?source_news=webhooks` : null;

/** O link de autorização vale 24 horas. */
export const CONNECT_LINK_MS = 24 * 3_600_000;

const secret = () => {
  const s = process.env.PAYMENTS_SECRET || process.env.JWT_SECRET;
  if (!s) throw new Error('Defina PAYMENTS_SECRET.');
  return s;
};
const sign = (data: string) => createHmac('sha256', secret()).update(`mercadopago-conexao:${data}`).digest('base64url');
const same = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Estado assinado do link de autorização: diz de qual loja é e até quando vale.
 * `version` muda quando a conta da loja muda, então o link só serve uma vez.
 */
export function connectState(tenantId: string, userId: string, version: string, now = Date.now()) {
  const data = Buffer.from(JSON.stringify([tenantId, userId, version, now + CONNECT_LINK_MS])).toString('base64url');
  return `${data}.${sign(data)}`;
}

export function readConnectState(state: string | undefined, now = Date.now()) {
  const [data, mac] = (state ?? '').split('.');
  if (!data || !mac || !same(sign(data), mac)) return null;
  const [tenantId, userId, version, until] = JSON.parse(Buffer.from(data, 'base64url').toString()) as [string, string, string, number];
  return until > now ? { tenantId, userId, version } : null;
}

export function authorizeUrl(clientId: string, state: string, redirectUri: string) {
  const q = new URLSearchParams({ client_id: clientId, response_type: 'code', platform_id: 'mp', state, redirect_uri: redirectUri });
  return `https://auth.mercadopago.com.br/authorization?${q}`;
}

/** Assinatura do aviso (x-signature: ts=...,v1=...), com a chave secreta da aplicação. */
export function validSignature(key: string, header: string | undefined, requestId: string | undefined, dataId: string) {
  const parts = Object.fromEntries((header ?? '').split(',').map((p) => p.trim().split('=', 2) as [string, string]));
  if (!parts.ts || !parts.v1) return false;
  const manifest = `id:${dataId.toLowerCase()};${requestId ? `request-id:${requestId};` : ''}ts:${parts.ts};`;
  return same(createHmac('sha256', key).update(manifest).digest('hex'), parts.v1);
}
