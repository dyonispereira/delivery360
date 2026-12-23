/**
 * Botão "Abrir / Fechar cardápio digital" da Home (regra pura).
 * A pausa manual fica por cima do horário: fechada, o site mostra o cardápio, mas não aceita pedido novo
 * (entrega, retirada nem agendado). Abrir tira só a pausa: o horário e o agendamento voltam a valer.
 * PDV, telefone, totem, salão pelo QR e apps (iFood...) não olham esta pausa.
 */

import { tzOffsetMinutes } from '@delivery360/shared';

export const DIGITAL_MENU_PAUSED_MESSAGE = 'Loja fechada para pedidos pelo cardápio digital.';

export type DigitalMenuState = 'OPEN' | 'SCHEDULE_ONLY' | 'CLOSED_BY_HOURS' | 'PAUSED' | 'FREE_LIMIT' | 'OVERDUE';

export interface DigitalMenuStatus {
  /** A pausa manual (o que o botão grava). */
  paused: boolean;
  /** O que vale agora, juntando a pausa, o horário e o agendamento. */
  state: DigitalMenuState;
  /** Aceita pedido para agora pelo site. */
  open: boolean;
  /** Explicação curta para o dono. */
  reason: string;
}

export function digitalMenuStatus(input: {
  paused: boolean;
  /** Aberta pelo horário (ou pelo botão "Loja aberta" da configuração, sem horário automático). */
  hoursOpen: boolean;
  /** Fechada pelo horário: quando abre de novo (ISO). */
  opensAt?: string | null;
  /** Há horários de agendamento para o cliente escolher agora. */
  canSchedule: boolean;
  /** Fuso da loja (vazio = Brasília). */
  timezone?: string | null;
  /** Limite do plano grátis atingido e ainda não pago. */
  freeLimit?: boolean;
  /** Loja bloqueada por fatura da Restora360 em atraso. */
  overdue?: boolean;
}): DigitalMenuStatus {
  const { paused } = input;
  if (input.overdue) {
    return { paused, state: 'OVERDUE', open: false, reason: 'Pedidos bloqueados por fatura da Restora360 em atraso. Pague em Faturas para voltar a receber.' };
  }
  if (paused) {
    return { paused, state: 'PAUSED', open: false, reason: 'Você fechou o cardápio digital. Ninguém finaliza pedido pelo site, nem agendado, até você abrir de novo.' };
  }
  if (input.freeLimit) {
    return { paused, state: 'FREE_LIMIT', open: false, reason: 'Limite de pedidos do plano grátis atingido neste mês. Pague em Faturas (Pix ou cartão) para voltar a receber pedidos pelo site.' };
  }
  if (input.hoursOpen) return { paused, state: 'OPEN', open: true, reason: 'Recebendo pedidos pelo cardápio digital.' };
  const when = input.opensAt ? ` Abre ${opensLabel(input.opensAt, input.timezone)}.` : '';
  if (input.canSchedule) {
    return { paused, state: 'SCHEDULE_ONLY', open: false, reason: `Fora do horário de funcionamento: o site aceita só pedido agendado.${when}` };
  }
  return { paused, state: 'CLOSED_BY_HOURS', open: false, reason: `Fora do horário de funcionamento (ou a loja está marcada como fechada na configuração).${when}` };
}

/** "às 18:00" ou "sex. às 18:00", no fuso da loja. */
function opensLabel(iso: string, tz?: string | null): string {
  const d = new Date(iso);
  const br = (x: Date) => new Date(x.getTime() + tzOffsetMinutes(tz) * 60_000);
  const day = br(d).toISOString().slice(0, 10);
  const today = br(new Date()).toISOString().slice(0, 10);
  const hhmm = br(d).toISOString().slice(11, 16);
  if (day === today) return `hoje às ${hhmm}`;
  const weekday = ['dom.', 'seg.', 'ter.', 'qua.', 'qui.', 'sex.', 'sáb.'][br(d).getUTCDay()];
  return `${weekday} às ${hhmm}`;
}
