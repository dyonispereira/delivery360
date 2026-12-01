import { cleanTiers, distanceMeters, feeForDistance, formatDistance, isGeoPoint, maxDeliveryKm } from '@delivery360/shared';

// Praça da República (Cuiabá) e um ponto ~1,1 km ao norte.
const loja = { lat: -15.5961, lng: -56.0967 };
const cliente = { lat: -15.5861, lng: -56.0967 };

describe('taxa por distância', () => {
  it('mede a distância em linha reta', () => {
    expect(distanceMeters(loja, loja)).toBe(0);
    const d = distanceMeters(loja, cliente);
    expect(d).toBeGreaterThan(1100);
    expect(d).toBeLessThan(1120);
  });

  it('limpa as faixas: ordena, tira inválidas e km repetido', () => {
    const tiers = cleanTiers([
      { upToKm: 5, feeCents: 800 },
      { upToKm: 2, feeCents: 500 },
      { upToKm: 0, feeCents: 100 },
      { upToKm: 5, feeCents: 999 },
      { upToKm: 3, feeCents: -1 },
      'lixo',
    ]);
    expect(tiers).toEqual([{ upToKm: 2, feeCents: 500 }, { upToKm: 5, feeCents: 800 }]);
    expect(maxDeliveryKm(tiers)).toBe(5);
    expect(cleanTiers(null)).toEqual([]);
  });

  it('acha a primeira faixa que cobre e recusa fora da área', () => {
    const tiers = [{ upToKm: 2, feeCents: 500 }, { upToKm: 5, feeCents: 800 }];
    expect(feeForDistance(tiers, 0)?.feeCents).toBe(500);
    expect(feeForDistance(tiers, 2000)?.feeCents).toBe(500);
    expect(feeForDistance(tiers, 2001)?.feeCents).toBe(800);
    expect(feeForDistance(tiers, 5000)?.feeCents).toBe(800);
    expect(feeForDistance(tiers, 5001)).toBeNull();
    expect(feeForDistance([], 10)).toBeNull();
  });

  it('confere o ponto e mostra a distância para o cliente', () => {
    expect(isGeoPoint(loja)).toBe(true);
    expect(isGeoPoint({ lat: 91, lng: 0 })).toBe(false);
    expect(isGeoPoint({ lat: undefined, lng: 1 })).toBe(false);
    expect(formatDistance(830)).toBe('830 m');
    expect(formatDistance(2440)).toBe('2,4 km');
  });
});
