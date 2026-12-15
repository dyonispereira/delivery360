import { explicitStation, productionDone, resolveComponentStation, resolveStation, splitByStation, stationsOf, printerStatus, ticketLate } from '@delivery360/shared';

describe('produção por estação (cozinha e bar)', () => {
  it('modo padrão: tudo vai para a cozinha, mesmo com regra de bar', () => {
    expect(resolveStation('KITCHEN_ONLY', { station: 'BAR', categoryStation: 'BAR' })).toBe('KITCHEN');
    expect(resolveComponentStation('KITCHEN_ONLY', 'KITCHEN', { categoryStation: 'BAR' })).toBe('KITCHEN');
  });

  it('modo separado: produto → categoria → cozinha', () => {
    expect(resolveStation('SPLIT', { station: null, categoryStation: 'BAR' })).toBe('BAR');
    expect(resolveStation('SPLIT', { station: 'KITCHEN', categoryStation: 'BAR' })).toBe('KITCHEN'); // exceção por produto
    expect(resolveStation('SPLIT', { station: 'BAR', categoryStation: null })).toBe('BAR');
    expect(resolveStation('SPLIT', { station: null, categoryStation: null })).toBe('KITCHEN');
    expect(explicitStation('x', 'y')).toBeNull();
  });

  it('item externo sem produto correspondente vai para a cozinha', () => {
    expect(resolveStation('SPLIT', null)).toBe('KITCHEN');
  });

  it('componente de combo só muda de estação com regra própria', () => {
    expect(resolveComponentStation('SPLIT', 'KITCHEN', { categoryStation: 'BAR' })).toBe('BAR');
    expect(resolveComponentStation('SPLIT', 'KITCHEN', { categoryStation: null })).toBe('KITCHEN');
    expect(resolveComponentStation('SPLIT', 'BAR', null)).toBe('BAR'); // adicional comum acompanha o item
  });

  it('hambúrguer + refrigerante: um em cada estação, sem perder nem repetir', () => {
    const s = splitByStation([
      { id: 'a', name: 'X-Burger', quantity: 2, notes: 'sem cebola', station: 'KITCHEN', options: [{ name: 'Bacon', station: 'KITCHEN' }] },
      { id: 'b', name: 'Coca lata', quantity: 1, station: 'BAR', options: [] },
    ]);
    expect(s.KITCHEN).toEqual([{ itemId: 'a', name: 'X-Burger', quantity: 2, notes: 'sem cebola', options: ['Bacon'], fromItem: null }]);
    expect(s.BAR).toEqual([{ itemId: 'b', name: 'Coca lata', quantity: 1, notes: null, options: [], fromItem: null }]);
  });

  it('combo: a bebida vai para o bar com a quantidade do combo e sai da comanda da cozinha', () => {
    const s = splitByStation([
      {
        id: 'c',
        name: 'Combo Lobão',
        quantity: 3,
        station: 'KITCHEN',
        options: [
          { name: 'X-Bacon', station: 'KITCHEN' },
          { name: 'Batata média', station: null },
          { name: 'Coca 350 ml', station: 'BAR' },
        ],
      },
    ]);
    expect(s.KITCHEN[0].options).toEqual(['X-Bacon', 'Batata média']);
    expect(s.BAR).toEqual([{ itemId: 'c', name: 'Coca 350 ml', quantity: 3, notes: null, options: [], fromItem: 'Combo Lobão' }]);
    // Cada componente em uma estação só.
    const all = [...s.KITCHEN.flatMap((l) => l.options), ...s.BAR.map((l) => l.name)];
    expect(all.sort()).toEqual(['Batata média', 'Coca 350 ml', 'X-Bacon']);
  });

  it('pedido só de bebida não gera comanda da cozinha', () => {
    expect(stationsOf([{ id: 'b', name: 'Suco', quantity: 1, station: 'BAR', options: [] }])).toEqual(['BAR']);
    expect(stationsOf([{ id: 'x', name: 'Item antigo', quantity: 1, options: [] }])).toEqual(['KITCHEN']);
  });

  it('pedido termina só quando todas as estações estão prontas', () => {
    expect(productionDone([{ station: 'KITCHEN', readyAt: null }, { station: 'BAR', readyAt: new Date() }])).toBe(false);
    expect(productionDone([{ station: 'KITCHEN', readyAt: new Date() }, { station: 'BAR', readyAt: new Date() }])).toBe(true);
    expect(productionDone([])).toBe(false);
  });

  it('situação da impressora pela última tela ligada', () => {
    const now = Date.parse('2026-12-09T20:00:00Z');
    expect(printerStatus('MONITOR', null, now)).toBe('OFF');
    expect(printerStatus('PRINTER', null, now)).toBe('MISSING');
    expect(printerStatus('BOTH', '2026-12-09T19:59:00Z', now)).toBe('ONLINE');
    expect(printerStatus('BOTH', '2026-12-09T19:50:00Z', now)).toBe('OFFLINE');
    expect(ticketLate('2026-12-09T19:58:00Z', null, now)).toBe(true);
    expect(ticketLate('2026-12-09T19:58:00Z', '2026-12-09T19:58:10Z', now)).toBe(false);
  });
});
