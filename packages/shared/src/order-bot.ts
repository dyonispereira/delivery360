import { formatBRL } from './orders';

/**
 * Robô de pedidos no WhatsApp da loja (versão 1).
 *
 * Responde o cliente com o cardápio, horário, entrega, pagamento e endereço a partir dos dados da loja,
 * sugere o prato que dá mais lucro (pela ficha técnica) e leva o cliente ao cardápio digital, onde ele
 * fecha o pedido e paga no Pix. Perguntas fora disso vão para a IA (barata, com limite por loja e dia).
 * Quando alguém da loja responde na conversa, o robô fica quieto naquela conversa por um tempo.
 */

/** Respostas da IA por loja e dia. Passou disso, o robô manda o cardápio e chama a equipe. */
export const ORDER_BOT_AI_DAILY_LIMIT = 60;
/** Silêncio do robô numa conversa depois que alguém da loja respondeu ou o cliente pediu atendente. */
export const ORDER_BOT_PAUSE_MINUTES = 120;

export type BotIntent = 'saudacao' | 'cardapio' | 'horario' | 'entrega' | 'pagamento' | 'endereco' | 'pedido' | 'humano' | 'obrigado';

export interface BotSuggestion {
  id: string;
  name: string;
  priceCents: number;
}

export interface BotFacts {
  store: string;
  menuUrl: string;
  open: boolean;
  /** "abre hoje às 18:00", "fecha às 23:00" (já no fuso da loja). */
  hoursNote: string;
  acceptsDelivery: boolean;
  acceptsPickup: boolean;
  estimatedMinutes: number;
  minOrderCents: number;
  /** Nomes das formas de pagamento aceitas. */
  payments: string[];
  address: string | null;
  suggestion: BotSuggestion | null;
  /** Alguns pratos com preço, para a IA responder dúvidas de cardápio. */
  highlights: { name: string; priceCents: number }[];
}

