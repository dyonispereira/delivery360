/**
 * Opções do Gerente de lucro no WhatsApp do dono. Todo dia elas chegam sozinhas em imagem (PROFIT_DAY).
 * O dono também pode mandar "menu" e responder com o número (ou vários: "1, 3 e 5") para receber na hora.
 * O número de cada opção é fixo: o dono decora. Opção nova entra no fim.
 */
export interface ProfitMenuOption {
  /** Texto no menu e no botão do painel. */
  label: string;
  /** Pergunta que o gerente responde (sempre com resposta pronta, sem IA). */
  question: string;
  hint: string;
}

export const PROFIT_MENU: ProfitMenuOption[] = [
  { label: 'Lucro de ontem', question: 'lucro de ontem', hint: 'vendas, lucro e ticket' },
  { label: 'Resumo da semana', question: 'resumo da semana', hint: 'os últimos 7 dias' },
  { label: 'Canais do mês', question: 'canais do mês', hint: 'loja própria e apps' },
  { label: 'Produtos do mês', question: 'produtos do mês', hint: 'os que mais dão lucro' },
  { label: 'Prejuízo', question: 'prejuízo', hint: 'pratos com menos lucro' },
  { label: 'Análise geral', question: 'análise geral', hint: 'a loja inteira em uma página' },
  { label: 'Vendas por dia do mês', question: 'vendas por dia do mês', hint: 'dia a dia, com a média' },
  { label: 'Dia com menos movimento', question: 'dia com menos movimento', hint: 'média por dia da semana' },
  { label: 'Horário de pico', question: 'horário de pico', hint: 'pedidos hora a hora' },
  { label: 'Estoque', question: 'estoque', hint: 'em falta e acabando' },
  { label: 'Contas a pagar', question: 'contas a pagar', hint: 'vencidas e próximas' },
  { label: 'Lucro líquido do mês', question: 'lucro líquido do mês', hint: 'depois das despesas' },
  { label: 'Clientes do mês', question: 'clientes do mês', hint: 'novos, fiéis e sumidos' },
  { label: 'Entregas do mês', question: 'entregas do mês', hint: 'tempo, bairros e motoboys' },
  { label: 'Sem ficha', question: 'sem ficha', hint: 'produtos sem custo' },
];

/**
 * Envios do dia: as 15 opções em 5 momentos, das 7h às 17h, no relógio da loja. Cada momento responde uma pergunta do dono
 * e chega de uma vez (3 imagens seguidas = um aviso só). Nada das 11h às 14h, na correria do almoço.
 * `items` são os números de PROFIT_MENU; cada opção aparece uma vez no dia.
 */
export interface ProfitDayBlock {
  time: string;
  title: string;
  items: number[];
}

export const PROFIT_DAY: ProfitDayBlock[] = [
  { time: '07:00', title: 'Para começar o dia', items: [1, 11, 10] },
  { time: '09:00', title: 'Como estão as vendas', items: [2, 7, 3] },
  { time: '10:30', title: 'O que dá lucro no cardápio', items: [4, 5, 15] },
  { time: '14:30', title: 'Movimento e entregas', items: [8, 9, 14] },
  { time: '16:30', title: 'Resultado do mês', items: [13, 12, 6] },
];

/** Atraso máximo de um envio (ex.: o WhatsApp da loja voltou depois). Passou disso, fica para amanhã: não acumula. */
export const PROFIT_DAY_WINDOW_MINUTES = 60;
/** Depois desta hora não sai mais nada. */
const PROFIT_DAY_END = 17 * 60;

const toMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

/** Envio que está na hora, pelos minutos desde a meia-noite na loja. Os envios ficam a 90 min ou mais, então é no máximo um. */
export function profitBlockDue(minutes: number): ProfitDayBlock | null {
  if (minutes > PROFIT_DAY_END) return null;
  return PROFIT_DAY.find((b) => minutes >= toMinutes(b.time) && minutes < toMinutes(b.time) + PROFIT_DAY_WINDOW_MINUTES) ?? null;
}

/** Dono pedindo o menu de novo. */
export function isMenuRequest(text: string) {
  return /^\s*(0|menu|op[cç][oõ]es)\s*[.!]?\s*$/i.test(text.replace(/[\ufe0f\u20e3]/g, ''));
}

/**
 * Números escolhidos na resposta: "1", "1, 3 e 5", "opção 2", "2️⃣". Sem repetir e na ordem escrita.
 * null = não é uma escolha do menu (é uma pergunta escrita). `invalid` = número fora do menu.
 */
export function parseMenuChoice(text: string): { options: number[]; invalid: number[] } | null {
  const t = text
    .toLowerCase()
    .replace(/[\ufe0f\u20e3]/g, ' ')
    .replace(/op[cç](ão|ao|ões|oes)|n[uú]meros?|itens|item/g, ' ')
    .trim();
  if (!/^\d{1,2}(?:(?:[\s,;.+&]|\be\b)+\d{1,2})*[\s.,;!]*$/.test(t)) return null;
  const all = [...new Set((t.match(/\d+/g) ?? []).map(Number))];
  const ok = (n: number) => n >= 1 && n <= PROFIT_MENU.length;
  return { options: all.filter(ok), invalid: all.filter((n) => !ok(n)) };
}

/** Menu em texto: usado quando a imagem não sai. */
export function profitMenuText(store: string) {
  return [`*Gerente de lucro* · ${store}`, 'Responda com o número do que quer ver:', ...PROFIT_MENU.map((o, i) => `*${i + 1}* ${o.label}`), '_Pode pedir mais de um: 1, 3 e 5._'].join('\n');
}
