import { formatBRL } from './orders';
import { SECTION_ANSWERS, sectionFactsLines, suspectSheet, type ProfitSections, type SectionIntent } from './profit-sections';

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

export type ProfitIntent = 'ajuda' | 'resumo' | 'canais' | 'produtos' | 'piores' | SectionIntent;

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

const MONTHS = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const MONTH_LABELS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

const firstDay = (day: string) => `${day.slice(0, 8)}01`;
/** Último dia do mês do dia. */
const lastDay = (day: string) => {
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
/** Primeiro dia do mês anterior. */
const prevMonth = (day: string) => firstDay(addDays(firstDay(day), -1));

const COMPARE = /compar|\bcresc|\bca(iu|iram|indo)\b|(mais|menos|melhor|pior) (do )?que|em relacao|\bversus\b|\bvs\b|aument(ou|aram)|diminu/;

/** Período escrito na pergunta, ou null. `today` é AAAA-MM-DD (Brasília). */
function namedPeriod(t: string, today: string): ProfitPeriod | null {
  const one = (d: string, label: string) => ({ from: d, to: d, label });
  if (/\banteontem\b/.test(t)) return one(addDays(today, -2), 'anteontem');
  // "vendi mais que ontem?" é sobre hoje; ontem é a comparação.
  if (/\bhoje\b/.test(t)) return one(today, 'hoje');
  if (/\bontem\b/.test(t)) return COMPARE.test(t) ? one(today, 'hoje') : one(addDays(today, -1), 'ontem');
  const date = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/);
  if (date) {
    const md = `${date[2].padStart(2, '0')}-${date[1].padStart(2, '0')}`;
    const day = date[3] ? `${date[3]}-${md}` : `${today.slice(0, 4)}-${md}` > today ? `${Number(today.slice(0, 4)) - 1}-${md}` : `${today.slice(0, 4)}-${md}`;
    const real = new Date(`${day}T00:00:00Z`);
    if (day <= today && !Number.isNaN(real.getTime()) && real.toISOString().slice(0, 10) === day) return one(day, `em ${day.split('-').reverse().join('/')}`);
  }
  const compare = COMPARE.test(t);
  if (/\bsemana passada\b|\bsemana anterior\b/.test(t) && !compare) {
    const monday = addDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
    return { from: addDays(monday, -7), to: addDays(monday, -1), label: 'semana passada' };
  }
  const last = t.match(/\b(\d{1,3}) dias\b/);
  // "clientes sem pedir há 30 dias" também cai aqui: não atrapalha, o texto diz o período.
  if (last && Number(last[1]) >= 2) {
    const n = Math.min(365, Number(last[1]));
    return { from: addDays(today, -(n - 1)), to: today, label: `últimos ${n} dias` };
  }
  // "dia da semana" fala do dia (segunda, terça...), não do período.
  if (/\bsemana\b/.test(t.replace(/dias? da semana/g, ''))) return { from: addDays(today, -6), to: today, label: 'últimos 7 dias' };
  if (/\bmes passado\b|\bultimo mes\b|\bmes anterior\b/.test(t) && !compare) return { from: prevMonth(today), to: addDays(firstDay(today), -1), label: 'mês passado' };
  const m = MONTHS.findIndex((name) => new RegExp(`\\b${name}\\b`).test(t));
  if (m >= 0) {
    const mm = String(m + 1).padStart(2, '0');
    const year = Number(today.slice(0, 4)) - (mm > today.slice(5, 7) ? 1 : 0);
    const from = `${year}-${mm}-01`;
    const end = lastDay(from);
    return { from, to: end > today ? today : end, label: `em ${MONTH_LABELS[m]}` };
  }
  if (/\bano\b/.test(t) && !/ano passado/.test(t)) return { from: `${today.slice(0, 4)}-01-01`, to: today, label: 'este ano' };
  if (/\bmes\b/.test(t)) return { from: firstDay(today), to: today, label: 'este mês' };
  return null;
}

