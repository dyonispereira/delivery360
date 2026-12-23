import type { ProfitFacts } from './profit-assistant';
import { formatBRL } from './orders';
import { hourLabel, peakHour } from './customer-insights';

/**
 * Assuntos do Gerente de lucro além do lucro dos pratos: dias, horários, origem, pagamento, estoque, perdas,
 * clientes, entregas, contas, resultado (DRE), cancelamentos, descontos e avaliações.
 *
 * Aqui só tem texto e regra pura: a API busca os números nas mesmas fontes das telas e preenche `ProfitSections`.
 * Cada assunto tem a resposta pronta (para o dono) e uma versão curta (para a IA, sem nome de cliente nem de funcionário).
 */

export interface ProfitSections {
  /** Vendas dia a dia do período, com os dias sem venda (pedidos concluídos, valor dos produtos). */
  days?: { today: string; rows: { day: string; orders: number; revenueCents: number }[] };
  /** Pedidos por hora (0 a 23), no fuso da loja. */
  hours?: number[];
  /** De onde veio o pedido: site, balcão, salão, telefone, totem e apps. */
  origins?: { label: string; orders: number; revenueCents: number }[];
  /** Quanto os clientes pagaram em cada forma (com taxa de entrega e serviço). */
  payments?: { label: string; count: number; cents: number }[];
  /** Mesmo tamanho de período, antes deste. */
  previous?: { label: string; orders: number; revenueCents: number; profitCents: number };
  stock?: {
    items: number;
    inventoryCents: number;
    /** Itens com saldo mas sem custo cadastrado. */
    unpriced: number;
    out: { name: string; balance: string }[];
    low: { name: string; balance: string }[];
    withoutMin: number;
    /** Produtos ativos que não dá para montar com o estoque de agora. */
    blocked: { name: string; limitedBy: string }[];
    purchasesCents: number;
    purchases: number;
  };
  losses?: { lossCents: number; useCents: number; reasons: { label: string; cents: number }[] };
  customers?: { total: number; buyers: number; fresh: number; returning: number; lapsed: number; lapsedDays: number; top: { name: string; orders: number; cents: number }[] };
  deliveries?: {
    count: number;
    avgMinutes: number | null;
    feeCents: number;
    issues: number;
    couriers: { name: string; deliveries: number; avgMinutes: number | null }[];
    zones: { name: string; deliveries: number }[];
  };
  bills?: {
    payable: ProfitBill;
    receivable: ProfitBill;
    /** Próximas contas a pagar em aberto (vencidas primeiro). */
    next: { description: string; due: string; cents: number }[];
    cashInCents: number;
    cashOutCents: number;
    fiadoCents: number;
    fiadoOverdueCents: number;
  };
  /** DRE do período (competência): valores com sinal, como na tela. */
  dre?: { grossCents: number; netProfitCents: number; netProfitPct: number | null; groups: { label: string; cents: number }[]; expensesCents: number; topExpenses: { name: string; cents: number }[] };
  cancelled?: { count: number; cents: number; causes: { label: string; count: number }[] };
  discounts?: { cents: number; orders: number };
  ratings?: { count: number; store: number | null; delivery: number | null };
  /** Produtos vendidos com custo zero: os que ainda não têm ficha e os que ganharam a ficha depois da venda. */
  costGaps?: { noSheet: string[]; oldSales: string[] };
}

export interface ProfitBill {
  overdue: { count: number; cents: number };
  today: { count: number; cents: number };
  next7: { count: number; cents: number };
  total: { count: number; cents: number };
}

export type ProfitSection = keyof ProfitSections;

