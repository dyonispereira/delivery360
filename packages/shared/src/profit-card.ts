import { formatBRL } from './orders';
import type { ProfitFacts, ProfitIntent } from './profit-assistant';
import { bestAndWorstDay, changeText, dataGaps, dayText, losingProducts, suspectSheet, weekdayMovement, type ProfitBill } from './profit-sections';
import { hourLabel, peakHour } from './customer-insights';

/**
 * Resposta do Gerente de lucro em forma de cartão: o que vai na imagem que o dono recebe no WhatsApp.
 * Mesmos números da resposta em texto (`profitAnswer`); aqui só muda a arrumação. O desenho fica na API.
 */
export type CardTone = 'good' | 'bad' | 'warn';

export interface CardRow {
  label: string;
  value: string;
  detail?: string;
  /** Tamanho da barra, de 0 a 1 (comparação dentro da mesma lista). */
  share?: number;
  tone?: CardTone;
}

export interface ProfitCard {
  title: string;
  store: string;
  /** Período já com as datas, ou "agora". */
  period: string;
  hero: { label: string; value: string; detail?: string; tone?: CardTone };
  tiles: { label: string; value: string; tone?: CardTone }[];
  sections: { title: string; rows: CardRow[] }[];
  notes: string[];
}

const brl = formatBRL;
const pct = (v: number | null) => (v === null ? 'sem ficha' : `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`);
const dm = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;
const count = (n: number, one: string, many: string) => `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`;
const orders = (n: number) => count(n, 'pedido', 'pedidos');
const sign = (c: number): CardTone => (c < 0 ? 'bad' : 'good');
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const minutes = (m: number | null) => (m === null ? 'sem tempo' : `${m} min`);

/** Preenche a barra de cada linha pelo maior valor da lista. */
function bars<T>(list: T[], size: (x: T) => number, row: (x: T) => CardRow): CardRow[] {
  const max = Math.max(0, ...list.map(size));
  return list.map((x) => ({ ...row(x), share: max > 0 ? Math.max(0, size(x)) / max : 0 }));
}

function periodText(f: ProfitFacts) {
  const { from, to, label } = f.period;
  const name = cap(label.replace(/^(em|nas) /, ''));
  if (/\d{2}\/\d{2}/.test(name)) return name;
  return from === to ? `${name} · ${dm(from)}` : `${name} · ${dm(from)} a ${dm(to)}`;
}

type Body = Pick<ProfitCard, 'title' | 'hero'> & Partial<Pick<ProfitCard, 'tiles' | 'sections' | 'notes'>> & { now?: boolean };

const NO_SALES = { label: 'Vendas no período', value: 'Nenhuma venda', detail: 'Ainda não há pedido concluído neste período.' };
const costNotes = (f: ProfitFacts) => (f.missingCost ? [`${count(f.missingCost, 'produto', 'produtos')} sem ficha técnica: o lucro real é menor. Responda 15 para ver quais.`] : []);
const productRow = (p: ProfitFacts['products'][number]): CardRow => ({ label: p.name, value: brl(p.profitCents), detail: `${count(p.quantity, 'vendido', 'vendidos')} · ${p.resultPct === null ? 'sem ficha' : `${pct(p.resultPct)} de lucro`}`, tone: p.profitCents < 0 ? 'bad' : undefined });
const billRows = (b: ProfitBill): CardRow[] => [
  { label: 'Vencidas', value: brl(b.overdue.cents), detail: count(b.overdue.count, 'conta', 'contas'), tone: b.overdue.cents ? 'bad' : undefined },
  { label: 'Vencem hoje', value: brl(b.today.cents), detail: count(b.today.count, 'conta', 'contas') },
  { label: 'Próximos 7 dias', value: brl(b.next7.cents), detail: count(b.next7.count, 'conta', 'contas') },
];

