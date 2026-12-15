/**
 * Cadastro do cliente no cardápio digital: aniversário e autorização de ofertas pelo WhatsApp.
 * Regras puras usadas pela API e pela loja online.
 */

/** Texto da autorização mostrado ao cliente. Mudou o texto? Mude a versão também. */
export const MARKETING_CONSENT_TEXT = 'Quero receber ofertas, cupons e mensagens de aniversário pelo WhatsApp desta loja';
export const MARKETING_CONSENT_VERSION = '2026-12-09';

/** De onde veio a escolha: checkout, convite do cardápio, tela "meu cadastro" ou link "não quero mais receber". */
export const CONSENT_SOURCES = ['CHECKOUT', 'CONVITE', 'PERFIL', 'LINK_SAIR'] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];
export type ConsentStatus = 'GRANTED' | 'REVOKED';

/**
 * Nova situação da autorização, ou null quando não muda nada.
 * - Não tocou na opção (undefined): mantém o que já estava.
 * - Marcou: autoriza (também depois de ter saído da lista: marcar é a ação explícita).
 * - Desmarcou de propósito: revoga.
 */
export function consentChange(current: ConsentStatus | null | undefined, choice: boolean | undefined): ConsentStatus | null {
  if (choice === undefined) return null;
  const next: ConsentStatus = choice ? 'GRANTED' : 'REVOKED';
  return next === current ? null : next;
}

/** Pode receber campanha, aniversário ou "cliente sumido"? Só quem autorizou e não saiu da lista. */
export function promotionAllowed(c: { marketingConsent: string | null; marketingOptOut: boolean }): boolean {
  return c.marketingConsent === 'GRANTED' && !c.marketingOptOut;
}

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Dia e mês válidos (aniversário sem o ano). 29/02 vale: nos anos sem 29, a loja comemora em 28/02. */
export function validBirthday(day: number, month: number): boolean {
  if (!Number.isInteger(day) || !Number.isInteger(month) || month < 1 || month > 12 || day < 1) return false;
  return day <= DAYS_IN_MONTH[month - 1];
}

/** "25/03" → { day: 25, month: 3 }. Vazio → null. Data que não existe (31/04) → 'invalid'. */
export function parseBirthday(text: string): { day: number; month: number } | null | 'invalid' {
  const t = text.trim();
  if (!t) return null;
  const m = t.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (!m) return 'invalid';
  const day = Number(m[1]);
  const month = Number(m[2]);
  return validBirthday(day, month) ? { day, month } : 'invalid';
}

/** Telefone para mostrar sem expor o número inteiro: (65) 9••••-4321. */
export function maskCustomerPhone(phone: string): string {
  const d = phone.replace(/\D/g, '');
  if (d.length < 10) return '••••';
  return `(${d.slice(0, 2)}) ${d.length === 11 ? d[2] : ''}••••-${d.slice(-4)}`;
}
