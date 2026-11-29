import { attribute, kpis, parseCsv, parseDay, parseMoney, report, slugUtm, type CampaignRule, type OrderFact } from './attribution';

const at = (iso: string) => new Date(iso);
const order = (o: Partial<OrderFact>): OrderFact => ({ id: 'o', customerId: 'c', createdAt: at('2026-11-10T15:00:00Z'), totalCents: 5000, utmCampaign: null, couponCode: null, ...o });
const camps: (CampaignRule & { name: string; platform: 'META' | 'GOOGLE' })[] = [
  { id: 'a', name: 'Pizza sexta', platform: 'META', utmCampaign: 'pizza-sexta', couponCode: 'SEXTOU', startsAt: '2026-11-01', endsAt: '2026-11-15' },
  { id: 'b', name: 'Google busca', platform: 'GOOGLE', utmCampaign: 'google-busca', couponCode: null, startsAt: null, endsAt: null },
];

describe('slugUtm', () => {
  it('deixa o código do link limpo', () => {
    expect(slugUtm('  Pizza Sexta - Promoção! ')).toBe('pizza-sexta-promocao');
  });
});

describe('attribute', () => {
  it('o link vale primeiro e ignora maiúsculas', () => {
    expect(attribute(order({ utmCampaign: 'Google-Busca', couponCode: 'SEXTOU' }), camps)).toBe('b');
  });
  it('o cupom só conta dentro das datas da campanha', () => {
    expect(attribute(order({ couponCode: 'sextou' }), camps)).toBe('a');
    expect(attribute(order({ couponCode: 'SEXTOU', createdAt: at('2026-11-16T15:00:00Z') }), camps)).toBeNull();
  });
  it('usa o dia de Brasília (23h do dia 15 ainda é dia 15)', () => {
    expect(attribute(order({ couponCode: 'SEXTOU', createdAt: at('2026-11-16T02:00:00Z') }), camps)).toBe('a');
  });
  it('pedido sem link nem cupom não conta', () => {
    expect(attribute(order({ utmCampaign: 'outra' }), camps)).toBeNull();
  });
});

describe('kpis', () => {
  it('calcula custo por pedido, ROAS, CTR e conversão', () => {
    const k = kpis({ spendCents: 10000, impressions: 20000, reach: 8000, clicks: 400, orders: 20, revenueCents: 85000, newCustomers: 8 });
    expect(k).toMatchObject({ costPerOrderCents: 500, roas: 8.5, ctrPct: 2, conversionPct: 5, costPerClickCents: 25, ticketCents: 4250 });
  });
  it('sem investimento ou sem pedidos não divide por zero', () => {
    expect(kpis({ spendCents: 0, impressions: 0, reach: 0, clicks: 0, orders: 0, revenueCents: 0, newCustomers: 0 })).toMatchObject({ roas: null, costPerOrderCents: null, ctrPct: null });
  });
});

describe('report', () => {
  it('soma por campanha, por dia e por semana', () => {
    const r = report({
      from: '2026-11-09',
      to: '2026-11-15',
      campaigns: camps,
      metrics: [
        { campaignId: 'a', day: '2026-11-10', spendCents: 3000, impressions: 1000, reach: 700, clicks: 50 },
        { campaignId: 'b', day: '2026-11-11', spendCents: 1000, impressions: 500, reach: 400, clicks: 20 },
        { campaignId: 'a', day: '2026-11-20', spendCents: 9999, impressions: 1, reach: 1, clicks: 1 },
      ],
      orders: [
        order({ id: '1', utmCampaign: 'pizza-sexta' }),
        order({ id: '2', couponCode: 'SEXTOU', totalCents: 7000 }),
        order({ id: '3', utmCampaign: 'google-busca', createdAt: at('2026-11-11T20:00:00Z'), totalCents: 3000 }),
        order({ id: '4' }),
      ],
      firstOrderIds: new Set(['1', '3']),
    });
    expect(r.total).toMatchObject({ spendCents: 4000, orders: 3, revenueCents: 15000, newCustomers: 2, roas: 3.75 });
    expect(r.campaigns.map((c) => [c.id, c.orders, c.revenueCents, c.costPerOrderCents])).toEqual([
      ['a', 2, 12000, 1500],
      ['b', 1, 3000, 1000],
    ]);
    expect(r.byDay).toHaveLength(7);
    expect(r.byWeek).toHaveLength(1);
    expect(r.byWeek[0]).toMatchObject({ spendCents: 4000, revenueCents: 15000, orders: 3 });
  });
});

describe('planilha', () => {
  it('lê dinheiro e datas do jeito brasileiro', () => {
    expect(parseMoney('R$ 1.234,56')).toBe(123456);
    expect(parseMoney('80.5')).toBe(8050);
    expect(parseMoney('1.500')).toBe(150000);
    expect(parseMoney('-3')).toBeNull();
    expect(parseDay('9/11/2026')).toBe('2026-11-09');
    expect(parseDay('2026-02-30')).toBeNull();
  });
  it('importa as linhas e aponta as erradas', () => {
    const { rows, errors } = parseCsv('Data;Campanha;Investimento;Impressões;Alcance;Cliques\n10/11/2026;Pizza Sexta;R$ 30,00;1.000;700;50\n\n31/02/2026;pizza-sexta;10;1;1;1\n11/11/2026;google-busca;abc;1;1;1');
    expect(rows).toEqual([{ line: 2, day: '2026-11-10', utmCampaign: 'pizza-sexta', spendCents: 3000, impressions: 1000, reach: 700, clicks: 50 }]);
    expect(errors).toEqual(['Linha 4: data inválida (use 29/11/2026).', 'Linha 5: número inválido.']);
  });
  it('recusa planilha sem as colunas obrigatórias', () => {
    expect(parseCsv('dia,cliques\n10/11/2026,3').errors[0]).toContain('cabeçalho');
  });
});
