import { parseBRL } from '@delivery360/shared';

describe('parseBRL (valor digitado em reais -> centavos)', () => {
  it('aceita vírgula ou ponto como decimal', () => {
    expect(parseBRL('12,50')).toBe(1250);
    expect(parseBRL('12.50')).toBe(1250);
    expect(parseBRL('10.5')).toBe(1050);
    expect(parseBRL('12')).toBe(1200);
    expect(parseBRL('R$ 0,99')).toBe(99);
  });

  it('ponto de milhar sem vírgula (jeito brasileiro) não vira decimal', () => {
    expect(parseBRL('1.000')).toBe(100_000);
    expect(parseBRL('1.200')).toBe(120_000);
    expect(parseBRL('12.345.678')).toBe(1_234_567_800);
  });

  it('milhar com vírgula de centavos', () => {
    expect(parseBRL('1.250,50')).toBe(125_050);
    expect(parseBRL('R$ 2.000,00')).toBe(200_000);
  });

  it('inválido ou negativo vira null', () => {
    expect(parseBRL('')).toBeNull();
    expect(parseBRL('abc')).toBeNull();
    expect(parseBRL('-5')).toBeNull();
  });
});
