import { localAt, localDay, storeTimezone, timezoneForCity, tzOffsetIso, ufOfCity } from '@delivery360/shared';
import { isStaleCash } from './sales-lock.service';

describe('fuso da loja pela cidade', () => {
  it('lê a UF no fim da cidade, em vários formatos', () => {
    expect(ufOfCity('Várzea Grande - MT')).toBe('MT');
    expect(ufOfCity('Cuiabá/MT')).toBe('MT');
    expect(ufOfCity('Campo Grande, ms')).toBe('MS');
    expect(ufOfCity('Cuiabá')).toBeNull();
    expect(ufOfCity(null)).toBeNull();
  });

  it('escolhe o fuso pela UF; sem UF, Brasília', () => {
    expect(timezoneForCity('Várzea Grande - MT')).toBe('America/Cuiaba');
    expect(timezoneForCity('Campo Grande - MS')).toBe('America/Campo_Grande');
    expect(timezoneForCity('Rio Branco - AC')).toBe('America/Rio_Branco');
    expect(timezoneForCity('Tabatinga - AM')).toBe('America/Rio_Branco');
    expect(timezoneForCity('Manaus - AM')).toBe('America/Manaus');
    expect(timezoneForCity('Campinas - SP')).toBe('America/Sao_Paulo');
    expect(timezoneForCity('Belém - PA')).toBe('America/Sao_Paulo');
    expect(timezoneForCity('')).toBe('America/Sao_Paulo');
  });

  it('o fuso escolhido à mão vence o da cidade; valor estranho é ignorado', () => {
    expect(storeTimezone({ timezone: 'America/Sao_Paulo', city: 'Cuiabá - MT' })).toBe('America/Sao_Paulo');
    expect(storeTimezone({ timezone: null, city: 'Cuiabá - MT' })).toBe('America/Cuiaba');
    expect(storeTimezone({ timezone: 'Europe/Lisbon', city: 'Cuiabá - MT' })).toBe('America/Cuiaba');
  });

  it('dia e hora locais com o deslocamento do fuso', () => {
    // 23:30 em Cuiabá = 00:30 em Brasília do dia seguinte.
    const t = new Date('2026-12-18T03:30:00Z');
    expect(localDay(t, 'America/Cuiaba')).toBe('2026-12-17');
    expect(localDay(t, 'America/Sao_Paulo')).toBe('2026-12-18');
    expect(localAt('2026-12-17', 18 * 60, 'America/Cuiaba').toISOString()).toBe('2026-12-17T22:00:00.000Z');
    expect(tzOffsetIso('America/Cuiaba')).toBe('-04:00');
    expect(tzOffsetIso('America/Noronha')).toBe('-02:00');
  });
});

describe('caixa de outro dia (trava a venda)', () => {
  const tz = 'America/Cuiaba'; // UTC-4
  const at = (day: number, hhmm: string) => new Date(`2026-12-${day}T${hhmm}:00-04:00`);

  it('o turno que passa da meia-noite segue vendendo até as 6h da loja', () => {
    expect(isStaleCash(at(17, '18:00'), tz, at(17, '23:59'))).toBe(false);
    expect(isStaleCash(at(17, '18:00'), tz, at(18, '02:30'))).toBe(false);
    expect(isStaleCash(at(17, '18:00'), tz, at(18, '05:59'))).toBe(false);
    expect(isStaleCash(at(17, '18:00'), tz, at(18, '06:00'))).toBe(true);
  });

  it('caixa aberto hoje cedo não trava às 6h', () => {
    expect(isStaleCash(at(18, '05:00'), tz, at(18, '08:00'))).toBe(false);
    expect(isStaleCash(at(18, '00:30'), tz, at(18, '12:00'))).toBe(false);
  });

  it('esquecido há dois dias trava mesmo de madrugada', () => {
    expect(isStaleCash(at(16, '18:00'), tz, at(18, '02:00'))).toBe(true);
  });

  it('conta no fuso da loja', () => {
    const now = new Date('2026-12-18T09:30:00Z'); // 5h30 em Cuiabá, 6h30 em Brasília
    expect(isStaleCash(at(17, '18:00'), tz, now)).toBe(false);
    expect(isStaleCash(at(17, '18:00'), 'America/Sao_Paulo', now)).toBe(true);
  });
});
