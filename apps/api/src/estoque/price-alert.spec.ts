import { itemIncreases, productImpacts, roundUpTo90 } from '@delivery360/shared';

describe('alerta de preço do insumo', () => {
  it('avisa só o que subiu 5% ou mais e tinha custo antes', () => {
    const r = itemIncreases([
      { itemId: 'a', name: 'Queijo', unit: 'KG', beforeCents: 4000, paidCents: 4800 }, // +20%
      { itemId: 'b', name: 'Tomate', unit: 'KG', beforeCents: 1000, paidCents: 1040 }, // +4%
      { itemId: 'c', name: 'Bacon', unit: 'KG', beforeCents: 0, paidCents: 5000 }, // 1ª compra
      { itemId: 'd', name: 'Farinha', unit: 'KG', beforeCents: 500, paidCents: 450 }, // caiu
      { itemId: 'e', name: 'Calabresa', unit: 'KG', beforeCents: 3000, paidCents: 3300 }, // +10%
    ]);
    expect(r.map((i) => [i.name, i.upBps])).toEqual([
      ['Queijo', 2000],
      ['Calabresa', 1000],
    ]);
  });

  it('arredonda para cima em ,90', () => {
    expect(roundUpTo90(3412)).toBe(3490);
    expect(roundUpTo90(3490)).toBe(3490);
    expect(roundUpTo90(3495)).toBe(3590);
  });

  it('mostra a margem de antes e depois e sugere o preço que devolve a margem', () => {
    const [p] = productImpacts([{ id: 'p', name: 'Pizza', priceCents: 5000, costBeforeCents: 1500, costAfterCents: 1800 }]);
    expect(p).toMatchObject({ marginBeforeBps: 7000, marginAfterBps: 6400 });
    // 18,00 ÷ 0,30 = 60,00 → R$ 60,90
    expect(p.suggestedPriceCents).toBe(6090);
  });

  it('ignora produto que não mudou e ordena por quem mais perdeu margem', () => {
    const r = productImpacts([
      { id: 'a', name: 'Igual', priceCents: 3000, costBeforeCents: 900, costAfterCents: 900 },
      { id: 'b', name: 'Pouco', priceCents: 3000, costBeforeCents: 900, costAfterCents: 950 },
      { id: 'c', name: 'Muito', priceCents: 3000, costBeforeCents: 900, costAfterCents: 1500 },
    ]);
    expect(r.map((p) => p.name)).toEqual(['Muito', 'Pouco']);
  });

  it('sem preço ou já no prejuízo não sugere preço', () => {
    const r = productImpacts([
      { id: 'a', name: 'Sem preço', priceCents: 0, costBeforeCents: 100, costAfterCents: 200 },
      { id: 'b', name: 'Prejuízo', priceCents: 1000, costBeforeCents: 1200, costAfterCents: 1400 },
    ]);
    expect(r.every((p) => p.suggestedPriceCents === null)).toBe(true);
  });
});
