import { abcCurve, brtParts, byCourier, byDay, byHour, byOrigin, byWeekday, byZone, deliveriesByDay, deliveryTotals, deltaPct, previousPeriod, rollup, totals, weekStart, type DeliveryFact, type SaleFact } from './indicators';

const sale = (iso: string, origin: string, totalCents: number, discountCents = 0): SaleFact => ({ createdAt: new Date(iso), origin, totalCents, discountCents });

describe('indicadores de vendas', () => {
  it('usa o horário de Brasília (UTC−3) para dia, hora e dia da semana', () => {
    // 01:30 UTC de domingo 29/11 = 22:30 de sábado 28/11 em Brasília.
    expect(brtParts(new Date('2026-11-29T01:30:00Z'))).toEqual({ day: '2026-11-28', weekday: 6, hour: 22 });
  });

  it('soma faturamento pelo valor pago e calcula o ticket médio', () => {
    expect(totals([sale('2026-11-02T15:00:00Z', 'Salão', 5000, 500), sale('2026-11-02T16:00:00Z', 'Salão', 2501)])).toEqual({
      orders: 2,
      revenueCents: 7501,
      ticketCents: 3751,
      discountCents: 500,
    });
    expect(totals([]).ticketCents).toBe(0);
  });

  it('compara com o período anterior do mesmo tamanho', () => {
    expect(previousPeriod('2026-11-01', '2026-11-30')).toEqual({ from: '2026-10-02', to: '2026-10-31' });
    expect(previousPeriod('2026-11-28', '2026-11-28')).toEqual({ from: '2026-11-27', to: '2026-11-27' });
    expect(deltaPct(12000, 10000)).toBe(20);
    expect(deltaPct(5000, 0)).toBeNull();
  });

  it('lista todas as origens na ordem fixa, com participação', () => {
    const rows = byOrigin([sale('2026-11-02T15:00:00Z', 'iFood', 3000), sale('2026-11-02T15:00:00Z', 'PDV (balcão)', 1000)]);
    expect(rows.map((r) => r.origin)).toEqual(['PDV (balcão)', 'Telefone', 'Cardápio Digital', 'Salão', 'Totem (autoatendimento)', 'iFood', '99Food', 'Keeta']);
    expect(rows.find((r) => r.origin === 'iFood')).toMatchObject({ orders: 1, revenueCents: 3000, sharePct: 75 });
    expect(rows.find((r) => r.origin === 'Keeta')).toMatchObject({ orders: 0, sharePct: 0 });
  });

  it('agrupa por hora, por dia e por dia da semana (com média por dia)', () => {
    const rows = [sale('2026-11-02T22:10:00Z', 'Salão', 1000), sale('2026-11-09T22:50:00Z', 'Salão', 3000)]; // duas segundas, 19h
    expect(byHour(rows)[19]).toEqual({ hour: 19, orders: 2, revenueCents: 4000 });
    const week = byWeekday(rows, '2026-11-01', '2026-11-14');
    expect(week[1]).toMatchObject({ label: 'Segunda', days: 2, orders: 2, avgRevenueCents: 2000 });
    const days = byDay(rows, '2026-11-01', '2026-11-03');
    expect(days).toEqual([
      { day: '2026-11-01', orders: 0, revenueCents: 0 },
      { day: '2026-11-02', orders: 1, revenueCents: 1000 },
      { day: '2026-11-03', orders: 0, revenueCents: 0 },
    ]);
  });
});

