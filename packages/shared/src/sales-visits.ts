/** Visitas comerciais do portal de vendas: resultados, regras do formulário e situação comercial. */

export const VISIT_RESULTS = [
  { code: 'SCHEDULED', label: 'Visita agendada', meaning: 'Encontro combinado, ainda pendente' },
  { code: 'PLACE_CLOSED', label: 'Estabelecimento fechado', meaning: 'Local fechado no horário da visita' },
  { code: 'OWNER_ABSENT', label: 'Responsável ausente', meaning: 'Pessoa com poder de decisão indisponível' },
  { code: 'FIRST_CONTACT', label: 'Contato inicial realizado', meaning: 'Conversa inicial com o estabelecimento' },
  { code: 'DEMO_DONE', label: 'Demonstração realizada', meaning: 'Solução apresentada ao cliente' },
  { code: 'QUOTE_REQUESTED', label: 'Solicitou orçamento', meaning: 'Cliente pediu uma proposta' },
  { code: 'QUOTE_LEFT', label: 'Ficou com o orçamento', meaning: 'Cliente recebeu a proposta para avaliar' },
  { code: 'WILL_ANALYZE', label: 'Vai analisar', meaning: 'Cliente está avaliando a contratação' },
  { code: 'WAITING_PARTNER', label: 'Aguardando sócio ou responsável', meaning: 'Decisão depende de outra pessoa' },
  { code: 'RETURN_SCHEDULED', label: 'Retorno agendado', meaning: 'Data e hora de acompanhamento definidas' },
  { code: 'NEGOTIATING', label: 'Em negociação', meaning: 'Plano ou condições em discussão' },
  { code: 'POSTPONED', label: 'Adiou a decisão', meaning: 'Cliente pretende decidir mais adiante' },
  { code: 'REFUSED', label: 'Recusou a contratação', meaning: 'Cliente informou que não vai contratar' },
  { code: 'COMPETITOR', label: 'Fechou com concorrente', meaning: 'Cliente informou que contratou outro fornecedor' },
  { code: 'ACCEPTED', label: 'Cliente fechou com o Restora360', meaning: 'Cliente aceitou comercialmente a contratação' },
] as const;

export type VisitResultCode = (typeof VISIT_RESULTS)[number]['code'];
export const VISIT_RESULT_CODES = VISIT_RESULTS.map((r) => r.code) as VisitResultCode[];

export const visitResultLabel = (code: string) => VISIT_RESULTS.find((r) => r.code === code)?.label ?? code;

/** Resultados que pedem observação (motivo, condições ou próximo passo). */
export const VISIT_NEEDS_NOTES: readonly VisitResultCode[] = ['REFUSED', 'COMPETITOR', 'ACCEPTED'];

/** Tom do selo na lista. */
export function visitResultTone(code: string): 'zinc' | 'green' | 'amber' | 'red' {
  if (code === 'ACCEPTED') return 'green';
  if (code === 'REFUSED' || code === 'COMPETITOR') return 'red';
  if (['PLACE_CLOSED', 'OWNER_ABSENT', 'SCHEDULED'].includes(code)) return 'zinc';
  return 'amber';
}

/**
 * Confere o formulário da visita. Devolve a mensagem de erro (em português) ou null.
 * Retorno agendado exige data e hora; recusa, concorrente e aceite exigem observação.
 */
export function visitFormError(v: { result: string; notes?: string | null; returnAt?: string | Date | null }): string | null {
  if (!VISIT_RESULT_CODES.includes(v.result as VisitResultCode)) return 'Escolha o resultado da visita.';
  if (v.result === 'RETURN_SCHEDULED') {
    const at = v.returnAt ? new Date(v.returnAt) : null;
    if (!at || Number.isNaN(at.getTime())) return 'Informe a data e a hora do retorno.';
  }
  if (VISIT_NEEDS_NOTES.includes(v.result as VisitResultCode) && (v.notes ?? '').trim().length < 5) {
    if (v.result === 'ACCEPTED') return 'Escreva nas observações as condições combinadas e o próximo passo.';
    return 'Escreva nas observações o motivo da recusa.';
  }
  return null;
}

export type CommercialStatus = { code: 'NONE' | 'PROPOSAL' | 'SIGNED' | 'AWAITING_PAYMENT' | 'OVERDUE' | 'PAID'; label: string; tone: 'zinc' | 'green' | 'amber' | 'red' };

/**
 * Situação comercial a partir da última proposta válida e da cobrança dela.
 * Independe do resultado da visita (a visita pode estar "fechou" e o pagamento ainda pendente).
 */
export function commercialStatus(p: { status: string; closingCents?: number; charges?: { status: string }[] } | null | undefined): CommercialStatus {
  if (!p || p.status === 'CANCELLED') return { code: 'NONE', label: 'Sem proposta', tone: 'zinc' };
  // Plano grátis: fecha na assinatura, sem pagamento.
  if (p.status === 'PAID' && p.closingCents === 0) return { code: 'PAID', label: 'Grátis · Ganho', tone: 'green' };
  if (p.status === 'PAID') return { code: 'PAID', label: 'Pago · Ganho', tone: 'green' };
  const charge = p.charges?.find((c) => c.status !== 'CANCELLED');
  if (charge?.status === 'PAID') return { code: 'PAID', label: 'Pago · Ganho', tone: 'green' };
  if (charge?.status === 'OVERDUE') return { code: 'OVERDUE', label: 'Cobrança vencida', tone: 'red' };
  if (charge?.status === 'PENDING') return { code: 'AWAITING_PAYMENT', label: 'Aguardando pagamento', tone: 'amber' };
  if (p.status === 'SIGNED') return { code: 'SIGNED', label: 'Assinada, falta cobrança', tone: 'amber' };
  return { code: 'PROPOSAL', label: 'Proposta em andamento', tone: 'amber' };
}

/** Telefone só com números e sem o 55 do país, para comparar cadastros. */
export const phoneKey = (phone: string) => phone.replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
