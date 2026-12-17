import { closeNowUntil, cleanExceptions, cleanIntervals, openState, type HoursRules } from './opening-hours';

// 2026-12-18 é sexta-feira. Horários de Brasília (−03:00).
const br = (s: string) => new Date(`${s}-03:00`);
const rules = (over: Partial<HoursRules> = {}): HoursRules => ({
  isOpen: false,
  hoursEnabled: true,
  openingHours: [
    { weekday: 5, opens: '11:00', closes: '14:00' },
    { weekday: 5, opens: '18:00', closes: '02:00' },
    { weekday: 6, opens: '18:00', closes: '23:00' },
  ],
  hoursExceptions: [],
  closedUntil: null,
  ...over,
});

describe('horário de funcionamento', () => {
  it('sem horário automático vale o botão', () => {
    expect(openState({ ...rules(), hoursEnabled: false, isOpen: true }, br('2026-12-18T09:00:00')).open).toBe(true);
    expect(openState({ ...rules(), hoursEnabled: false, isOpen: false }, br('2026-12-18T12:00:00')).open).toBe(false);
  });

  it('abre e fecha pelos intervalos do dia, com dois turnos', () => {
    expect(openState(rules(), br('2026-12-18T10:59:00'))).toMatchObject({ open: false, opensAt: br('2026-12-18T11:00:00').toISOString() });
    expect(openState(rules(), br('2026-12-18T12:00:00'))).toMatchObject({ open: true, closesAt: br('2026-12-18T14:00:00').toISOString() });
    expect(openState(rules(), br('2026-12-18T15:00:00'))).toMatchObject({ open: false, opensAt: br('2026-12-18T18:00:00').toISOString() });
  });

  it('turno que passa da meia-noite continua aberto na madrugada do dia seguinte', () => {
    expect(openState(rules(), br('2026-12-19T01:30:00'))).toMatchObject({ open: true, closesAt: br('2026-12-19T02:00:00').toISOString() });
    expect(openState(rules(), br('2026-12-19T02:00:00'))).toMatchObject({ open: false, opensAt: br('2026-12-19T18:00:00').toISOString() });
  });

  it('exceção por data: feriado fechado ou horário especial', () => {
    const closed = rules({ hoursExceptions: [{ date: '2026-12-25', closed: true }] });
    // 25/12/2026 é sexta: fechado o dia todo; próxima abertura é sábado 18h
    expect(openState(closed, br('2026-12-25T12:00:00'))).toMatchObject({ open: false, opensAt: br('2026-12-26T18:00:00').toISOString() });
    const special = rules({ hoursExceptions: [{ date: '2026-12-24', opens: '10:00', closes: '16:00' }] });
    expect(openState(special, br('2026-12-24T15:00:00')).open).toBe(true);
  });

  it('fechar agora: fechada até o fim do turno; depois volta sozinha', () => {
    const now = br('2026-12-18T12:00:00');
    const until = closeNowUntil(rules(), now)!;
    expect(until.toISOString()).toBe(br('2026-12-18T14:00:00').toISOString());
    expect(openState(rules({ closedUntil: until }), now)).toMatchObject({ open: false, closedEarly: true, opensAt: br('2026-12-18T18:00:00').toISOString() });
    expect(openState(rules({ closedUntil: until }), br('2026-12-18T18:30:00')).open).toBe(true);
    expect(closeNowUntil(rules(), br('2026-12-18T15:00:00'))).toBeNull();
  });

  it('limpa a lista: horário inválido, dia fora de 0–6, repetido ou abre = fecha saem', () => {
    expect(cleanIntervals([{ weekday: 7, opens: '10:00', closes: '12:00' }, { weekday: 1, opens: '25:00', closes: '12:00' }, { weekday: 1, opens: '10:00', closes: '10:00' }, { weekday: 1, opens: '10:00', closes: '12:00' }, { weekday: 1, opens: '10:00', closes: '12:00' }])).toEqual([
      { weekday: 1, opens: '10:00', closes: '12:00' },
    ]);
    expect(cleanExceptions([{ date: 'x' }, { date: '2026-12-25', closed: true }, { date: '2026-12-31', opens: '10:00', closes: '15:00' }])).toHaveLength(2);
  });

  it('loja de Mato Grosso abre e fecha pela hora de Cuiabá (UTC−4)', () => {
    const mt = rules({ city: 'Várzea Grande - MT' });
    const cuiaba = (x: string) => new Date(`${x}-04:00`);
    // 18:00 em Brasília = 17:00 em Cuiabá: ainda fechada.
    expect(openState(mt, cuiaba('2026-12-18T17:00:00'))).toMatchObject({ open: false, opensAt: cuiaba('2026-12-18T18:00:00').toISOString() });
    expect(openState(mt, cuiaba('2026-12-18T18:00:00'))).toMatchObject({ open: true, closesAt: cuiaba('2026-12-19T02:00:00').toISOString() });
    // O fuso escolhido à mão vence a cidade.
    expect(openState({ ...mt, timezone: 'America/Sao_Paulo' }, br('2026-12-18T18:00:00')).open).toBe(true);
  });
});