describe('curva ABC', () => {
  it('classifica por faturamento acumulado: A até 80%, B até 95%, C o resto', () => {
    const r = abcCurve([
      { key: 'p1', name: 'Calabresa', quantity: 10, revenueCents: 50_00 * 10 },
      { key: 'p2', name: 'Margherita', quantity: 6, revenueCents: 300_00 },
      { key: 'p3', name: 'Refri', quantity: 20, revenueCents: 100_00 },
      { key: 'p4', name: 'Água', quantity: 10, revenueCents: 50_00 },
      { key: 'p5', name: 'Sobremesa', quantity: 1, revenueCents: 30_00 },
      { key: 'p6', name: 'Bala', quantity: 2, revenueCents: 20_00 },
    ]); // total 1000,00
    expect(r.totalCents).toBe(1000_00);
    expect(r.rows.map((x) => [x.name, x.class, x.cumulativePct])).toEqual([
      ['Calabresa', 'A', 50],
      ['Margherita', 'A', 80],
      ['Refri', 'B', 90],
      ['Água', 'B', 95],
      ['Sobremesa', 'C', 98],
      ['Bala', 'C', 100],
    ]);
    expect(r.summary).toEqual([
      { class: 'A', products: 2, revenueCents: 800_00, sharePct: 80 },
      { class: 'B', products: 2, revenueCents: 150_00, sharePct: 15 },
      { class: 'C', products: 2, revenueCents: 50_00, sharePct: 5 },
    ]);
  });

  it('junta o mesmo produto vendido em vários pedidos e deixa na classe A quem cruza os 80%', () => {
    const r = abcCurve([
      { key: 'p1', name: 'Pizza', quantity: 1, revenueCents: 70_00 },
      { key: 'p2', name: 'Combo', quantity: 1, revenueCents: 20_00 },
      { key: 'p1', name: 'Pizza', quantity: 1, revenueCents: 5_00 },
      { key: 'p3', name: 'Suco', quantity: 1, revenueCents: 5_00 },
    ]);
    expect(r.rows.map((x) => [x.name, x.quantity, x.class])).toEqual([
      ['Pizza', 2, 'A'],
      ['Combo', 1, 'A'],
      ['Suco', 1, 'C'],
    ]);
  });
});

describe('dia, semana e mês', () => {
  it('agrupa a série diária por semana (segunda a domingo) e por mês, cortando no período', () => {
    const daily = byDay([sale('2026-11-02T15:00:00Z', 'Salão', 1000), sale('2026-11-08T15:00:00Z', 'Salão', 500), sale('2026-12-01T15:00:00Z', 'Salão', 200)], '2026-11-01', '2026-12-01');
    const weeks = rollup(daily, 'week', '2026-11-01', '2026-12-01');
    expect(weeks[0]).toMatchObject({ key: '2026-10-26', from: '2026-11-01', to: '2026-11-01', days: 1, orders: 0 });
    expect(weeks[1]).toMatchObject({ key: '2026-11-02', label: '02/11 a 08/11', days: 7, orders: 2, revenueCents: 1500 });
    const months = rollup(daily, 'month', '2026-11-01', '2026-12-01');
    expect(months.map((m) => [m.label, m.from, m.to, m.revenueCents])).toEqual([
      ['nov/26', '2026-11-01', '2026-11-30', 1500],
      ['dez/26', '2026-12-01', '2026-12-01', 200],
    ]);
    expect(weekStart('2026-11-29')).toBe('2026-11-23'); // domingo fica na semana que começou na segunda
  });
});

describe('entregas', () => {
  const f = (courierId: string, zone: string, mins: number, day = '2026-11-02', rating: number | null = null): DeliveryFact => ({
    createdAt: new Date(`${day}T22:00:00Z`),
    deliveredAt: new Date(new Date(`${day}T22:00:00Z`).getTime() + mins * 60_000),
    courierId,
    courierName: null,
    zone,
    feeCents: 700,
    rating,
  });
  const rows = [f('a', 'Centro', 30, '2026-11-02', 5), f('a', 'Centro', 50, '2026-11-02', 4), f('b', 'Jardim', 40, '2026-11-03')];

  it('ranqueia motoboys do que mais entrega ao que menos entrega, inclusive quem não entregou', () => {
    const list = byCourier(
      rows,
      [
        { id: 'c', name: 'Caio', feeCents: 800 },
        { id: 'b', name: 'Bia', feeCents: 800 },
        { id: 'a', name: 'Ana', feeCents: 700 },
      ],
      new Map([['b', 2]]),
    );
    expect(list.map((c) => [c.position, c.name, c.deliveries, c.avgMinutes, c.rating, c.issues, c.costCents])).toEqual([
      [1, 'Ana', 2, 40, 4.5, 0, 1400],
      [2, 'Bia', 1, 40, null, 2, 800],
      [3, 'Caio', 0, null, null, 0, 0],
    ]);
  });

  it('soma por bairro e por dia, com tempo médio', () => {
    expect(byZone(rows)[0]).toMatchObject({ name: 'Centro', deliveries: 2, avgMinutes: 40, feeCents: 1400 });
    expect(deliveryTotals(rows)).toEqual({ deliveries: 3, avgMinutes: 40, feeCents: 2100 });
    const days = deliveriesByDay(rows, '2026-11-02', '2026-11-04');
    expect(days.map((d) => d.deliveries)).toEqual([2, 1, 0]);
  });
});
