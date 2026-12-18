import { hourLabel, isLapsed, lapsedDays, ordersByHour, peakHour, rebuyHint, rebuyMessage, topItems } from '@delivery360/shared';

const d = (iso: string) => new Date(iso);
const NOW = d('2026-12-18T15:00:00Z');

describe('resumo e recompra da carteira de clientes', () => {
  it('itens mais pedidos: soma por produto, usa o nome mais novo e conta pedidos e clientes', () => {
    const top = topItems([
      { productId: 'p1', name: 'X-Bacon', quantity: 2, orderId: 'o1', createdAt: d('2026-12-01T22:00:00Z'), customerId: 'c1' },
      { productId: 'p1', name: 'X-Bacon Duplo', quantity: 1, orderId: 'o2', createdAt: d('2026-12-10T22:00:00Z'), customerId: 'c2' },
      { productId: null, name: 'Coca 2L', quantity: 1, orderId: 'o1', createdAt: d('2026-12-01T22:00:00Z'), customerId: 'c1' },
      { productId: null, name: 'coca 2l ', quantity: 1, orderId: 'o3', createdAt: d('2026-12-02T22:00:00Z'), customerId: 'c1' },
      { productId: 'p9', name: 'Zero', quantity: 0, orderId: 'o3', createdAt: d('2026-12-02T22:00:00Z') },
    ]);
    expect(top.map((t) => [t.name, t.quantity, t.orders, t.customers])).toEqual([
      ['X-Bacon Duplo', 3, 2, 2],
      ['coca 2l ', 2, 2, 1],
    ]);
  });

  it('horário de pico no fuso da loja (MT = UTC−4)', () => {
    const h = ordersByHour([d('2026-12-01T23:30:00Z'), d('2026-12-02T23:10:00Z'), d('2026-12-02T16:00:00Z')], 'America/Cuiaba');
    expect(h[19]).toBe(2);
    expect(h[12]).toBe(1);
    expect(peakHour(h)).toBe(19);
    expect(hourLabel(19)).toBe('19h às 20h');
    expect(peakHour(Array(24).fill(0))).toBeNull();
  });

  it('sumido = último pedido há mais de X dias; nunca pediu não conta', () => {
    expect(isLapsed(d('2026-11-10T15:00:00Z'), 30, NOW)).toBe(true);
    expect(isLapsed(d('2026-11-18T15:00:00Z'), 30, NOW)).toBe(false);
    expect(isLapsed(null, 30, NOW)).toBe(false);
    expect([lapsedDays('15'), lapsedDays('0'), lapsedDays('abc'), lapsedDays(400)]).toEqual([15, 30, 30, 30]);
  });

  it('recompra: favorito parado há muito tempo vira sugestão de oferta', () => {
    const fav = { key: 'p1', productId: 'p1', name: 'Pizza Calabresa', quantity: 6, orders: 5, customers: 1, lastAt: '2026-10-01T22:00:00Z' };
    const cold = rebuyHint([fav], 6, d('2026-08-01T22:00:00Z'), NOW)!;
    expect(cold.daysSinceItem).toBe(77);
    expect(cold.text).toContain('não pede há 77 dias');
    const warm = rebuyHint([{ ...fav, lastAt: '2026-12-15T22:00:00Z' }], 6, d('2026-08-01T22:00:00Z'), NOW)!;
    expect(warm.text).toContain('O favorito é Pizza Calabresa');
    expect(rebuyHint([{ ...fav, orders: 1 }], 1, null, NOW)).toBeNull();
    expect(rebuyMessage('Maria Souza', 'Pizza Calabresa', 'Fornalha')).toBe(
      'Oi, Maria! Faz tempo que você não pede Pizza Calabresa por aqui. Hoje tem uma condição especial pra você. Quer aproveitar? (Fornalha)',
    );
  });
});
