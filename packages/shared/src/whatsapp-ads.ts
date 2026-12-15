/**
 * Anúncio com destino WhatsApp: o link abre a conversa com a loja e já traz uma mensagem
 * com o marcador da campanha. O robô lê o marcador e responde com o cardápio rastreado.
 */
const MARKER = /\[R360:([a-z0-9-]{2,60})\]\s*$/;

/** Mensagem que o cliente envia ao clicar no anúncio. */
export function whatsappAdMessage(code: string) {
  return `Olá! Quero ver o cardápio. [R360:${code}]`;
}

/** Link wa.me do anúncio; vazio sem telefone da loja. */
export function whatsappAdLink(phone: string | null | undefined, code: string) {
  const digits = (phone ?? '').replace(/\D/g, '');
  return digits ? `https://wa.me/${digits}?text=${encodeURIComponent(whatsappAdMessage(code))}` : '';
}

/** Código da campanha no fim da mensagem recebida (ou nada). */
export function parseWhatsappAdCode(text: string) {
  return MARKER.exec(text)?.[1];
}
