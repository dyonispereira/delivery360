import { digitalMenuStatus } from './digital-menu';

describe('digitalMenuStatus (botão do cardápio digital na Home)', () => {
  it('pausa manual fecha mesmo dentro do horário e com agendamento', () => {
    const s = digitalMenuStatus({ paused: true, hoursOpen: true });
    expect(s).toMatchObject({ state: 'PAUSED', open: false, paused: true });
  });

  it('sem pausa, dentro do horário: aberta', () => {
    expect(digitalMenuStatus({ paused: false, hoursOpen: true })).toMatchObject({ state: 'OPEN', open: true });
  });

  it('sem pausa, fora do horário com agendamento: só agendado', () => {
    const s = digitalMenuStatus({ paused: false, hoursOpen: false, opensAt: '2030-01-04T21:00:00.000Z' });
    expect(s.state).toBe('CLOSED_BY_HOURS');
    expect(s.open).toBe(false);
    expect(s.reason).toContain('18:00');
  });

  it('sem pausa, fora do horário e sem agendamento: fechada pelo horário', () => {
    expect(digitalMenuStatus({ paused: false, hoursOpen: false })).toMatchObject({ state: 'CLOSED_BY_HOURS', open: false });
  });
});
