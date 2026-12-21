import { formatBRL } from './orders';

/**
 * Gerente de lucro: o dono pergunta pelo WhatsApp (ou no painel) e recebe os números do lucro.
 *
 * As contas são sempre feitas no código. A IA (quando ligada) só entende a pergunta livre e escreve
 * a resposta a partir de um resumo curto já calculado. Perguntas comuns ("lucro de ontem", "canais",
 * "produtos") saem prontas, sem gastar IA.
 */

/** Perguntas livres com IA por loja e dia. Passou disso, a resposta sai pronta (sem IA). */
export const PROFIT_AI_DAILY_LIMIT = 20;

/** Custo da IA (Claude Haiku 5.5) em milionésimos de dólar por token: US$ 0,10 e US$ 0,50 por milhão. */
export const PROFIT_AI_INPUT_MICROS_PER_TOKEN = 0.1;
export const PROFIT_AI_OUTPUT_MICROS_PER_TOKEN = 0.5;

export function profitAiCostMicros(inputTokens: number, outputTokens: number) {
  return Math.round(inputTokens * PROFIT_AI_INPUT_MICROS_PER_TOKEN + outputTokens * PROFIT_AI_OUTPUT_MICROS_PER_TOKEN);
}

export type ProfitIntent = 'ajuda' | 'resumo' | 'canais' | 'produtos' | 'piores';

export interface ProfitPeriod {
  from: string;
  to: string;
  label: string;
}

