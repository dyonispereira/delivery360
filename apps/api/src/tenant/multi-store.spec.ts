import { multiStoreSummary, samePeriodLastMonth } from '@delivery360/shared';

const store = (name: string, month: number, last: number, open = true) => ({
  tenantId: name,
  name,
  open,
  inProgress: 1,
  today: { orders: 2, cents: 5000 },
  month: { orders: 10, cents: month },
  lastMonth: { orders: 8, cents: last },
});

describe('várias lojas num painel', () => {
  it('soma as lojas, ordena pela venda do mês e calcula parte e crescimento', () => {
    const r = multiStoreSummary([store('Centro', 30000, 20000), store('Bairro', 70000, 0, false)]);
    expect(r.rows.map((x) => x.name)).toEqual(['Bairro', 'Centro']);
    expect(r.rows[0].shareBps).toBe(7000);
    expect(r.rows[0].growthBps).toBeNull(); // sem venda no mês passado
    expect(r.rows[1].growthBps).toBe(5000); // +50%
    expect(r.rows[1].ticketCents).toBe(3000);
    expect(r.total).toMatchObject({ stores: 2, open: 1, inProgress: 2, today: { orders: 4, cents: 10000 }, month: { orders: 20, cents: 100000 } });
    expect(r.total.growthBps).toBe(40000); // 100000 contra 20000
  });

  it('sem vendas não divide por zero', () => {
    const r = multiStoreSummary([store('Única', 0, 0)]);
    expect(r.rows[0]).toMatchObject({ shareBps: 0, growthBps: null });
    expect(r.total.ticketCents).toBe(0);
  });

  it('mesmo período do mês passado respeita o tamanho do mês e a virada do ano', () => {
    expect(samePeriodLastMonth('2026-12-21')).toEqual({ from: '2026-11-01', to: '2026-11-21' });
    expect(samePeriodLastMonth('2026-03-31')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(samePeriodLastMonth('2027-01-10')).toEqual({ from: '2026-12-01', to: '2026-12-10' });
  });
});