const BODIES: Record<Exclude<ProfitIntent, 'ajuda'>, (f: ProfitFacts) => Body> = {
  resumo: (f) => {
    const title = f.period.label === 'ontem' ? 'Lucro de ontem' : f.period.label === 'últimos 7 dias' ? 'Resumo da semana' : 'Resumo do lucro';
    if (!f.orders) return { title, hero: NO_SALES };
    const ch = f.channels.filter((c) => c.orders > 0);
    return {
      title,
      hero: { label: 'Lucro dos pratos', value: brl(f.profitCents), detail: f.marginPct === null ? undefined : `${pct(f.marginPct)} do que foi vendido`, tone: sign(f.profitCents) },
      tiles: [
        { label: 'Vendas', value: brl(f.revenueCents) },
        { label: 'Pedidos', value: f.orders.toLocaleString('pt-BR') },
        { label: 'Ticket médio', value: brl(Math.round(f.revenueCents / f.orders)) },
      ],
      sections: [
        { title: 'Campeões de lucro', rows: bars(f.products.filter((p) => p.resultPct !== null && p.profitCents > 0).slice(0, 5), (p) => p.profitCents, productRow) },
        { title: 'Vendas por canal', rows: bars(ch, (c) => c.revenueCents, (c) => ({ label: c.label, value: brl(c.revenueCents), detail: orders(c.orders) })) },
      ],
      notes: [...costNotes(f), 'Lucro dos pratos = venda − custo da ficha técnica − taxas. Não desconta aluguel e salários.'],
    };
  },
  canais: (f) => {
    const ch = f.channels.filter((c) => c.orders > 0);
    if (!ch.length) return { title: 'Canais de venda', hero: NO_SALES };
    const best = [...ch].sort((a, b) => b.resultCents - a.resultCents)[0];
    return {
      title: 'Canais de venda',
      hero: { label: 'Canal que mais sobra', value: best.label, detail: `Sobra ${brl(best.resultCents)} em ${orders(best.orders)}` },
      tiles: [{ label: 'Vendas', value: brl(f.revenueCents) }, { label: 'Pedidos', value: f.orders.toLocaleString('pt-BR') }, { label: 'Sobra total', value: brl(f.profitCents), tone: sign(f.profitCents) }],
      sections: [
        { title: 'Quanto cada canal vendeu', rows: bars(ch, (c) => c.revenueCents, (c) => ({ label: c.label, value: brl(c.revenueCents), detail: orders(c.orders) })) },
        { title: 'Quanto sobra em cada canal', rows: bars(ch, (c) => c.resultCents, (c) => ({ label: c.label, value: brl(c.resultCents), detail: c.revenueCents ? `${pct((c.resultCents / c.revenueCents) * 100)} da venda` : undefined, tone: c.resultCents < 0 ? 'bad' : undefined })) },
      ],
      notes: [...costNotes(f), 'Sobra = venda − custo da ficha técnica − comissão, taxas e imposto.'],
    };
  },
  produtos: (f) => {
    if (!f.products.length) return { title: 'Produtos que mais dão lucro', hero: NO_SALES };
    const top = f.products.slice(0, 10);
    return {
      title: 'Produtos que mais dão lucro',
      hero: { label: 'Campeão de lucro', value: top[0].name, detail: `${brl(top[0].profitCents)} em ${count(top[0].quantity, 'vendido', 'vendidos')}` },
      tiles: [{ label: 'Vendas', value: brl(f.revenueCents) }, { label: 'Lucro dos pratos', value: brl(f.profitCents), tone: sign(f.profitCents) }, { label: 'Margem', value: f.marginPct === null ? '-' : pct(f.marginPct) }],
      sections: [{ title: `Os ${top.length} primeiros por lucro`, rows: bars(top, (p) => p.profitCents, productRow) }],
      notes: costNotes(f),
    };
  },
  piores: (f) => {
    const worst = f.products.filter((p) => p.resultPct !== null).sort((a, b) => a.resultPct! - b.resultPct!).slice(0, 8);
    const title = 'Pratos com menos lucro';
    if (!f.orders) return { title, hero: NO_SALES };
    if (!worst.length) return { title, hero: { label: 'Ainda não dá para saber', value: 'Falta a ficha técnica', detail: 'Cadastre a ficha dos pratos para ver o lucro de cada um.' }, notes: costNotes(f) };
    const losing = losingProducts(f);
    return {
      title,
      hero: losing.length
        ? { label: 'Vendendo com prejuízo', value: count(losing.length, 'produto', 'produtos'), detail: `Perda de ${brl(-losing.reduce((s, p) => s + p.profitCents, 0))} no período`, tone: 'bad' }
        : { label: 'Vendendo com prejuízo', value: 'Nenhum produto', detail: 'Abaixo, os que têm a menor margem.', tone: 'good' },
      sections: [{
        title: 'Da menor para a maior margem',
        rows: worst.map((p) => ({
          label: p.name,
          value: pct(p.resultPct),
          detail: suspectSheet(p) ? `Vendido a ${brl(Math.round(p.revenueCents / p.quantity))}, custo da ficha ${brl(Math.round(p.costCents / p.quantity))}: confira a ficha` : `${brl(p.profitCents)} em ${count(p.quantity, 'vendido', 'vendidos')}`,
          tone: p.profitCents < 0 ? 'bad' : undefined,
        })),
      }],
      notes: ['Revise o preço ou a ficha técnica desses pratos.', ...costNotes(f)],
    };
  },
  porDia: (f) => {
    const rows = f.days?.rows.filter((d) => d.orders > 0) ?? [];
    const bw = f.days && bestAndWorstDay(f.days);
    if (!f.days || !bw) return { title: 'Vendas por dia', hero: NO_SALES };
    const shown = rows.slice(-31);
    return {
      title: 'Vendas por dia',
      hero: { label: 'Média por dia com venda', value: brl(Math.round(rows.reduce((s, d) => s + d.revenueCents, 0) / rows.length)), detail: `${orders(rows.reduce((s, d) => s + d.orders, 0))} em ${count(rows.length, 'dia', 'dias')}` },
      tiles: rows.length > 1 ? [{ label: `Melhor: ${dayText(bw.best)}`, value: brl(bw.best.revenueCents), tone: 'good' }, { label: `Mais fraco: ${dayText(bw.worst)}`, value: brl(bw.worst.revenueCents), tone: 'warn' }] : [],
      sections: [{ title: 'Dia a dia', rows: bars(shown, (d) => d.revenueCents, (d) => ({ label: cap(dayText(d)), value: brl(d.revenueCents), detail: `${orders(d.orders)}${d.day === f.days!.today ? ' · até agora' : ''}` })) }],
      notes: rows.length > shown.length ? [`Mostrando os últimos ${shown.length} dias com venda.`] : [],
    };
  },
  movimento: (f) => {
    const bw = f.days && bestAndWorstDay(f.days);
    if (!f.days || !bw) return { title: 'Movimento da semana', hero: NO_SALES };
    const w = weekdayMovement(f.days);
    const last = w.ranked[w.ranked.length - 1];
    return {
      title: 'Movimento da semana',
      hero: { label: 'Dia com menos movimento', value: cap(last.label), detail: `Média de ${brl(last.avgCents)} por dia` },
      tiles: [{ label: `Mais forte: ${w.ranked[0].label}`, value: brl(w.ranked[0].avgCents), tone: 'good' }, { label: `Pior dia: ${dayText(bw.worst)}`, value: brl(bw.worst.revenueCents), tone: 'warn' }],
      sections: [{ title: 'Média de venda por dia da semana', rows: bars(w.ranked, (d) => d.avgCents, (d) => ({ label: cap(d.label), value: brl(d.avgCents), detail: `${orders(d.orders)} em ${count(d.days, 'dia', 'dias')}` })) }],
      notes: w.idle.length ? [`Sem nenhuma venda: ${w.idle.join(', ')}.`] : ['Uma promoção no dia mais fraco ajuda a encher a cozinha parada.'],
    };
  },
  horarios: (f) => {
    const h = f.hours ?? [];
    const peak = peakHour(h);
    if (peak === null) return { title: 'Horário de pico', hero: NO_SALES };
    const total = h.reduce((s, n) => s + n, 0);
    const list = h.map((n, hour) => ({ n, hour })).filter((x) => x.n > 0);
    return {
      title: 'Horário de pico',
      hero: { label: 'Hora mais cheia', value: hourLabel(peak), detail: `${orders(h[peak])}, ${pct((h[peak] / total) * 100)} do total` },
      sections: [{ title: 'Pedidos por hora', rows: bars(list, (x) => x.n, (x) => ({ label: hourLabel(x.hour), value: String(x.n), detail: pct((x.n / total) * 100) })) }],
    };
  },
  origens: (f) => {
    const rows = f.origins ?? [];
    if (!rows.length) return { title: 'De onde vêm os pedidos', hero: NO_SALES };
    const top = [...rows].sort((a, b) => b.revenueCents - a.revenueCents);
    return {
      title: 'De onde vêm os pedidos',
      hero: { label: 'Origem que mais vende', value: top[0].label, detail: `${brl(top[0].revenueCents)} em ${orders(top[0].orders)}` },
      sections: [{ title: 'Vendas por origem', rows: bars(top, (o) => o.revenueCents, (o) => ({ label: o.label, value: brl(o.revenueCents), detail: orders(o.orders) })) }],
    };
  },
  pagamentos: (f) => {
    const rows = [...(f.payments ?? [])].sort((a, b) => b.cents - a.cents);
    if (!rows.length) return { title: 'Formas de pagamento', hero: NO_SALES };
    const total = rows.reduce((s, p) => s + p.cents, 0);
    return {
      title: 'Formas de pagamento',
      hero: { label: 'Total pago pelos clientes', value: brl(total), detail: 'Com taxa de entrega e serviço' },
      sections: [{ title: 'Por forma', rows: bars(rows, (p) => p.cents, (p) => ({ label: p.label, value: brl(p.cents), detail: `${pct(total ? (p.cents / total) * 100 : 0)} · ${count(p.count, 'pagamento', 'pagamentos')}` })) }],
    };
  },
  comparacao: (f) => {
    const p = f.previous;
    if (!p) return { title: 'Comparação', hero: { label: 'Comparação', value: 'Sem base', detail: 'Não há período anterior para comparar.' } };
    const ticket = (c: number, n: number) => (n ? Math.round(c / n) : 0);
    const row = (label: string, a: number, b: number, fmt: (n: number) => string): CardRow => ({ label, value: fmt(a), detail: `antes ${fmt(b)} · ${changeText(a, b)}`, tone: b > 0 && a !== b ? (a > b ? 'good' : 'bad') : undefined });
    return {
      title: 'Comparação',
      hero: { label: 'Vendas', value: brl(f.revenueCents), detail: `${cap(changeText(f.revenueCents, p.revenueCents))} contra ${p.label}`, tone: p.revenueCents ? sign(f.revenueCents - p.revenueCents) : undefined },
      sections: [{ title: `Contra ${p.label}`, rows: [row('Vendas', f.revenueCents, p.revenueCents, brl), row('Pedidos', f.orders, p.orders, String), row('Ticket médio', ticket(f.revenueCents, f.orders), ticket(p.revenueCents, p.orders), brl), row('Lucro dos pratos', f.profitCents, p.profitCents, brl)] }],
    };
  },
  estoque: (f) => {
    const s = f.stock;
    if (!s || !s.items) return { title: 'Estoque', now: true, hero: { label: 'Estoque', value: 'Nada cadastrado', detail: 'Cadastre os insumos e lance as compras no painel.' } };
    const more = (n: number, max: number) => (n > max ? [`Mais ${n - max} no painel, em Estoque.`] : []);
    return {
      title: 'Estoque',
      now: true,
      hero: { label: 'Valor parado em estoque', value: brl(s.inventoryCents), detail: count(s.items, 'item cadastrado', 'itens cadastrados') },
      tiles: [
        { label: 'Sem estoque', value: String(s.out.length), tone: s.out.length ? 'bad' : 'good' },
        { label: 'Acabando', value: String(s.low.length), tone: s.low.length ? 'warn' : 'good' },
        { label: 'Compras no período', value: brl(s.purchasesCents) },
      ],
      sections: [
        { title: 'Sem estoque', rows: s.out.slice(0, 10).map((i) => ({ label: i.name, value: i.balance, tone: 'bad' as const })) },
        { title: 'Acabando', rows: s.low.slice(0, 10).map((i) => ({ label: i.name, value: i.balance, tone: 'warn' as const })) },
        { title: 'Não dá para montar agora', rows: s.blocked.slice(0, 8).map((b) => ({ label: b.name, value: `falta ${b.limitedBy}` })) },
      ],
      notes: [
        ...(!s.out.length && !s.low.length ? ['Nenhum item em falta ou abaixo do mínimo.'] : []),
        ...more(Math.max(s.out.length, s.low.length), 10),
        ...(s.unpriced ? [`${count(s.unpriced, 'item', 'itens')} com saldo e sem custo: o valor real é maior.`] : []),
        ...(s.withoutMin ? [`${count(s.withoutMin, 'item', 'itens')} sem estoque mínimo: não dá para avisar antes de acabar.`] : []),
      ],
    };
  },
  perdas: (f) => {
    const l = f.losses;
    if (!l || (!l.lossCents && !l.useCents)) return { title: 'Perdas do estoque', hero: { label: 'Perdas', value: 'Nenhuma', detail: 'Quando algo estragar ou vencer, lance em Estoque > Perdas.' } };
    return {
      title: 'Perdas do estoque',
      hero: { label: 'Perdas', value: brl(l.lossCents), tone: l.lossCents ? 'bad' : undefined },
      tiles: [{ label: 'Uso e consumo', value: brl(l.useCents) }],
      sections: [{ title: 'Motivos', rows: bars(l.reasons.slice(0, 8), (r) => r.cents, (r) => ({ label: r.label, value: brl(r.cents) })) }],
    };
  },
  clientes: (f) => {
    const c = f.customers;
    if (!c || !c.total) return { title: 'Clientes', hero: { label: 'Clientes', value: 'Nenhum ainda', detail: 'Nenhum cliente com pedido concluído.' } };
    return {
      title: 'Clientes',
      hero: { label: 'Compraram no período', value: count(c.buyers, 'cliente', 'clientes'), detail: `${c.total.toLocaleString('pt-BR')} já compraram alguma vez` },
      tiles: [{ label: 'Novos', value: String(c.fresh) }, { label: 'Voltaram', value: String(c.returning), tone: c.returning ? 'good' : undefined }, { label: `Sumidos há ${c.lapsedDays}+ dias`, value: String(c.lapsed), tone: c.lapsed ? 'warn' : 'good' }],
      sections: [{ title: 'Quem mais comprou', rows: bars(c.top, (t) => t.cents, (t) => ({ label: t.name, value: brl(t.cents), detail: orders(t.orders) })) }],
      notes: c.lapsed ? ['Em Clientes, no painel, dá para chamar os sumidos com uma oferta.'] : [],
    };
  },
  entregas: (f) => {
    const d = f.deliveries;
    if (!d || !d.count) return { title: 'Entregas', hero: { label: 'Entregas', value: 'Nenhuma', detail: 'Nenhuma entrega concluída no período.' } };
    return {
      title: 'Entregas',
      hero: { label: 'Tempo médio, do pedido até entregar', value: minutes(d.avgMinutes), detail: count(d.count, 'entrega concluída', 'entregas concluídas') },
      tiles: [{ label: 'Taxas cobradas', value: brl(d.feeCents) }, { label: 'Ocorrências', value: String(d.issues), tone: d.issues ? 'warn' : 'good' }],
      sections: [
        { title: 'Por motoboy', rows: bars(d.couriers.slice(0, 8), (c) => c.deliveries, (c) => ({ label: c.name, value: String(c.deliveries), detail: `média de ${minutes(c.avgMinutes)}` })) },
        { title: 'Por bairro', rows: bars(d.zones.slice(0, 8), (z) => z.deliveries, (z) => ({ label: z.name, value: String(z.deliveries) })) },
      ],
    };
  },
  contas: (f) => {
    const b = f.bills;
    if (!b) return { title: 'Contas a pagar', now: true, hero: { label: 'Contas', value: 'Nenhuma lançada' } };
    return {
      title: 'Contas a pagar',
      now: true,
      hero: { label: 'A pagar em aberto', value: brl(b.payable.total.cents), detail: b.payable.overdue.cents ? `${brl(b.payable.overdue.cents)} já venceu` : 'Nada vencido', tone: b.payable.overdue.cents ? 'bad' : undefined },
      tiles: [{ label: 'A receber', value: brl(b.receivable.total.cents) }, { label: 'Entrou no mês', value: brl(b.cashInCents), tone: b.cashInCents ? 'good' : undefined }, { label: 'Saiu no mês', value: brl(b.cashOutCents) }],
      sections: [
        { title: 'Quando vencem', rows: billRows(b.payable) },
        { title: 'Próximas contas', rows: b.next.map((n) => ({ label: n.description, value: brl(n.cents), detail: `vence ${dm(n.due)}` })) },
      ],
      notes: b.fiadoCents ? [`Fiado em aberto: ${brl(b.fiadoCents)}${b.fiadoOverdueCents ? `, ${brl(b.fiadoOverdueCents)} vencido` : ''}.`] : [],
    };
  },
  dre: (f) => {
    const d = f.dre;
    if (!d || (!d.grossCents && !d.expensesCents && !d.netProfitCents)) return { title: 'Lucro líquido', hero: { label: 'Resultado', value: 'Sem lançamentos', detail: 'Nenhuma receita ou despesa no período.' } };
    return {
      title: 'Lucro líquido',
      hero: { label: d.netProfitCents < 0 ? 'Prejuízo' : 'Lucro líquido', value: brl(d.netProfitCents), detail: d.netProfitPct === null ? undefined : `${pct(d.netProfitPct)} da receita`, tone: sign(d.netProfitCents) },
      tiles: [{ label: 'Receita bruta', value: brl(d.grossCents) }, { label: 'Despesas fixas', value: brl(Math.abs(d.expensesCents)) }],
      sections: [
        { title: 'Da receita ao resultado', rows: [{ label: 'Receita bruta', value: brl(d.grossCents) }, ...d.groups.filter((g) => g.cents !== 0).map((g) => ({ label: g.label, value: brl(g.cents) })), { label: d.netProfitCents < 0 ? 'Prejuízo' : 'Lucro líquido', value: brl(d.netProfitCents), tone: sign(d.netProfitCents) }] },
        { title: 'Maiores despesas', rows: bars(d.topExpenses.slice(0, 6), (e) => Math.abs(e.cents), (e) => ({ label: e.name, value: brl(e.cents) })) },
      ],
      notes: d.expensesCents === 0 ? ['Nenhuma despesa fixa lançada (aluguel, salário, luz): o lucro real é menor.'] : [],
    };
  },
  cancelados: (f) => {
    const c = f.cancelled;
    if (!c || !c.count) return { title: 'Pedidos cancelados', hero: { label: 'Cancelados', value: 'Nenhum', tone: 'good' } };
    return {
      title: 'Pedidos cancelados',
      hero: { label: 'Cancelados', value: orders(c.count), detail: `${brl(c.cents)} que deixaram de entrar`, tone: 'bad' },
      sections: [{ title: 'Motivos', rows: bars(c.causes, (x) => x.count, (x) => ({ label: x.label, value: String(x.count) })) }],
    };
  },
  descontos: (f) => {
    const d = f.discounts;
    if (!d || !d.cents) return { title: 'Descontos', hero: { label: 'Descontos', value: 'Nenhum', detail: 'Nenhum desconto nos pedidos concluídos.' } };
    return { title: 'Descontos', hero: { label: 'Descontos dados', value: brl(d.cents), detail: `${orders(d.orders)}, ${pct((d.cents / (f.revenueCents + d.cents)) * 100)} do preço cheio` }, notes: ['Conta promoção, cupom e fidelidade.'] };
  },
  avaliacoes: (f) => {
    const r = f.ratings;
    if (!r || !r.count) return { title: 'Avaliações', hero: { label: 'Avaliações', value: 'Nenhuma ainda' } };
    const n = (v: number | null) => (v === null ? 'sem nota' : `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} de 5`);
    return { title: 'Avaliações', hero: { label: 'Nota da loja', value: n(r.store), detail: count(r.count, 'avaliação', 'avaliações') }, tiles: [{ label: 'Nota da entrega', value: n(r.delivery) }] };
  },
  semFicha: (f) => {
    const g = f.costGaps;
    if (!g || (!g.noSheet.length && !g.oldSales.length)) return { title: 'Produtos sem ficha', hero: { label: 'Vendidos sem ficha técnica', value: 'Nenhum', detail: 'Todos os produtos vendidos têm custo.', tone: 'good' } };
    return {
      title: 'Produtos sem ficha',
      hero: { label: 'Vendidos sem ficha técnica', value: count(g.noSheet.length, 'produto', 'produtos'), detail: 'Sem ficha, o custo fica zero e o lucro parece maior.', tone: g.noSheet.length ? 'warn' : 'good' },
      sections: [
        { title: 'Falta cadastrar a ficha', rows: g.noSheet.slice(0, 15).map((n) => ({ label: n, value: 'sem custo' })) },
        { title: 'Têm ficha, mas venderam antes dela', rows: g.oldSales.slice(0, 8).map((n) => ({ label: n, value: 'já corrigido' })) },
      ],
      notes: [...(g.noSheet.length > 15 ? [`E mais ${g.noSheet.length - 15} no painel.`] : []), ...(g.noSheet.length ? ['Preencha em Cardápio > produto > Ficha técnica.'] : [])],
    };
  },
  analise: (f) => {
    const care: CardRow[] = [];
    if (f.bills?.payable.overdue.cents) care.push({ label: 'Contas vencidas', value: brl(f.bills.payable.overdue.cents), tone: 'bad' });
    if (f.stock?.out.length) care.push({ label: 'Itens sem estoque', value: String(f.stock.out.length), detail: f.stock.out.slice(0, 3).map((i) => i.name).join(', '), tone: 'bad' });
    const losing = losingProducts(f);
    if (losing.length) care.push({ label: 'Produtos com prejuízo', value: String(losing.length), detail: losing.slice(0, 3).map((p) => p.name).join(', '), tone: 'bad' });
    if (f.cancelled?.count) care.push({ label: 'Pedidos cancelados', value: String(f.cancelled.count), detail: brl(f.cancelled.cents), tone: 'warn' });
    const run: CardRow[] = [];
    const w = f.days ? weekdayMovement(f.days).ranked : [];
    if (w.length > 1) run.push({ label: 'Dia mais forte', value: cap(w[0].label), detail: `média ${brl(w[0].avgCents)}` }, { label: 'Dia mais fraco', value: cap(w[w.length - 1].label), detail: `média ${brl(w[w.length - 1].avgCents)}` });
    const peak = f.hours ? peakHour(f.hours) : null;
    if (peak !== null) run.push({ label: 'Horário de pico', value: hourLabel(peak) });
    if (f.deliveries?.count) run.push({ label: 'Entregas', value: String(f.deliveries.count), detail: `média de ${minutes(f.deliveries.avgMinutes)}` });
    if (f.customers?.total) run.push({ label: 'Clientes que compraram', value: String(f.customers.buyers), detail: `${count(f.customers.lapsed, 'sumido', 'sumidos')} há mais de ${f.customers.lapsedDays} dias` });
    return {
      title: 'Análise geral',
      hero: f.orders
        ? { label: 'Vendas', value: brl(f.revenueCents), detail: f.previous?.revenueCents ? `${cap(changeText(f.revenueCents, f.previous.revenueCents))} contra ${f.previous.label}` : orders(f.orders) }
        : NO_SALES,
      tiles: [
        { label: 'Lucro dos pratos', value: brl(f.profitCents), tone: f.orders ? sign(f.profitCents) : undefined },
        ...(f.dre && (f.dre.grossCents || f.dre.netProfitCents) ? [{ label: 'Lucro líquido', value: brl(f.dre.netProfitCents), tone: f.dre.netProfitCents ? sign(f.dre.netProfitCents) : undefined }] : []),
        { label: 'Pedidos', value: f.orders.toLocaleString('pt-BR') },
      ],
      sections: [{ title: 'Precisa de atenção', rows: care }, { title: 'Como a loja está rodando', rows: run }],
      notes: dataGaps(f).map((g) => `Falta cadastrar: ${g}.`),
    };
  },
};

export function profitCard(f: ProfitFacts, intent: Exclude<ProfitIntent, 'ajuda'>): ProfitCard {
  const { now, ...b } = BODIES[intent](f);
  return {
    title: b.title,
    store: f.store,
    period: now ? 'Agora' : periodText(f),
    hero: b.hero,
    tiles: b.tiles ?? [],
    sections: (b.sections ?? []).filter((s) => s.rows.length > 0),
    notes: b.notes ?? [],
  };
}