/**
 * Período da pergunta. Sem período escrito = mês atual até hoje; nas perguntas de movimento por dia da semana e
 * horário, últimas 4 semanas, para cada dia da semana aparecer o mesmo número de vezes.
 */
export function profitPeriod(text: string, today: string, intent?: ProfitIntent | null): ProfitPeriod {
  const named = namedPeriod(plain(text), today);
  if (named) return named;
  if (intent === 'movimento' || intent === 'horarios') return { from: addDays(today, -28), to: addDays(today, -1), label: 'nas últimas 4 semanas' };
  return { from: firstDay(today), to: today, label: 'este mês' };
}

/** Com o que comparar: mês contra os mesmos dias do mês anterior; os outros contra o mesmo número de dias logo antes. */
export function previousProfitPeriod(p: ProfitPeriod): ProfitPeriod {
  if (p.from === firstDay(p.from) && p.to !== p.from && p.to.slice(0, 7) === p.from.slice(0, 7)) {
    const from = prevMonth(p.from);
    const end = lastDay(from);
    const same = `${from.slice(0, 8)}${p.to.slice(8)}`;
    return p.to === lastDay(p.to) || same > end ? { from, to: end, label: 'o mês anterior' } : { from, to: same, label: 'os mesmos dias do mês anterior' };
  }
  const n = Math.round((Date.parse(p.to) - Date.parse(p.from)) / 86_400_000) + 1;
  return { from: addDays(p.from, -n), to: addDays(p.from, -1), label: n === 1 ? 'o dia anterior' : `os ${n} dias anteriores` };
}

/** Pedido de conselho ou explicação: quem responde é a IA (com todos os números na mão). */
const ADVICE = /vale a pena|\bcomo (eu )?(aumentar|melhorar|vender|faco|fazer|reduzir|diminuir|subir)|o que (eu )?(faco|fazer|posso|devo)|\bdev(o|eria)\b|suger|dicas?\b|^(por que|porque|pq) (?!(voce )?nao (tem|traz|mostra|aparece))/;

/** Assuntos com resposta pronta, na ordem em que são testados (o mais específico primeiro). */
const TOPICS: [ProfitIntent, RegExp][] = [
  ['analise', /\banalis|diagnostico|(resumo|visao) geral|falta(ndo)? (dado|cadastr)|dados (que )?falta|que falta cadastr/],
  ['semFicha', /sem ficha|sem custo|fichas? tecnicas?/],
  ['perdas', /\bperdas?\b|desperdic|estrag|vencimento/],
  ['estoque', /estoque|insumo|ingrediente|acabando|em falta|\brepor\b|\bcomprar\b|\bcompras\b/],
  ['contas', /\bcontas?\b|boleto|vencid|a pagar|a receber|\bcaixa\b|fluxo|fiado|\bdividas?\b/],
  ['cancelados', /cancel|devolu/],
  ['avaliacoes', /avaliac|\bnotas?\b(?! fisca)|estrela|reclamac/],
  ['clientes', /client|fregues|sumid/],
  ['entregas', /entreg|motoboy|bairro/],
  ['horarios', /\bhoras?\b|horario|\bpico\b/],
  ['porDia', /por dia\b|dia a dia|cada dia|diari[oa]/],
  ['movimento', /moviment|dias? da semana|dias? (que )?(mais|menos|fraco|forte|vend)|(melhor|melhores|pior|piores|qual|quais|que) dias?\b/],
  ['comparacao', COMPARE],
  ['dre', /lucro liquido|\bdre\b|despesa|\bgast(o|os|ei|amos)\b|salario|aluguel|\bfolha\b|funcionari|\bcmv\b|depois das contas/],
  ['pagamentos', /pagamento|\bpix\b|cartao|cartoes|em dinheiro|maquininha/],
  ['descontos', /descont|cupom|cupons|promoc/],
];

