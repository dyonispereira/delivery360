import { weekSales, weekStart } from './week-sales';

describe('weekSales', () => {
  const tz = 'America/Cuiaba'; // UTC−4
  const now = new Date('2026-12-22T15:00:00Z'); // 11h em Cuiabá

  it('monta os 7 dias, de 6 dias atrás até hoje, com dias vazios zerados', () => {
    const r = weekSales([], now, tz);
    expect(r.map((d) => d.day)).toEqual(['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22']);
    expect(r.every((d) => d.cents === 0 && d.count === 0)).toBe(true);
  });

  it('soma por dia no fuso da loja (pedido às 22h de ontem em Cuiabá é de ontem, mesmo já sendo hoje em UTC)', () => {
    const r = weekSales(
      [
        { createdAt: new Date('2026-12-22T02:00:00Z'), totalCents: 3000 }, // 21/12 22h local
        { createdAt: new Date('2026-12-22T05:00:00Z'), totalCents: 1000 }, // 22/12 01h local
        { createdAt: new Date('2026-12-22T14:00:00Z'), totalCents: 2500 },
        { createdAt: new Date('2026-12-15T12:00:00Z'), totalCents: 9999 }, // fora da janela
      ],
      now,
      tz,
    );
    expect(r[5]).toEqual({ day: '2026-12-21', cents: 3000, count: 1 });
    expect(r[6]).toEqual({ day: '2026-12-22', cents: 3500, count: 2 });
    expect(r.reduce((s, d) => s + d.count, 0)).toBe(3);
  });

  it('início da janela é a meia-noite local de 6 dias atrás', () => {
    expect(weekStart(now, tz).toISOString()).toBe('2026-12-16T04:00:00.000Z');
  });
});