/** Texto sem acento e em minúsculas, para comparar palavras. */
function plain(text: string) {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function addDays(day: string, n: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Período citado na pergunta. Sem período = mês atual até hoje. `today` é AAAA-MM-DD (Brasília). */
export function profitPeriod(text: string, today: string): ProfitPeriod {
  const t = plain(text);
  if (/\bontem\b/.test(t)) {
    const d = addDays(today, -1);
    return { from: d, to: d, label: 'ontem' };
  }
  if (/\bhoje\b/.test(t)) return { from: today, to: today, label: 'hoje' };
  if (/\bsemana\b|\b7 dias\b/.test(t)) return { from: addDays(today, -6), to: today, label: 'últimos 7 dias' };
  if (/\bmes passado\b|\bultimo mes\b|\bmes anterior\b/.test(t)) {
    const first = `${today.slice(0, 8)}01`;
    const last = addDays(first, -1);
    return { from: `${last.slice(0, 8)}01`, to: last, label: 'mês passado' };
  }
  return { from: `${today.slice(0, 8)}01`, to: today, label: 'este mês' };
}

/** Pergunta comum com resposta pronta. `null` = pergunta livre (vai para a IA, se ligada). */
export function profitIntent(text: string): ProfitIntent | null {
  const t = plain(text).replace(/[?!.,]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || /^(oi|ola|menu|ajuda|help|bom dia|boa tarde|boa noite|\?)$/.test(t)) return 'ajuda';
  if (/prejuizo|pior|menos lucr|nao (da|dao) lucro|perd(e|endo) dinheiro/.test(t)) return 'piores';
  if (/canal|canais|ifood|99|keeta|aplicativo|\bapps?\b/.test(t)) return 'canais';
  if (/produto|prato|item|itens|lanche|mais vend|mais lucr|ranking/.test(t)) return 'produtos';
  // Pergunta curta sobre lucro ou vendas ("qual o lucro do mês?", "quanto vendi ontem") sai pronta.
  if (/lucro|vendi|vendas?|faturei|faturamento|resultado|resumo|como (estou|esta|foi)/.test(t) && t.split(' ').length <= 7) return 'resumo';
  return null;
}

export interface ProfitFacts {
  store: string;
  period: ProfitPeriod;
  orders: number;
  revenueCents: number;
  /** Receita − custo dos produtos (ficha técnica) − taxas variáveis (comissão, cartão, imposto). */
  profitCents: number;
  marginPct: number | null;
  channels: { label: string; orders: number; revenueCents: number; resultCents: number }[];
  /** Produtos do mais lucrativo para o menos (`resultPct` null = sem ficha técnica). */
  products: { name: string; quantity: number; revenueCents: number; profitCents: number; resultPct: number | null }[];
  /** Produtos vendidos sem ficha técnica (o custo deles fica zero). */
  missingCost: number;
}

const brl = (c: number) => formatBRL(c);
const pct = (v: number | null) => (v === null ? '-' : `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`);

export const PROFIT_HELP = [
  '*Gerente de lucro Restora360*',
  'Pergunte, por exemplo:',
  '• *lucro de ontem*',
  '• *resumo da semana*',
  '• *canais do mês* (iFood x loja própria)',
  '• *produtos do mês* (os que mais dão lucro)',
  '• *prejuízo* (pratos com menos lucro)',
  'Ou escreva sua dúvida do seu jeito.',
].join('\n');

function summaryLines(f: ProfitFacts) {
  const lines = [
    `*Lucro ${f.period.label}* · ${f.store}`,
    `• Vendas: *${brl(f.revenueCents)}* em ${f.orders} pedido(s)`,
    `• Lucro dos pratos: *${brl(f.profitCents)}* (${pct(f.marginPct)})`,
  ];
  if (f.orders) lines.push(`• Ticket médio: ${brl(Math.round(f.revenueCents / f.orders))}`);
  return lines;
}

function costNote(f: ProfitFacts) {
  return f.missingCost ? [`_${f.missingCost} produto(s) sem ficha técnica: o lucro deles está maior do que o real._`] : [];
}

/** Resposta pronta (sem IA), no formato do WhatsApp. */
export function profitAnswer(f: ProfitFacts, intent: ProfitIntent): string {
  if (intent === 'ajuda') return PROFIT_HELP;
  if (!f.orders && intent !== 'canais') return `*${f.store}* · ${f.period.label}: nenhuma venda registrada ainda.`;
  if (intent === 'canais') {
    const rows = f.channels.filter((c) => c.orders > 0);
    if (!rows.length) return `*${f.store}* · ${f.period.label}: nenhuma venda nos canais ainda.`;
    return [
      `*Canais ${f.period.label}* · ${f.store}`,
      ...rows.map((c) => `• ${c.label}: ${brl(c.revenueCents)} em ${c.orders} pedido(s), sobra *${brl(c.resultCents)}*`),
      '_Sobra = venda − custo da ficha técnica − comissão, taxas e imposto._',
    ].join('\n');
  }
  if (intent === 'produtos') {
    const top = f.products.slice(0, 5);
    return [
      `*Produtos que mais dão lucro ${f.period.label}*`,
      ...top.map((p, i) => `${i + 1}. ${p.name}: *${brl(p.profitCents)}* (${p.quantity} vendidos, ${p.resultPct === null ? 'sem ficha' : pct(p.resultPct)})`),
      ...costNote(f),
    ].join('\n');
  }
  if (intent === 'piores') {
    const worst = f.products.filter((p) => p.resultPct !== null).sort((a, b) => a.resultPct! - b.resultPct!).slice(0, 5);
    if (!worst.length) return ['*Pratos com menos lucro*', 'Ainda não dá para saber: cadastre a ficha técnica dos pratos.', ...costNote(f)].join('\n');
    return [
      `*Pratos com menos lucro ${f.period.label}*`,
      ...worst.map((p) => `• ${p.name}: ${pct(p.resultPct)} de lucro (${brl(p.profitCents)} em ${p.quantity} vendidos)`),
      'Dica: revise o preço ou a ficha técnica desses pratos.',
      ...costNote(f),
    ].join('\n');
  }
  const best = f.products[0];
  return [...summaryLines(f), ...(best ? [`• Campeão de lucro: ${best.name} (${brl(best.profitCents)})`] : []), ...costNote(f)].join('\n');
}

/** Resumo curto (poucas linhas) que vai para a IA: só números já calculados, nada de dado de cliente. */
export function profitFactsText(f: ProfitFacts): string {
  const ch = f.channels.filter((c) => c.orders > 0).map((c) => `${c.label}: venda ${brl(c.revenueCents)}, ${c.orders} ped., sobra ${brl(c.resultCents)}`);
  const pr = f.products.slice(0, 8).map((p) => `${p.name}: ${p.quantity} un., venda ${brl(p.revenueCents)}, lucro ${brl(p.profitCents)} (${pct(p.resultPct)})`);
  const worst = f.products.filter((p) => p.resultPct !== null).sort((a, b) => a.resultPct! - b.resultPct!).slice(0, 3).map((p) => `${p.name} (${pct(p.resultPct)})`);
  return [
    `Loja: ${f.store}. Período: ${f.period.label} (${f.period.from} a ${f.period.to}).`,
    `Vendas ${brl(f.revenueCents)}, ${f.orders} pedidos, lucro dos pratos ${brl(f.profitCents)} (${pct(f.marginPct)}).`,
    ch.length ? `Canais: ${ch.join('; ')}.` : 'Canais: sem vendas.',
    pr.length ? `Produtos por lucro: ${pr.join('; ')}.` : 'Produtos: sem vendas.',
    worst.length ? `Menor margem: ${worst.join(', ')}.` : '',
    f.missingCost ? `${f.missingCost} produtos sem ficha técnica (custo zero).` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Chave para comparar celulares do Brasil: o WhatsApp às vezes manda o número sem o 9 da frente
 * (55 65 9xxxx-xxxx chega como 55 65 xxxx-xxxx). Tira esse 9 dos dois lados.
 */
export function whatsappPhoneKey(phone: string): string {
  const d = phone.replace(/\D/g, '');
  return d.length === 13 && d.startsWith('55') && d[4] === '9' ? d.slice(0, 4) + d.slice(5) : d;
}
