/**
 * Avisos de etapa no WhatsApp do cliente: quando enviar, quando pular e quantas vezes tentar.
 * O rastreio (/pedido/<código>) é a fonte de verdade; o aviso é só um empurrão com o link.
 */

/** Falhas seguidas antes de desistir de um aviso (a loja vê "não saiu" no pedido). */
export const MAX_NOTIFY_ATTEMPTS = 5;

export const NOTIFY_NOTES = {
  OUTDATED: 'O pedido já tinha avançado: avisamos só a etapa atual.',
  DUPLICATE: 'Esta etapa já tinha sido avisada.',
  NO_NUMBER: 'Cliente sem celular válido no pedido.',
  EXPIRED: 'Não saiu em 2 horas (WhatsApp da loja desligado ou fora do ar).',
} as const;

export interface NotifyCheck {
  /** Horário desta etapa no histórico. */
  createdAt: Date;
  /** Horário da etapa mais nova do pedido. */
  latestAt: Date;
  /** Esta mesma etapa já foi enviada antes para este pedido (ex.: voltou e avançou de novo). */
  alreadySent: boolean;
  hasNumber: boolean;
}

/** null = pode enviar; senão, o motivo de pular (fica registrado para a loja). */
export function skipReason(c: NotifyCheck): string | null {
  if (c.createdAt.getTime() < c.latestAt.getTime()) return NOTIFY_NOTES.OUTDATED;
  if (c.alreadySent) return NOTIFY_NOTES.DUPLICATE;
  if (!c.hasNumber) return NOTIFY_NOTES.NO_NUMBER;
  return null;
}

/** Depois de uma falha: tenta de novo no próximo ciclo ou desiste. */
export function afterFailure(attemptsSoFar: number): 'RETRY' | 'GIVE_UP' {
  return attemptsSoFar + 1 >= MAX_NOTIFY_ATTEMPTS ? 'GIVE_UP' : 'RETRY';
}
