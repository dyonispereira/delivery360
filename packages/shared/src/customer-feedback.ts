/**
 * Experiência do motoboy com o cliente, marcada ao entregar ou ao registrar o problema.
 * Fica no registro da entrega (pedido) e aparece no cadastro do cliente.
 * "negative" pesa contra o cliente no score da carteira de clientes.
 */
export type CourierFeedbackTag = 'HARD_TO_FIND' | 'SLOW_TO_RECEIVE' | 'ABSENT' | 'RUDE' | 'WRONG_ADDRESS' | 'GOOD';

export const COURIER_FEEDBACK_TAGS: { tag: CourierFeedbackTag; label: string; negative: boolean }[] = [
  { tag: 'GOOD', label: 'Tudo certo, cliente atencioso', negative: false },
  { tag: 'HARD_TO_FIND', label: 'Difícil de localizar', negative: true },
  { tag: 'WRONG_ADDRESS', label: 'Endereço errado ou incompleto', negative: true },
  { tag: 'SLOW_TO_RECEIVE', label: 'Demorou para receber', negative: true },
  { tag: 'ABSENT', label: 'Cliente ausente', negative: true },
  { tag: 'RUDE', label: 'Problema no atendimento (grosseria)', negative: true },
];

export const COURIER_FEEDBACK_LABELS = Object.fromEntries(COURIER_FEEDBACK_TAGS.map((t) => [t.tag, t.label])) as Record<CourierFeedbackTag, string>;

export const COURIER_FEEDBACK_CODES = COURIER_FEEDBACK_TAGS.map((t) => t.tag);

/** Tira repetidas e desconhecidas; "Tudo certo" não combina com reclamação (fica só a reclamação). */
export function cleanFeedbackTags(tags: readonly string[] | undefined): CourierFeedbackTag[] {
  const valid = [...new Set((tags ?? []).filter((t): t is CourierFeedbackTag => (COURIER_FEEDBACK_CODES as string[]).includes(t)))];
  return valid.some((t) => t !== 'GOOD') ? valid.filter((t) => t !== 'GOOD') : valid;
}
