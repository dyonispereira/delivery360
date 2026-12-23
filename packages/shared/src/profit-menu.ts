/**
 * Menu do Gerente de lucro: chega todo dia no WhatsApp do dono em imagem, com as opções numeradas.
 * O dono responde com o número (ou vários: "1, 3 e 5") e recebe um resumo em imagem para cada um.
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

/** Hora padrão do envio, no relógio da loja. */
export const PROFIT_MENU_HOUR = 9;
/** Depois da hora marcada, até quantas horas o menu ainda pode sair (ex.: o WhatsApp voltou mais tarde). */
export const PROFIT_MENU_WINDOW_HOURS = 4;

export function profitMenuDue(hourNow: number, hour: number) {
  return hourNow >= hour && hourNow < hour + PROFIT_MENU_WINDOW_HOURS;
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