const brl = formatBRL;
const pct1 = (v: number) => `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
const dm = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;
const WEEK = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const weekdayOf = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();
const names = (list: string[], max = 5) => (list.length > max ? `${list.slice(0, max).join(', ')} e mais ${list.length - max}` : list.join(', '));

type DayRow = { day: string; orders: number; revenueCents: number };

/** Dias que servem para comparar: hoje ainda não acabou e fica de fora (se houver outro dia). */
function fullDays(days: NonNullable<ProfitSections['days']>): DayRow[] {
  const done = days.rows.filter((d) => d.day < days.today);
  return done.length ? done : days.rows;
}

/** Média de venda por dia da semana, do mais forte ao mais fraco, e os dias da semana sem nenhuma venda. */
export function weekdayMovement(days: NonNullable<ProfitSections['days']>) {
  const rows = WEEK.map((label, weekday) => {
    const l = fullDays(days).filter((d) => weekdayOf(d.day) === weekday);
    const cents = l.reduce((s, d) => s + d.revenueCents, 0);
    return { label, days: l.length, orders: l.reduce((s, d) => s + d.orders, 0), avgCents: l.length ? Math.round(cents / l.length) : 0 };
  }).filter((w) => w.days > 0);
  return {
    ranked: rows.filter((w) => w.orders > 0).sort((a, b) => b.avgCents - a.avgCents),
    idle: rows.filter((w) => w.orders === 0).map((w) => w.label),
  };
}

/** Melhor e pior dia do período entre os que tiveram venda. */
export function bestAndWorstDay(days: NonNullable<ProfitSections['days']>): { best: DayRow; worst: DayRow } | null {
  const sold = fullDays(days).filter((d) => d.orders > 0).sort((a, b) => b.revenueCents - a.revenueCents);
  return sold.length ? { best: sold[0], worst: sold[sold.length - 1] } : null;
}

export const dayText = (d: DayRow) => `${WEEK[weekdayOf(d.day)]} ${dm(d.day)}`;
/** Variação em %, ou null sem base para comparar. */
const change = (now: number, before: number) => (before > 0 ? ((now - before) / before) * 100 : null);
export const changeText = (now: number, before: number) => {
  const c = change(now, before);
  if (c === null) return 'sem base para comparar';
  return Math.abs(c) < 0.05 ? 'igual' : `${c > 0 ? 'subiu' : 'caiu'} ${pct1(Math.abs(c))}`;
};

type Answer = (f: ProfitFacts) => string[];
const title = (name: string, f: ProfitFacts) => `*${name} ${f.period.label}* · ${f.store}`;
const none = (f: ProfitFacts, text: string) => [`*${f.store}* · ${f.period.label}: ${text}`];
const now = (name: string, f: ProfitFacts) => `*${name} agora* · ${f.store}`;

const NO_COST = '_Sem ficha, o custo da venda fica zero e o lucro parece maior._';

/** Respostas prontas de cada assunto (formato do WhatsApp). */
export const SECTION_ANSWERS = {
  porDia: (f) => {
    const rows = f.days?.rows.filter((d) => d.orders > 0) ?? [];
    if (!f.days || !rows.length) return none(f, 'nenhuma venda registrada ainda.');
    const bw = bestAndWorstDay(f.days);
    return [
      title('Vendas por dia', f),
      ...rows.map((d) => `• ${dayText(d)}: *${brl(d.revenueCents)}* em ${d.orders} pedido(s)${d.day === f.days!.today ? ' (até agora)' : ''}`),
      `Média: ${brl(Math.round(rows.reduce((s, d) => s + d.revenueCents, 0) / rows.length))} por dia com venda`,
      ...(bw && rows.length > 1 ? [`Melhor: *${dayText(bw.best)}*. Mais fraco: *${dayText(bw.worst)}*.`] : []),
    ];
  },
  movimento: (f) => {
    const bw = f.days && bestAndWorstDay(f.days);
    if (!f.days || !bw) return none(f, 'nenhuma venda registrada ainda.');
    const w = weekdayMovement(f.days);
    const last = w.ranked[w.ranked.length - 1];
    return [
      title('Movimento por dia da semana', f),
      ...(w.ranked.length > 1 ? [`Menos movimento: *${last.label}* (média ${brl(last.avgCents)})`, `Mais movimento: *${w.ranked[0].label}* (média ${brl(w.ranked[0].avgCents)})`] : []),
      ...w.ranked.map((d) => `• ${d.label}: ${brl(d.avgCents)} por dia, ${d.orders} pedido(s) em ${d.days} dia(s)`),
      ...(w.idle.length ? [`Sem nenhuma venda: ${w.idle.join(', ')}`] : []),
      `Dia mais fraco: ${dayText(bw.worst)} (${brl(bw.worst.revenueCents)}). Mais forte: ${dayText(bw.best)} (${brl(bw.best.revenueCents)}).`,
    ];
  },
  horarios: (f) => {
    const h = f.hours ?? [];
    const peak = peakHour(h);
    if (peak === null) return none(f, 'nenhuma venda registrada ainda.');
    const total = h.reduce((s, n) => s + n, 0);
    return [
      title('Horários', f),
      `Pico: *${hourLabel(peak)}*, com ${h[peak]} pedido(s)`,
      ...h.flatMap((n, hour) => (n ? [`• ${hourLabel(hour)}: ${n} pedido(s) (${pct1((n / total) * 100)})`] : [])),
    ];
  },
  origens: (f) => {
    const rows = f.origins ?? [];
    if (!rows.length) return none(f, 'nenhuma venda registrada ainda.');
    return [title('De onde vêm os pedidos', f), ...rows.map((o) => `• ${o.label}: *${brl(o.revenueCents)}* em ${o.orders} pedido(s)`)];
  },
  pagamentos: (f) => {
    const rows = f.payments ?? [];
    if (!rows.length) return none(f, 'nenhum pagamento registrado ainda.');
    const total = rows.reduce((s, p) => s + p.cents, 0);
    return [
      title('Formas de pagamento', f),
      ...rows.map((p) => `• ${p.label}: *${brl(p.cents)}* (${pct1(total ? (p.cents / total) * 100 : 0)}), ${p.count} pagamento(s)`),
      '_Valor pago pelo cliente, com taxa de entrega e serviço._',
    ];
  },
  comparacao: (f) => {
    const p = f.previous;
    if (!p) return none(f, 'sem período anterior para comparar.');
    const ticket = (cents: number, n: number) => (n ? Math.round(cents / n) : 0);
    const row = (label: string, a: number, b: number, fmt: (n: number) => string) => `• ${label}: *${fmt(a)}* contra ${fmt(b)} (${changeText(a, b)})`;
    return [
      `*Comparação* · ${f.store}`,
      `${f.period.label} (${dm(f.period.from)} a ${dm(f.period.to)}) contra ${p.label}`,
      row('Vendas', f.revenueCents, p.revenueCents, brl),
      row('Pedidos', f.orders, p.orders, String),
      row('Ticket médio', ticket(f.revenueCents, f.orders), ticket(p.revenueCents, p.orders), brl),
      row('Lucro dos pratos', f.profitCents, p.profitCents, brl),
    ];
  },
  estoque: (f) => {
    const s = f.stock;
    if (!s || !s.items) return [now('Estoque', f), 'Nenhum item cadastrado ainda. Cadastre os insumos em *Estoque* e lance as compras para eu acompanhar.'];
    return [
      now('Estoque', f),
      `• Valor parado: *${brl(s.inventoryCents)}* em ${s.items} item(ns)`,
      ...(s.out.length ? [`• Sem estoque (${s.out.length}): *${names(s.out.map((i) => i.name), 8)}*`] : []),
      ...(s.low.length ? [`• Acabando (${s.low.length}): ${names(s.low.map((i) => `${i.name} (${i.balance})`), 8)}`] : []),
      ...(!s.out.length && !s.low.length ? ['• Nenhum item em falta ou abaixo do mínimo'] : []),
      ...(s.blocked.length ? [`• Não dá para montar: ${names(s.blocked.map((b) => `${b.name} (falta ${b.limitedBy})`), 5)}`] : []),
      `• Compras ${f.period.label}: ${brl(s.purchasesCents)} em ${s.purchases} compra(s)`,
      ...(s.unpriced ? [`_${s.unpriced} item(ns) com saldo e sem custo: o valor real é maior._`] : []),
      ...(s.withoutMin ? [`_${s.withoutMin} item(ns) sem estoque mínimo: não consigo avisar antes de acabar._`] : []),
    ];
  },
  perdas: (f) => {
    const l = f.losses;
    if (!l || (!l.lossCents && !l.useCents)) return none(f, 'nenhuma perda registrada. Quando algo estragar ou vencer, lance em *Estoque > Perdas*.');
    return [title('Perdas do estoque', f), `• Perdas: *${brl(l.lossCents)}*`, `• Uso e consumo: ${brl(l.useCents)}`, ...l.reasons.slice(0, 5).map((r) => `• ${r.label}: ${brl(r.cents)}`)];
  },
  clientes: (f) => {
    const c = f.customers;
    if (!c || !c.total) return none(f, 'nenhum cliente com pedido concluído ainda.');
    return [
      title('Clientes', f),
      `• Compraram: *${c.buyers}* (${c.fresh} novo(s), ${c.returning} que voltaram)`,
      `• Já compraram alguma vez: ${c.total}`,
      `• Sem pedir há mais de ${c.lapsedDays} dias: *${c.lapsed}*`,
      ...(c.top.length ? ['Quem mais comprou:', ...c.top.map((t, i) => `${i + 1}. ${t.name}: ${brl(t.cents)} em ${t.orders} pedido(s)`)] : []),
      ...(c.lapsed ? ['Dica: em *Clientes* dá para chamar os sumidos com uma oferta.'] : []),
    ];
  },
  entregas: (f) => {
    const d = f.deliveries;
    if (!d || !d.count) return none(f, 'nenhuma entrega concluída.');
    const time = (m: number | null) => (m === null ? 'sem tempo' : `${m} min`);
    return [
      title('Entregas', f),
      `• Concluídas: *${d.count}*, tempo médio *${time(d.avgMinutes)}* (do pedido até entregar)`,
      `• Taxas cobradas dos clientes: ${brl(d.feeCents)}`,
      `• Ocorrências: ${d.issues}`,
      ...d.couriers.slice(0, 5).map((c) => `• ${c.name}: ${c.deliveries} entrega(s), ${time(c.avgMinutes)}`),
      ...(d.zones.length ? [`Bairros: ${d.zones.slice(0, 5).map((z) => `${z.name} (${z.deliveries})`).join(', ')}`] : []),
    ];
  },
  contas: (f) => {
    const b = f.bills;
    if (!b) return none(f, 'sem contas lançadas.');
    const line = (label: string, x: ProfitBill) =>
      `• ${label}: *${brl(x.total.cents)}* em aberto (vencidas ${brl(x.overdue.cents)}, hoje ${brl(x.today.cents)}, próximos 7 dias ${brl(x.next7.cents)})`;
    return [
      now('Contas', f),
      line('A pagar', b.payable),
      line('A receber', b.receivable),
      ...(b.fiadoCents ? [`• Fiado em aberto: ${brl(b.fiadoCents)}${b.fiadoOverdueCents ? `, ${brl(b.fiadoOverdueCents)} vencido` : ''}`] : []),
      `• Este mês entrou ${brl(b.cashInCents)} e saiu ${brl(b.cashOutCents)}`,
      ...(b.next.length ? ['Próximas a pagar:', ...b.next.map((n) => `• ${dm(n.due)} ${n.description}: ${brl(n.cents)}`)] : []),
    ];
  },
  dre: (f) => {
    const d = f.dre;
    if (!d || (!d.grossCents && !d.expensesCents && !d.netProfitCents)) return none(f, 'nenhuma receita ou despesa lançada.');
    return [
      title('Resultado (DRE)', f),
      `• Receita bruta: *${brl(d.grossCents)}*`,
      ...d.groups.filter((g) => g.cents !== 0).map((g) => `• ${g.label}: ${brl(g.cents)}`),
      `• ${d.netProfitCents < 0 ? 'Prejuízo' : 'Lucro líquido'}: *${brl(d.netProfitCents)}*${d.netProfitPct === null ? '' : ` (${pct1(d.netProfitPct)})`}`,
      ...(d.topExpenses.length ? [`Maiores despesas: ${d.topExpenses.slice(0, 4).map((e) => `${e.name} ${brl(e.cents)}`).join(', ')}`] : []),
      ...(d.expensesCents === 0 ? ['_Nenhuma despesa fixa lançada (aluguel, salário, luz): o lucro real é menor. Lance em Contas a pagar._'] : []),
    ];
  },
  cancelados: (f) => {
    const c = f.cancelled;
    if (!c || !c.count) return none(f, 'nenhum pedido cancelado.');
    const all = c.count + f.orders;
    return [title('Pedidos cancelados', f), `• *${c.count}* pedido(s), ${brl(c.cents)} que deixou de entrar (${pct1((c.count / all) * 100)} dos pedidos finalizados)`, ...c.causes.map((x) => `• ${x.label}: ${x.count}`)];
  },
  descontos: (f) => {
    const d = f.discounts;
    if (!d || !d.cents) return none(f, 'nenhum desconto dado nos pedidos concluídos.');
    const full = f.revenueCents + d.cents;
    return [title('Descontos', f), `• *${brl(d.cents)}* em ${d.orders} pedido(s) (promoção, cupom e fidelidade)`, `• Isso é ${pct1((d.cents / full) * 100)} do preço cheio dos produtos`, 'Para ver promoção que dá prejuízo: *Gestão > Promoções e prejuízo*.'];
  },
  avaliacoes: (f) => {
    const r = f.ratings;
    if (!r || !r.count) return none(f, 'nenhuma avaliação de cliente.');
    const n = (v: number | null) => (v === null ? 'sem nota' : `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} de 5`);
    return [title('Avaliações', f), `• Loja: *${n(r.store)}*`, `• Entrega: *${n(r.delivery)}*`, `• ${r.count} avaliação(ões)`];
  },
  semFicha: (f) => {
    const g = f.costGaps;
    if (!g || (!g.noSheet.length && !g.oldSales.length)) return none(f, 'todos os produtos vendidos têm custo na ficha técnica.');
    return [
      title('Ficha técnica', f),
      ...(g.noSheet.length ? [`Vendidos e *sem ficha* (${g.noSheet.length}):`, ...g.noSheet.slice(0, 15).map((n) => `• ${n}`), ...(g.noSheet.length > 15 ? [`e mais ${g.noSheet.length - 15}`] : [])] : []),
      ...(g.oldSales.length ? [`Já têm ficha, mas parte das vendas saiu *antes* dela (${g.oldSales.length}): ${names(g.oldSales, 8)}. As próximas já entram com custo.`] : []),
      NO_COST,
      ...(g.noSheet.length ? ['Preencha em *Cardápio > produto > Ficha técnica*.'] : []),
    ];
  },
  analise: (f) => {
    const out = [`*Análise geral ${f.period.label}* · ${f.store}`];
    if (f.orders) {
      const vs = f.previous?.revenueCents ? ` (${changeText(f.revenueCents, f.previous.revenueCents)} contra ${f.previous.label})` : '';
      out.push(`• Vendas: *${brl(f.revenueCents)}* em ${f.orders} pedido(s)${vs}`, `• Lucro dos pratos: *${brl(f.profitCents)}*${f.marginPct === null ? '' : ` (${pct1(f.marginPct)})`}`);
    } else out.push('• Nenhuma venda concluída no período');
    if (f.dre?.grossCents) out.push(`• Resultado depois das despesas lançadas: *${brl(f.dre.netProfitCents)}*`);
    const w = f.days && weekdayMovement(f.days).ranked;
    if (w && w.length > 1) out.push(`• Dia mais forte: ${w[0].label}. Mais fraco: *${w[w.length - 1].label}*`);
    const peak = f.hours ? peakHour(f.hours) : null;
    if (peak !== null) out.push(`• Horário de pico: ${hourLabel(peak)}`);
    if (f.deliveries?.count) out.push(`• Entregas: ${f.deliveries.count}${f.deliveries.avgMinutes === null ? '' : `, média de ${f.deliveries.avgMinutes} min`}`);
    if (f.customers?.total) out.push(`• Clientes: ${f.customers.buyers} compraram, ${f.customers.lapsed} sumido(s) há mais de ${f.customers.lapsedDays} dias`);
    const care: string[] = [];
    if (f.bills?.payable.overdue.cents) care.push(`${brl(f.bills.payable.overdue.cents)} em contas vencidas`);
    if (f.stock?.out.length) care.push(`${f.stock.out.length} item(ns) sem estoque: ${names(f.stock.out.map((i) => i.name), 3)}`);
    const losing = losingProducts(f);
    if (losing.length) care.push(`vendendo com prejuízo: ${names(losing.map((p) => p.name), 3)}`);
    if (f.cancelled?.count) care.push(`${f.cancelled.count} pedido(s) cancelado(s), ${brl(f.cancelled.cents)}`);
    if (care.length) out.push('*Atenção*', ...care.map((c) => `• ${c}`));
    const gaps = dataGaps(f);
    out.push(...(gaps.length ? ['*Falta cadastrar* (para a conta ficar certa)', ...gaps.map((g) => `• ${g}`)] : ['Cadastros em dia: ficha técnica, estoque e despesas lançadas.']));
    return out;
  },
} satisfies Record<string, Answer>;

export type SectionIntent = keyof typeof SECTION_ANSWERS;

/** Produtos com ficha que deram prejuízo no período, do pior para o melhor. */
export function losingProducts(f: ProfitFacts) {
  return f.products.filter((p) => p.resultPct !== null && p.profitCents < 0).sort((a, b) => a.resultPct! - b.resultPct!);
}

/** Custo da ficha maior que o preço vendido: quase sempre é medida ou quantidade errada na ficha. */
export function suspectSheet(p: ProfitFacts['products'][number]) {
  return p.resultPct !== null && p.revenueCents > 0 && p.costCents > p.revenueCents;
}

/** Cadastros que faltam e deixam os números do gerente incompletos. */
export function dataGaps(f: ProfitFacts): string[] {
  const out: string[] = [];
  if (f.costGaps?.noSheet.length) out.push(`Ficha técnica de ${f.costGaps.noSheet.length} produto(s) vendido(s): ${names(f.costGaps.noSheet, 4)}`);
  const wrong = f.products.filter(suspectSheet);
  if (wrong.length) out.push(`Conferir a ficha técnica (custo maior que o preço): ${names(wrong.map((p) => p.name), 4)}`);
  if (f.dre && f.dre.expensesCents === 0) out.push('Despesas fixas (aluguel, salário, luz) em Contas a pagar');
  if (f.stock) {
    if (!f.stock.items) out.push('Insumos e compras no Estoque');
    if (f.stock.unpriced) out.push(`Custo de ${f.stock.unpriced} item(ns) do estoque`);
    if (f.stock.withoutMin) out.push(`Estoque mínimo de ${f.stock.withoutMin} item(ns)`);
  }
  return out;
}

/** O que buscar no banco para cada resposta pronta. A pergunta livre (IA) usa todos. */
export const INTENT_SECTIONS: Record<SectionIntent, ProfitSection[]> = {
  porDia: ['days'],
  movimento: ['days'],
  horarios: ['hours'],
  origens: ['origins'],
  pagamentos: ['payments'],
  comparacao: ['previous'],
  estoque: ['stock'],
  perdas: ['losses'],
  clientes: ['customers'],
  entregas: ['deliveries'],
  contas: ['bills'],
  dre: ['dre'],
  cancelados: ['cancelled'],
  descontos: ['discounts'],
  avaliacoes: ['ratings'],
  semFicha: ['costGaps'],
  analise: ['days', 'hours', 'previous', 'stock', 'customers', 'deliveries', 'bills', 'dre', 'cancelled', 'costGaps'],
};

export const ALL_SECTIONS: ProfitSection[] = ['days', 'hours', 'origins', 'payments', 'previous', 'stock', 'losses', 'customers', 'deliveries', 'bills', 'dre', 'cancelled', 'discounts', 'ratings', 'costGaps'];

/** Versão curta de cada assunto para a IA: só números prontos, sem nome de cliente, de motoboy nem descrição de conta. */
export function sectionFactsLines(f: ProfitFacts): string[] {
  const out: string[] = [];
  if (f.days) {
    const w = weekdayMovement(f.days);
    const sold = f.days.rows.filter((d) => d.orders > 0);
    // Período longo: a lista dia a dia não cabe; ficam o melhor e o pior dia.
    if (sold.length && sold.length <= 31) out.push(`Vendas por dia: ${sold.map((d) => `${dm(d.day)} ${brl(d.revenueCents)} (${d.orders} ped.)`).join('; ')}.`);
    const bw = bestAndWorstDay(f.days);
    if (bw) out.push(`Melhor dia ${dayText(bw.best)} ${brl(bw.best.revenueCents)}; dia mais fraco ${dayText(bw.worst)} ${brl(bw.worst.revenueCents)}.`);
    if (w.ranked.length) out.push(`Média por dia da semana: ${w.ranked.map((d) => `${d.label} ${brl(d.avgCents)}`).join(', ')}.${w.idle.length ? ` Sem venda: ${w.idle.join(', ')}.` : ''}`);
  }
  if (f.hours?.some((n) => n > 0)) out.push(`Pedidos por hora: ${f.hours.flatMap((n, h) => (n ? [`${h}h ${n}`] : [])).join(', ')}.`);
  if (f.origins?.length) out.push(`Origem: ${f.origins.map((o) => `${o.label} ${brl(o.revenueCents)} (${o.orders} ped.)`).join('; ')}.`);
  if (f.payments?.length) out.push(`Pagamentos: ${f.payments.map((p) => `${p.label} ${brl(p.cents)}`).join('; ')}.`);
  if (f.previous) out.push(`Período anterior (${f.previous.label}): vendas ${brl(f.previous.revenueCents)} (${changeText(f.revenueCents, f.previous.revenueCents)}), ${f.previous.orders} pedidos, lucro dos pratos ${brl(f.previous.profitCents)}.`);
  if (f.stock) {
    const s = f.stock;
    out.push(
      s.items
        ? `Estoque agora: ${s.items} itens, valor ${brl(s.inventoryCents)}. Sem estoque: ${names(s.out.map((i) => i.name), 8) || 'nenhum'}. Acabando: ${names(s.low.map((i) => `${i.name} ${i.balance}`), 8) || 'nenhum'}. Produtos que não dá para montar: ${names(s.blocked.map((b) => b.name), 5) || 'nenhum'}. Compras no período ${brl(s.purchasesCents)}.`
        : 'Estoque: nenhum item cadastrado.',
    );
  }
  if (f.losses) out.push(`Perdas do estoque ${brl(f.losses.lossCents)}; uso e consumo ${brl(f.losses.useCents)}.`);
  if (f.customers) out.push(`Clientes: ${f.customers.buyers} compraram (${f.customers.fresh} novos, ${f.customers.returning} voltaram); ${f.customers.lapsed} de ${f.customers.total} sem pedir há mais de ${f.customers.lapsedDays} dias.`);
  if (f.deliveries) out.push(`Entregas: ${f.deliveries.count}, tempo médio ${f.deliveries.avgMinutes ?? '-'} min, ocorrências ${f.deliveries.issues}, taxas ${brl(f.deliveries.feeCents)}.${f.deliveries.zones.length ? ` Bairros: ${f.deliveries.zones.slice(0, 5).map((z) => `${z.name} ${z.deliveries}`).join(', ')}.` : ''}`);
  if (f.bills) {
    const b = f.bills;
    out.push(`Contas em aberto agora: a pagar ${brl(b.payable.total.cents)} (vencidas ${brl(b.payable.overdue.cents)}, próximos 7 dias ${brl(b.payable.next7.cents)}); a receber ${brl(b.receivable.total.cents)} (vencidas ${brl(b.receivable.overdue.cents)}); fiado ${brl(b.fiadoCents)}. Caixa deste mês: entrou ${brl(b.cashInCents)}, saiu ${brl(b.cashOutCents)}.`);
  }
  if (f.dre) out.push(`DRE do período: receita bruta ${brl(f.dre.grossCents)}; ${f.dre.groups.filter((g) => g.cents !== 0).map((g) => `${g.label} ${brl(g.cents)}`).join('; ')}; lucro líquido ${brl(f.dre.netProfitCents)}.${f.dre.expensesCents === 0 ? ' Nenhuma despesa fixa lançada.' : ''}`);
  if (f.cancelled) out.push(`Cancelados: ${f.cancelled.count} (${brl(f.cancelled.cents)})${f.cancelled.causes.length ? `: ${f.cancelled.causes.map((c) => `${c.label} ${c.count}`).join(', ')}` : ''}.`);
  if (f.discounts) out.push(`Descontos dados: ${brl(f.discounts.cents)} em ${f.discounts.orders} pedidos.`);
  if (f.ratings) out.push(f.ratings.count ? `Avaliações: ${f.ratings.count}, nota da loja ${f.ratings.store ?? '-'}, entrega ${f.ratings.delivery ?? '-'}.` : 'Avaliações: nenhuma.');
  const gaps = dataGaps(f);
  if (gaps.length) out.push(`Falta cadastrar: ${gaps.join('; ')}.`);
  return out;
}