/** Pergunta comum com resposta pronta. `null` = pergunta livre (vai para a IA, se ligada). */
export function profitIntent(text: string): ProfitIntent | null {
  const t = plain(text).replace(/[?!.,]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t || /^(oi|ola|menu|ajuda|help|bom dia|boa tarde|boa noite)$/.test(t)) return 'ajuda';
  if (ADVICE.test(t)) return null;
  const topic = topicOf(t);
  // Pergunta comprida costuma misturar assuntos: a IA lê todos os números e responde melhor.
  if (topic && t.split(' ').length <= 9) return topic;
  if (/prejuizo|pior|menos lucr|nao (da|dao) lucro|perd(e|endo) dinheiro/.test(t)) return 'piores';
  if (/canal|canais|ifood|\b99|keeta|aplicativo|\bapps?\b/.test(t)) return 'canais';
  if (/produto|prato|item|itens|lanche|mais vend|mais lucr|ranking/.test(t)) return 'produtos';
  if (/origem|\bsalao\b|balcao|\bpdv\b|totem|telefone|cardapio digital|\bsite\b/.test(t) && t.split(' ').length <= 9) return 'origens';
  // Pergunta curta sobre lucro ou vendas ("qual o lucro do mês?", "quanto vendi ontem") sai pronta.
  if (/lucro|vendi|vendas?|faturei|faturamento|resultado|resumo|ticket|pedidos|como (estou|esta|foi)/.test(t) && t.split(' ').length <= 7) return 'resumo';
  return null;
}

/** Assunto citado, sem olhar o tamanho nem o tipo da pergunta. Também escolhe a resposta pronta quando a IA não responde. */
export function topicOf(text: string): ProfitIntent | null {
  const t = plain(text);
  return TOPICS.find(([, re]) => re.test(t))?.[0] ?? null;
}

export interface ProfitFacts extends ProfitSections {
  store: string;
  period: ProfitPeriod;
  orders: number;
  revenueCents: number;
  /** Receita − custo dos produtos (ficha técnica) − taxas variáveis (comissão, cartão, imposto). */
  profitCents: number;
  marginPct: number | null;
  channels: { label: string; orders: number; revenueCents: number; resultCents: number }[];
  /** Produtos do mais lucrativo para o menos (`resultPct` null = sem ficha técnica). */
  products: { name: string; quantity: number; revenueCents: number; costCents: number; profitCents: number; resultPct: number | null }[];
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
  '• *análise geral* (tudo junto e o que falta cadastrar)',
  '• *vendas por dia*, *dia com menos movimento*, *horário de pico*',
  '• *estoque*, *perdas*, *contas a pagar*, *lucro líquido*',
  '• *clientes*, *entregas*, *cancelados*, *avaliações*',
  '• *formas de pagamento*, *descontos*, *comparar com o mês passado*',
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
  return f.missingCost ? [`_${f.missingCost} produto(s) sem ficha técnica: o lucro deles está maior do que o real. Pergunte "sem ficha" para ver quais._`] : [];
}

/** Resposta pronta (sem IA), no formato do WhatsApp. */
export function profitAnswer(f: ProfitFacts, intent: ProfitIntent): string {
  if (intent === 'ajuda') return PROFIT_HELP;
  if (intent in SECTION_ANSWERS) return SECTION_ANSWERS[intent as SectionIntent](f).join('\n');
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
      ...worst.map((p) => `• ${p.name}: ${pct(p.resultPct)} de lucro (${brl(p.profitCents)} em ${p.quantity} vendidos)${suspectSheet(p) ? `: vendido a ${brl(Math.round(p.revenueCents / p.quantity))}, custo da ficha ${brl(Math.round(p.costCents / p.quantity))}. *Confira a ficha*` : ''}`),
      'Dica: revise o preço ou a ficha técnica desses pratos.',
      ...costNote(f),
    ].join('\n');
  }
  // Sem ficha o custo é zero: não vale como campeão de lucro.
  const best = f.products.find((p) => p.resultPct !== null && p.profitCents > 0);
  return [...summaryLines(f), ...(best ? [`• Campeão de lucro: ${best.name} (${brl(best.profitCents)})`] : []), ...costNote(f)].join('\n');
}

/** Resumo curto que vai para a IA: só números já calculados, nada de dado de cliente. */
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
    ...sectionFactsLines(f),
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
