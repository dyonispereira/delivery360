import { isDay } from './day';

describe('dia do calendário', () => {
  it('aceita só data que existe', () => {
    expect(['2026-12-23', '2028-02-29'].every(isDay)).toBe(true);
    for (const v of ['2026-99-99', '2026-02-29', '2026-1-1', 'abc', '', null, undefined]) expect(isDay(v)).toBe(false);
  });
});