function plain(text: string) {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[?!.,;]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Mensagem comum com resposta pronta. `null` = pergunta livre (IA, se ligada). */
export function botIntent(text: string): BotIntent | null {
  const t = plain(text);
  if (!t) return null;
  if (/atendente|falar com (alguem|uma pessoa|humano|o dono|gerente)|pessoa de verdade|humano/.test(t)) return 'humano';
  if (/^(obrigad[oa]|valeu|vlw|ok|blz|beleza|show|top|perfeito)( .*)?$/.test(t) && t.split(' ').length <= 4) return 'obrigado';
  if (/\b(cardapio|menu|link)\b|o que (tem|voces tem)\b|quais (os )?(pratos|lanches|sabores)\b/.test(t)) return 'cardapio';
  if (/\b(horarios?|abre|abrem|abrir|fecha|fecham|aberto|abertos|funciona|funcionam|funcionando)\b|que horas/.test(t)) return 'horario';
  if (/\b(entrega|entregam|entregar|taxa|frete|delivery|demora|demorar|tempo|retirar|retirada|buscar)\b/.test(t)) return 'entrega';
  if (/\b(pix|cartao|dinheiro|pagamento|pagar|aceita|aceitam|troco)\b/.test(t)) return 'pagamento';
  if (/\b(endereco|localizacao)\b|onde (fica|voces ficam|e a loja)/.test(t)) return 'endereco';
  if (/\bquero (pedir|fazer|um|uma)\b|fazer (um )?pedido|\b(pedir|encomendar)\b|\bme ve\b|\bmanda (um|uma)\b/.test(t)) return 'pedido';
  if (/^(oi+|ola|opa|eae|e ai|bom dia|boa tarde|boa noite|boa)( .*)?$/.test(t) && t.split(' ').length <= 5) return 'saudacao';
  return null;
}

const money = (c: number) => formatBRL(c);

/** Link do cardápio que já abre o prato sugerido. */
export function suggestionUrl(menuUrl: string, s: BotSuggestion) {
  const u = new URL(menuUrl);
  u.searchParams.set('produto', s.id);
  return u.href;
}

function suggestLine(f: BotFacts) {
  return f.suggestion ? `⭐ Sugestão da casa: *${f.suggestion.name}* por ${money(f.suggestion.priceCents)}: ${suggestionUrl(f.menuUrl, f.suggestion)}` : '';
}

function closedLine(f: BotFacts) {
  return f.open ? '' : `No momento estamos fechados${f.hoursNote ? ` (${f.hoursNote})` : ''}.`;
}

/** Resposta pronta no formato do WhatsApp. */
export function botReply(f: BotFacts, intent: BotIntent): string {
  const menu = `📲 Cardápio e pedido com Pix: ${f.menuUrl}`;
  const lines = (...l: string[]) => l.filter(Boolean).join('\n');
  switch (intent) {
    case 'saudacao':
      return lines(`Olá! Aqui é o atendimento automático de *${f.store}* 😊`, closedLine(f), menu, suggestLine(f), 'Pode me perguntar sobre horário, entrega ou pagamento.');
    case 'cardapio':
    case 'pedido':
      return lines(
        intent === 'pedido' ? 'Bora! Pelo link você escolhe, vê o total com a entrega e paga no Pix na hora:' : 'Nosso cardápio completo:',
        f.menuUrl,
        suggestLine(f),
        closedLine(f),
      );
    case 'horario':
      return lines(f.open ? `Estamos *abertos* agora${f.hoursNote ? ` (${f.hoursNote})` : ''}.` : closedLine(f), menu);
    case 'entrega': {
      const modes = [f.acceptsDelivery && 'entrega', f.acceptsPickup && 'retirada no local'].filter(Boolean).join(' e ') || 'pedidos no local';
      return lines(
        `Fazemos ${modes}. Tempo médio: ${f.estimatedMinutes} min.`,
        f.acceptsDelivery ? 'A taxa de entrega aparece no cardápio assim que você coloca o endereço.' : '',
        f.minOrderCents ? `Pedido mínimo: ${money(f.minOrderCents)}.` : '',
        menu,
      );
    }
    case 'pagamento':
      return lines(`Aceitamos: ${f.payments.join(', ') || 'Pix'}.`, 'No cardápio digital o Pix sai na hora, com QR Code.', menu);
    case 'endereco':
      return lines(f.address ? `📍 ${f.address}` : 'Pode retirar no nosso endereço; ele aparece no cardápio.', menu);
    case 'humano':
      return 'Certo! Já avisei a equipe, alguém responde por aqui em instantes. 🙏';
    case 'obrigado':
      return `Nós que agradecemos! Qualquer coisa é só chamar. ${f.menuUrl}`;
  }
}

/** Resumo curto da loja para a IA (sem dado de cliente). */
export function botFactsText(f: BotFacts): string {
  return [
    `Loja: ${f.store}. ${f.open ? 'Aberta agora' : 'Fechada agora'}${f.hoursNote ? ` (${f.hoursNote})` : ''}.`,
    `Entrega: ${f.acceptsDelivery ? 'sim (taxa calculada pelo endereço no cardápio)' : 'não'}. Retirada: ${f.acceptsPickup ? 'sim' : 'não'}. Tempo médio ${f.estimatedMinutes} min.${f.minOrderCents ? ` Pedido mínimo ${money(f.minOrderCents)}.` : ''}`,
    `Pagamento: ${f.payments.join(', ') || 'Pix'}.${f.address ? ` Endereço: ${f.address}.` : ''}`,
    f.highlights.length ? `Alguns pratos: ${f.highlights.map((h) => `${h.name} ${money(h.priceCents)}`).join('; ')}.` : '',
    f.suggestion ? `Sugestão da casa: ${f.suggestion.name} ${money(f.suggestion.priceCents)} (link ${suggestionUrl(f.menuUrl, f.suggestion)}).` : '',
    `Link do cardápio para pedir e pagar no Pix: ${f.menuUrl}`,
  ]
    .filter(Boolean)
    .join('\n');
}

export interface MarginCandidate {
  id: string;
  name: string;
  priceCents: number;
  /** Custo da ficha técnica por unidade (0 = sem ficha). */
  costCents: number;
}

/**
 * Prato para sugerir: o que deixa mais dinheiro por unidade (preço − custo da ficha), só entre os que têm
 * ficha e margem de pelo menos 40%. Sem nenhum assim, não sugere.
 */
export function pickSuggestion(list: MarginCandidate[]): BotSuggestion | null {
  const ok = list
    .filter((p) => p.costCents > 0 && p.priceCents > p.costCents && (p.priceCents - p.costCents) * 10 >= p.priceCents * 4)
    .sort((a, b) => b.priceCents - b.costCents - (a.priceCents - a.costCents) || a.name.localeCompare(b.name));
  return ok[0] ? { id: ok[0].id, name: ok[0].name, priceCents: ok[0].priceCents } : null;
}
