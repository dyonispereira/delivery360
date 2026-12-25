/**
 * Áudio do cliente no robô de pedidos: limites, custo e preparo do texto (regras puras).
 * O áudio vira texto num serviço de transcrição (Groq, Whisper) e segue o mesmo caminho da mensagem escrita.
 */

/** Áudio maior que isto não é ouvido: o robô pede um mais curto ou por escrito. */
export const ORDER_BOT_AUDIO_MAX_SECONDS = 60;
/** Tamanho máximo do arquivo (a duração informada pelo aparelho do cliente não é garantia). */
export const ORDER_BOT_AUDIO_MAX_BYTES = 2_000_000;
/** Áudios ouvidos por loja e dia. Passou disso, o robô pede para escrever. */
export const ORDER_BOT_AUDIO_DAILY_LIMIT = 100;

/** Groq whisper-large-v3-turbo: US$ 0,04 por hora de áudio, com mínimo de 10 segundos. Em milionésimos de dólar. */
export function audioCostMicros(seconds: number) {
  return Math.ceil((Math.max(10, seconds) * 40_000) / 3600);
}

/** Nomes do cardápio para o reconhecimento acertar "x-tudo", "guaraná" etc. O serviço aceita pouco texto. */
export function audioPrompt(products: string[]): string {
  let out = 'Pedido de restaurante no WhatsApp. Cardápio: ';
  for (const [i, name] of products.entries()) {
    const next = `${i ? ', ' : ''}${name.trim()}`;
    if (out.length + next.length > 400) break;
    out += next;
  }
  return `${out}.`;
}

/** Frases que o reconhecimento inventa quando o áudio é só barulho ou silêncio. */
const NOISE = /amara\.org|legendas? (?:pela|por|da) |transcri[cç][aã]o (?:e legendas|por)|inscreva-se no canal|obrigad[oa] por assistir/i;

export interface AudioSegment {
  text: string;
  /** Chance de não ter fala no trecho (0 a 1). */
  noSpeech: number;
  /** Confiança média (logaritmo; perto de 0 = boa). */
  confidence: number;
}

/**
 * Texto falado pronto para o robô ler: tira os trechos sem fala e troca os pontos que o reconhecimento põe
 * entre as frases por vírgulas ("Rua A, número 10. Bairro Centro."). Vazio = não deu para entender.
 */
export function spokenText(segments: AudioSegment[]): string {
  const text = segments
    .filter((s) => !(s.noSpeech > 0.6 && s.confidence < -1))
    .map((s) => s.text.trim())
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (NOISE.test(text)) return '';
  const clean = text.replace(/[.!…]+\s+/g, ', ').replace(/[\s.,!…]+$/, '').trim();
  return /[\p{L}\d]/u.test(clean) ? clean : '';
}

/** O robô mostra o que ouviu, para o cliente corrigir se entendeu errado. */
export function heardLine(text: string) {
  const short = text.length > 200 ? `${text.slice(0, 200).trimEnd()}…` : text;
  return `🎤 Ouvi: "${short}"`;
}

export type AudioProblem = 'LONG' | 'UNCLEAR' | 'UNAVAILABLE';
export const AUDIO_PROBLEM_REPLY: Record<AudioProblem, string> = {
  LONG: 'Esse áudio ficou grande para mim 😅 Pode mandar um de até 1 minuto ou escrever?',
  UNCLEAR: 'Não consegui entender o áudio. Pode falar de novo, mais perto do celular, ou escrever?',
  UNAVAILABLE: 'Agora não consigo ouvir áudio. Pode escrever, por favor?',
};
