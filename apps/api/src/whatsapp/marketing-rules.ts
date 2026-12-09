/**
 * WhatsApp marketing: regras puras (mensagem, público, automações e ritmo de envio).
 * O envio é pelo WhatsApp da própria loja (QR Code), então vai devagar para o WhatsApp não bloquear o número.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export const AUDIENCES = ['ALL', 'ACTIVE', 'INACTIVE'] as const;
export type Audience = (typeof AUDIENCES)[number];
export const AUTOMATIONS = ['WINBACK', 'BIRTHDAY', 'FEEDBACK'] as const;
export type AutomationKind = (typeof AUTOMATIONS)[number];

/** Uma mensagem a cada 20 a 40 segundos por loja, das 9h às 21h, no máximo 250 por dia. */
export const SEND_GAP_MIN_MS = 20_000;
export const SEND_GAP_MAX_MS = 40_000;
export const SEND_HOURS = { from: 9, to: 21 } as const;
export const DAILY_LIMIT = 250;
/** Campanha: só manda para quem pediu nos últimos 365 dias (contato frio aumenta denúncia e bloqueio). */
export const MAX_CONTACT_AGE_DAYS = 365;

const BRT_OFFSET_MS = -3 * 60 * 60_000;
const DAY = 86_400_000;

/** Hora de Brasília (UTC−3 fixo). */
export function brtParts(d: Date) {
  const b = new Date(d.getTime() + BRT_OFFSET_MS);
  return { year: b.getUTCFullYear(), month: b.getUTCMonth() + 1, day: b.getUTCDate(), hour: b.getUTCHours() };
}

/** Pode mandar agora? Só em horário comercial de Brasília. */
export function withinSendingHours(now: Date): boolean {
  const { hour } = brtParts(now);
  return hour >= SEND_HOURS.from && hour < SEND_HOURS.to;
}

/** Espera entre uma mensagem e outra (aleatória, parece mais com gente). */
export function nextGapMs(random = Math.random): number {
  return Math.round(SEND_GAP_MIN_MS + (SEND_GAP_MAX_MS - SEND_GAP_MIN_MS) * random());
}

export interface TemplateVars {
  nome: string;
  loja: string;
  link: string | null;
  cupom: string | null;
}

/** Troca {nome}, {loja}, {link} e {cupom}. Só o primeiro nome do cliente. Tira linha que ficou vazia. */
export function renderMessage(template: string, v: TemplateVars): string {
  const first = v.nome.trim().split(/\s+/)[0] || '';
  const nome = first ? first.charAt(0).toUpperCase() + first.slice(1).toLowerCase() : '';
  return template
    .replace(/\{nome\}/gi, nome)
    .replace(/\{loja\}/gi, v.loja)
    .replace(/\{link\}/gi, v.link ?? '')
    .replace(/\{cupom\}/gi, v.cupom ?? '')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Rodapé obrigatório: como parar de receber (sem isso o cliente denuncia e o número cai). */
export function withOptOut(text: string, optOutUrl: string | null): string {
  return optOutUrl ? `${text}\n\nNão quer mais receber? ${optOutUrl}` : text;
}

export interface CustomerStats {
  lastOrderAt: Date | null;
  orders: number;
  /** Quando autorizou ofertas (cadastro pelo convite, sem pedido ainda). */
  consentAt?: Date | null;
}

/**
 * Quem entra numa campanha: todos, ativos (pediram em N dias) ou sumidos (não pedem há N dias).
 * "Todos" inclui quem se cadastrou pelo convite e ainda não pediu (autorizou há até 365 dias).
 */
export function inAudience(c: CustomerStats, audience: Audience, days: number, now: Date): boolean {
  if (!c.lastOrderAt || c.orders < 1) {
    return audience === 'ALL' && !!c.consentAt && now.getTime() - c.consentAt.getTime() <= MAX_CONTACT_AGE_DAYS * DAY;
  }
  const age = now.getTime() - c.lastOrderAt.getTime();
  if (age > MAX_CONTACT_AGE_DAYS * DAY) return false;
  if (audience === 'ACTIVE') return age <= days * DAY;
  if (audience === 'INACTIVE') return age > days * DAY;
  return true;
}

/** Volta, cliente sumido: último pedido entre N e N+30 dias atrás (depois disso já esfriou). */
export function winbackDue(lastOrderAt: Date | null, days: number, now: Date): boolean {
  if (!lastOrderAt) return false;
  const age = now.getTime() - lastOrderAt.getTime();
  return age >= days * DAY && age < (days + 30) * DAY;
}

/** Aniversário hoje (Brasília). 29/02 comemora em 28/02 nos anos sem 29. */
export function birthdayToday(day: number | null, month: number | null, now: Date): boolean {
  if (!day || !month) return false;
  const t = brtParts(now);
  if (month !== t.month) return false;
  if (day === t.day) return true;
  const leap = (t.year % 4 === 0 && t.year % 100 !== 0) || t.year % 400 === 0;
  return day === 29 && month === 2 && !leap && t.day === 28;
}

/** Dia e mês válidos (aniversário sem o ano): regra única em @delivery360/shared. */
export { validBirthday } from '@delivery360/shared';

/** Chave que impede a mesma mensagem duas vezes. */
export const dedupeKey = {
  campaign: (campaignId: string, customerId: string) => `campanha:${campaignId}:${customerId}`,
  winback: (customerId: string, lastOrderId: string) => `volta:${customerId}:${lastOrderId}`,
  birthday: (customerId: string, year: number) => `aniversario:${customerId}:${year}`,
  feedback: (orderId: string) => `avaliacao:${orderId}`,
};

/** Link para sair da lista: assinado, para ninguém tirar outra pessoa. */
export function optOutToken(customerId: string, secret: string): string {
  const sig = createHmac('sha256', secret).update(`optout:${customerId}`).digest('base64url').slice(0, 22);
  return `${customerId}.${sig}`;
}

export function readOptOutToken(token: string, secret: string): string | null {
  const [id, sig] = token.split('.');
  if (!id || !sig || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const expected = optOutToken(id, secret).split('.')[1];
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b) ? id : null;
}

/** Textos prontos que o dono pode editar. */
export const DEFAULT_MESSAGES: Record<AutomationKind, string> = {
  WINBACK: 'Oi, {nome}! Faz tempo que você não pede na {loja} e a gente sentiu sua falta. 🧡\nUse o cupom {cupom} no próximo pedido: {link}',
  BIRTHDAY: 'Parabéns, {nome}! 🎉 A {loja} preparou um presente: use o cupom {cupom} no seu pedido de aniversário.\n{link}',
  FEEDBACK: 'Oi, {nome}! Como foi seu pedido da {loja}? Sua opinião ajuda muito: {link}',
};
export const DEFAULT_DAYS: Record<AutomationKind, number> = { WINBACK: 30, BIRTHDAY: 0, FEEDBACK: 60 };
