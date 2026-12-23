import { ALL_SECTIONS, INTENT_SECTIONS, PROFIT_HELP, previousProfitPeriod, profitAiCostMicros, profitAnswer, profitFactsText, profitIntent, profitPeriod, topicOf, weekdayMovement, whatsappPhoneKey, type ProfitFacts } from '@delivery360/shared';

const facts: ProfitFacts = {
  store: 'Fornalha',
  period: { from: '2026-12-20', to: '2026-12-20', label: 'ontem' },
  orders: 4,
  revenueCents: 20000,
  profitCents: 9000,
  marginPct: 45,
  channels: [
    { label: 'Loja própria', orders: 3, revenueCents: 15000, resultCents: 8000 },
    { label: 'iFood', orders: 1, revenueCents: 5000, resultCents: 1000 },
    { label: '99Food', orders: 0, revenueCents: 0, resultCents: 0 },
  ],
  products: [
    { name: 'Pizza Calabresa', quantity: 3, revenueCents: 15000, costCents: 6000, profitCents: 8000, resultPct: 53.3 },
    { name: 'Refrigerante', quantity: 2, revenueCents: 5000, costCents: 3500, profitCents: 1000, resultPct: 20 },
  ],
  missingCost: 1,
};

describe('Gerente de lucro (regras)', () => {
  it('entende o período da pergunta (fuso de Brasília já resolvido em "today")', () => {
    expect(profitPeriod('qual o lucro de ontem?', '2026-12-21')).toEqual({ from: '2026-12-20', to: '2026-12-20', label: 'ontem' });
    expect(profitPeriod('resumo da semana', '2026-12-21')).toMatchObject({ from: '2026-12-15', to: '2026-12-21' });
    expect(profitPeriod('lucro do mês passado', '2026-01-10')).toEqual({ from: '2025-12-01', to: '2025-12-31', label: 'mês passado' });
    expect(profitPeriod('como estou?', '2026-12-21')).toEqual({ from: '2026-12-01', to: '2026-12-21', label: 'este mês' });
  });

  it('pergunta comum sai pronta; pergunta livre vai para a IA', () => {
    expect(profitIntent('Oi')).toBe('ajuda');
    expect(profitIntent('lucro de ontem')).toBe('resumo');
    expect(profitIntent('Canais do mês')).toBe('canais');
    expect(profitIntent('produtos da semana')).toBe('produtos');
    expect(profitIntent('qual prato dá prejuízo?')).toBe('piores');
    expect(profitIntent('qual o lucro do mês?')).toBe('resumo');
    expect(profitIntent('vale a pena subir o preço da calabresa?')).toBeNull();
    expect(profitIntent('o que fazer para aumentar o lucro nas segundas e terças à noite?')).toBeNull();
  });

  it('monta as respostas prontas no formato do WhatsApp', () => {
    const resumo = profitAnswer(facts, 'resumo');
    expect(resumo).toContain('*Lucro ontem* · Fornalha');
    expect(resumo).toMatch(/R\$\s200,00/);
    expect(resumo).toMatch(/R\$\s90,00/);
    expect(resumo).toContain('Campeão de lucro: Pizza Calabresa');
    expect(resumo).toContain('1 produto(s) sem ficha técnica');
    const canais = profitAnswer(facts, 'canais');
    expect(canais).toContain('iFood');
    expect(canais).not.toContain('99Food');
    expect(profitAnswer(facts, 'piores').split('\n')[1]).toContain('Refrigerante');
    expect(profitAnswer(facts, 'ajuda')).toBe(PROFIT_HELP);
    expect(profitAnswer({ ...facts, orders: 0 }, 'resumo')).toContain('nenhuma venda');
  });

  it('resumo para a IA é curto e só tem números já calculados', () => {
    const text = profitFactsText(facts);
    expect(text.split('\n').length).toBeLessThanOrEqual(6);
    expect(text.length).toBeLessThan(800);
    expect(text).toContain('Pizza Calabresa');
  });

  it('as perguntas que ficavam sem dado agora têm assunto próprio', () => {
    const cases: Record<string, string> = {
      estoque: 'estoque',
      'pq nao traz o estoque': 'estoque',
      'o que preciso comprar?': 'estoque',
      'vendas por dia do mês': 'porDia',
      'qual dia menos movimento': 'movimento',
      'qual o pior dia da semana?': 'movimento',
      'horário de pico': 'horarios',
      'quais clientes sumiram?': 'clientes',
      'tempo médio das entregas': 'entregas',
      'contas a pagar': 'contas',
      'quanto tenho em caixa?': 'contas',
      'lucro líquido do mês': 'dre',
      'quanto gastei com salário': 'dre',
      'pedidos cancelados': 'cancelados',
      'formas de pagamento': 'pagamentos',
      'vendi mais que ontem?': 'comparacao',
      'comparar com o mês passado': 'comparacao',
      'quanto dei de desconto': 'descontos',
      'nota dos clientes': 'avaliacoes',
      perdas: 'perdas',
      'sem ficha': 'semFicha',
      'análise geral': 'analise',
      'o que falta cadastrar': 'analise',
      'vendas do salão': 'origens',
      'estou perdendo dinheiro?': 'piores',
      'itens mais vendidos': 'produtos',
      'quantos pedidos hoje': 'resumo',
    };
    for (const [q, intent] of Object.entries(cases)) expect([q, profitIntent(q)]).toEqual([q, intent]);
    // Conselho e "por quê" vão para a IA; sem IA, a resposta pronta segue o assunto citado.
    for (const q of ['por que vendi menos essa semana?', 'o que devo comprar?', 'como aumentar o movimento de terça?']) expect([q, profitIntent(q)]).toEqual([q, null]);
    expect(topicOf('o que devo comprar?')).toBe('estoque');
  });

  it('período: datas, meses, semana passada e a base da comparação', () => {
    const today = '2026-12-23'; // quarta
    expect(profitPeriod('vendas de 15/12', today)).toMatchObject({ from: '2026-12-15', to: '2026-12-15' });
    expect(profitPeriod('vendas de 25/12', today)).toMatchObject({ from: '2025-12-25' });
    expect(profitPeriod('vendas de 31/02', today)).toMatchObject({ label: 'este mês' });
    expect(profitPeriod('lucro de novembro', today)).toEqual({ from: '2026-11-01', to: '2026-11-30', label: 'em novembro' });
    expect(profitPeriod('vendas da semana passada', today)).toMatchObject({ from: '2026-12-14', to: '2026-12-20' });
    expect(profitPeriod('últimos 15 dias', today)).toMatchObject({ from: '2026-12-09', to: today });
    expect(profitPeriod('vendi mais que ontem?', today)).toMatchObject({ from: today, label: 'hoje' });
    expect(profitPeriod('comparar com o mês passado', today)).toMatchObject({ from: '2026-12-01', to: today });
    // Sem período: movimento usa 4 semanas cheias, sem o dia de hoje.
    expect(profitPeriod('qual dia menos movimento', today, 'movimento')).toMatchObject({ from: '2026-11-25', to: '2026-12-22' });
    expect(profitPeriod('melhor dia da semana', today, 'movimento')).toMatchObject({ from: '2026-11-25' });

    expect(previousProfitPeriod({ from: '2026-12-01', to: today, label: '' })).toMatchObject({ from: '2026-11-01', to: '2026-11-23' });
    expect(previousProfitPeriod({ from: '2026-03-01', to: '2026-03-31', label: '' })).toMatchObject({ from: '2026-02-01', to: '2026-02-28' });
    expect(previousProfitPeriod({ from: '2026-12-01', to: '2026-12-01', label: '' })).toMatchObject({ from: '2026-11-30', to: '2026-11-30' });
    expect(previousProfitPeriod({ from: '2026-12-17', to: today, label: '' })).toMatchObject({ from: '2026-12-10', to: '2026-12-16' });
  });

  it('dia fraco não conta o dia de hoje (ainda aberto) nem confunde dia sem venda com dia fraco', () => {
    const days = {
      today: '2026-12-23',
      rows: [
        { day: '2026-12-20', orders: 5, revenueCents: 50000 },
        { day: '2026-12-21', orders: 0, revenueCents: 0 },
        { day: '2026-12-22', orders: 2, revenueCents: 12000 },
        { day: '2026-12-23', orders: 1, revenueCents: 1000 },
      ],
    };
    const w = weekdayMovement(days);
    expect(w.ranked.map((d) => d.label)).toEqual(['domingo', 'terça']);
    expect(w.idle).toEqual(['segunda']);
    const text = profitAnswer({ ...facts, days }, 'movimento');
    expect(text).toContain('Menos movimento: *terça*');
    expect(profitAnswer({ ...facts, days }, 'porDia')).toContain('quarta 23/12');
  });

  it('custo maior que o preço manda conferir a ficha, e produto sem ficha não é campeão', () => {
    const products = [
      { name: 'Sem Ficha', quantity: 1, revenueCents: 9000, costCents: 0, profitCents: 9000, resultPct: null },
      ...facts.products,
      { name: 'Pizza no Precinho', quantity: 1, revenueCents: 7590, costCents: 69000, profitCents: -61410, resultPct: -809.8 },
    ];
    expect(profitAnswer({ ...facts, products }, 'piores')).toContain('Confira a ficha');
    expect(profitAnswer({ ...facts, products }, 'resumo')).toContain('Campeão de lucro: Pizza Calabresa');
    expect(profitAnswer({ ...facts, products }, 'analise')).toContain('Conferir a ficha técnica (custo maior que o preço): Pizza no Precinho');
  });

  it('nome de cliente, de motoboy e descrição de conta não vão para a IA', () => {
    const zero = { count: 0, cents: 0 };
    const bill = { overdue: zero, today: zero, next7: zero, total: { count: 1, cents: 100 } };
    const text = profitFactsText({
      ...facts,
      customers: { total: 3, buyers: 2, fresh: 1, returning: 1, lapsed: 1, lapsedDays: 30, top: [{ name: 'Maria Silva', orders: 2, cents: 900 }] },
      deliveries: { count: 1, avgMinutes: 40, feeCents: 500, issues: 0, couriers: [{ name: 'João Moto', deliveries: 1, avgMinutes: 40 }], zones: [] },
      bills: { payable: bill, receivable: bill, next: [{ description: 'Salário Pedro', due: '2026-12-30', cents: 100 }], cashInCents: 0, cashOutCents: 0, fiadoCents: 0, fiadoOverdueCents: 0 },
    });
    expect(text).toContain('2 compraram');
    for (const name of ['Maria', 'João', 'Pedro']) expect(text).not.toContain(name);
  });

  it('todo assunto é buscado para a IA', () => {
    for (const list of Object.values(INTENT_SECTIONS)) for (const s of list) expect(ALL_SECTIONS).toContain(s);
  });

  it('custo da IA e celular com ou sem o 9', () => {
    expect(profitAiCostMicros(1000, 200)).toBe(200);
    expect(whatsappPhoneKey('5565988887777')).toBe(whatsappPhoneKey('556588887777'));
  });
});
