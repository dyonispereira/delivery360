import { localAt, localDay, storeTimezone, timezoneForCity, tzOffsetIso, ufOfCity } from '@delivery360/shared';
import { isStaleCash } from './pdv.service';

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

describe('caixa que passou da meia-noite', () => {
  it('é só aviso, contado no fuso da loja', () => {
    const opened = new Date('2026-12-17T22:00:00Z'); // 18h em Cuiabá
    const now = new Date('2026-12-18T03:30:00Z'); // 23:30 em Cuiabá, 00:30 em Brasília
    expect(isStaleCash(opened, 'America/Cuiaba', now)).toBe(false);
    expect(isStaleCash(opened, 'America/Sao_Paulo', now)).toBe(true);
  });
});
