import { brlInWords, numberInWords } from './extenso';

describe('valor por extenso (recibos)', () => {
  it.each([
    [1, 'um'],
    [15, 'quinze'],
    [21, 'vinte e um'],
    [100, 'cem'],
    [101, 'cento e um'],
    [345, 'trezentos e quarenta e cinco'],
    [1000, 'mil'],
    [1500, 'mil e quinhentos'],
    [2100, 'dois mil e cem'],
    [2310, 'dois mil, trezentos e dez'],
    [2005, 'dois mil e cinco'],
    [1_000_000, 'um milhão'],
    [2_500_000, 'dois milhões e quinhentos mil'],
  ])('%d = %s', (n, txt) => expect(numberInWords(n)).toBe(txt));

  it('reais e centavos', () => {
    expect(brlInWords(250_000)).toBe('dois mil e quinhentos reais');
    expect(brlInWords(250_010)).toBe('dois mil e quinhentos reais e dez centavos');
    expect(brlInWords(100)).toBe('um real');
    expect(brlInWords(1)).toBe('um centavo');
    expect(brlInWords(100_000_000)).toBe('um milhão de reais');
    expect(brlInWords(0)).toBe('zero real');
  });
});
