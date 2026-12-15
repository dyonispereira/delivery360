import { dailyChartsPng, peakHour, shortBRL, weakest } from './daily-report-charts';

describe('Informe diário: gráficos', () => {
  it('valor curto em cima das barras', () => {
    expect(shortBRL(98000)).toBe('R$ 980');
    expect(shortBRL(123456)).toBe('R$ 1,2 mil');
    expect(shortBRL(1534000)).toBe('R$ 15 mil');
  });

  it('acha os dias mais fracos (empate fica com o primeiro)', () => {
    expect(weakest([500, 100, 300, 100], 2)).toEqual([1, 3]);
    expect(weakest([0, 200, 100], 1, true)).toEqual([2]);
  });

  it('pico de vendas por hora; dia sem venda não tem pico', () => {
    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, orders: 0, revenueCents: hour === 20 ? 5000 : hour === 12 ? 3000 : 0 }));
    expect(peakHour(hours)).toBe(20);
    expect(peakHour(hours.map((h) => ({ ...h, revenueCents: 0 })))).toBeNull();
  });

  it('gera o PNG mesmo sem vendas', () => {
    const png = dailyChartsPng({
      store: 'Lobão Burger', date: '2026-12-04',
      last7: Array.from({ length: 7 }, (_, i) => ({ day: `2026-11-${28 + i > 30 ? '0' : ''}${28 + i > 30 ? i - 2 : 28 + i}`, orders: 0, revenueCents: 0, deliveries: 0 })),
      weekdays: ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'].map((label) => ({ label, avgRevenueCents: 0, orders: 0, days: 4 })),
      byHour: Array.from({ length: 24 }, (_, hour) => ({ hour, orders: 0, revenueCents: 0 })),
      byOrigin: [],
    });
    expect(png.subarray(1, 4).toString()).toBe('PNG');
  });
});
