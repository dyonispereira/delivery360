/**
 * Chat da entrega: o motoboy e o cliente trocam mensagens curtas enquanto o pedido está a caminho
 * (ex.: "Cheguei, estou na frente", "Já estou descendo"). Abre na retirada e fecha na entrega
 * ou no cancelamento. A loja só lê (aparece no detalhe do pedido).
 */
import { distanceMeters, isGeoPoint } from './delivery-distance';

export type ChatSender = 'COURIER' | 'CUSTOMER';

export const CHAT_MAX_LENGTH = 300;
/** Quantas mensagens cada lado manda por pedido (evita abuso). */
export const CHAT_MAX_PER_SIDE = 40;
/** Perto do endereço: o app do motoboy destaca "Cheguei! Avise o cliente". */
export const NEAR_ADDRESS_METERS = 200;
/** Sinal de GPS mais velho que isso não vale para dizer que chegou. */
export const NEAR_ADDRESS_MAX_AGE_MS = 3 * 60 * 1000;
/** O cliente recebe no máximo um aviso no WhatsApp a cada intervalo, mesmo com várias mensagens. */
export const CHAT_WHATSAPP_GAP_MS = 3 * 60 * 1000;

export const ARRIVED_MESSAGE = 'Cheguei! Estou na frente do endereço.';

export const COURIER_QUICK_MESSAGES = [
  ARRIVED_MESSAGE,
  'Não estou achando o número. Pode me orientar?',
  'Pode descer, por favor?',
  'Estou chegando, uns 2 minutinhos.',
] as const;

export const CUSTOMER_QUICK_MESSAGES = [
  'Já estou descendo!',
  'Pode deixar na portaria, por favor.',
  'Aguarde um minutinho, por favor.',
  'Pode tocar a campainha.',
] as const;

/** Só dá para escrever com o pedido a caminho (depois da retirada e antes da entrega). */
export function chatOpen(status: string): boolean {
  return status === 'OUT_FOR_DELIVERY';
}

/** Texto limpo (sem espaços sobrando, no máximo CHAT_MAX_LENGTH); null = vazio. */
export function cleanChatText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, CHAT_MAX_LENGTH)
    .trim();
  return text ? text : null;
}

/**
 * O motoboy está na frente do endereço? Precisa de GPS recente e do ponto do cliente.
 * Sem dados devolve null (a tela mostra o chat do mesmo jeito, só sem o destaque).
 */
export function nearAddress(
  courier: { lat?: number | null; lng?: number | null; at?: Date | string | null },
  destination: { lat?: number | null; lng?: number | null },
  now: Date = new Date(),
): { near: boolean; meters: number } | null {
  const c = { lat: courier.lat ?? NaN, lng: courier.lng ?? NaN };
  const d = { lat: destination.lat ?? NaN, lng: destination.lng ?? NaN };
  if (!isGeoPoint(c) || !isGeoPoint(d) || !courier.at) return null;
  if (now.getTime() - new Date(courier.at).getTime() > NEAR_ADDRESS_MAX_AGE_MS) return null;
  const meters = distanceMeters(c, d);
  return { near: meters <= NEAR_ADDRESS_METERS, meters };
}

/** Aviso no WhatsApp do cliente quando o motoboy escreve (com o link para responder). */
export function chatWhatsappText(p: { courierName: string; storeName: string; orderNumber: number; text: string; url: string }): string {
  const first = p.courierName.trim().split(/\s+/)[0] || 'O motoboy';
  return [
    `🛵 *${first}*, motoboy da ${p.storeName}, mandou uma mensagem sobre o pedido #${p.orderNumber}:`,
    `"${p.text}"`,
    '',
    `Responda por aqui: ${p.url}`,
  ].join('\n');
}

/** O aviso no WhatsApp sai na primeira mensagem do motoboy e depois só com intervalo. */
export function shouldNotifyCustomer(lastNotifiedAt: Date | string | null | undefined, now: Date = new Date()): boolean {
  if (!lastNotifiedAt) return true;
  return now.getTime() - new Date(lastNotifiedAt).getTime() >= CHAT_WHATSAPP_GAP_MS;
}
