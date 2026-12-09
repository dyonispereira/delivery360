/**
 * Cadastro do cliente no cardápio: código de confirmação pelo WhatsApp e "sessão" do cliente.
 * Digitar o número não basta para ver ou mudar o cadastro: o cliente confirma o código que chega
 * no WhatsApp e recebe uma chave assinada, que vale só para esta loja e este número.
 */
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

/** O código vale 10 minutos e aceita 5 tentativas. */
export const CODE_TTL_MS = 10 * 60_000;
export const CODE_MAX_ATTEMPTS = 5;
/** No máximo 3 códigos a cada 15 minutos e 8 por dia para o mesmo número na mesma loja. */
export const CODE_BURST = { max: 3, windowMs: 15 * 60_000 } as const;
export const CODE_DAILY_MAX = 8;
/** A confirmação vale 90 dias no aparelho do cliente. */
export const SESSION_TTL_MS = 90 * 86_400_000;

export function newCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

export function hashCode(code: string, tenantId: string, phone: string, secret: string): string {
  return createHmac('sha256', secret).update(`codigo:${tenantId}:${phone}:${code}`).digest('base64url');
}

export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Pode mandar mais um código? `recent` = horários dos códigos mandados nas últimas 24 h. */
export function canSendCode(recent: Date[], now: Date): boolean {
  if (recent.length >= CODE_DAILY_MAX) return false;
  return recent.filter((d) => now.getTime() - d.getTime() < CODE_BURST.windowMs).length < CODE_BURST.max;
}

function sign(payload: string, secret: string) {
  return createHmac('sha256', secret).update(`cliente:${payload}`).digest('base64url').slice(0, 32);
}

/** Chave do cliente confirmado: loja + número + validade, assinada. */
export function customerToken(tenantId: string, phone: string, secret: string, now = new Date()): string {
  const payload = Buffer.from(JSON.stringify({ t: tenantId, p: phone, e: now.getTime() + SESSION_TTL_MS })).toString('base64url');
  return `${payload}.${sign(payload, secret)}`;
}

/** Número confirmado desta loja, ou null (chave falsa, vencida ou de outra loja). */
export function readCustomerToken(token: string | null | undefined, tenantId: string, secret: string, now = new Date()): string | null {
  if (!token || token.length > 400) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig || !sameHash(sig, sign(payload, secret))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { t?: string; p?: string; e?: number };
    if (data.t !== tenantId || typeof data.p !== 'string' || typeof data.e !== 'number' || data.e < now.getTime()) return null;
    return data.p;
  } catch {
    return null;
  }
}

export function customerSecret() {
  return process.env.JWT_SECRET ?? 'restora360';
}
