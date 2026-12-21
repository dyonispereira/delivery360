import { PROFIT_HELP, profitAiCostMicros, profitAnswer, profitFactsText, profitIntent, profitPeriod, whatsappPhoneKey, type ProfitFacts } from '@delivery360/shared';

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
    { name: 'Pizza Calabresa', quantity: 3, revenueCents: 15000, profitCents: 8000, resultPct: 53.3 },
    { name: 'Refrigerante', quantity: 2, revenueCents: 5000, profitCents: 1000, resultPct: 20 },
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

  it('custo da IA e celular com ou sem o 9', () => {
    expect(profitAiCostMicros(1000, 200)).toBe(200);
    expect(whatsappPhoneKey('5565988887777')).toBe(whatsappPhoneKey('556588887777'));
  });
});
