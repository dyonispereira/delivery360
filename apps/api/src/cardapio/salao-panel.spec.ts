import { elapsedLabel, matchesFilter, needsAction, salaoSummary, sortTables, tableRemainingCents, tableSignals, type SalaoTable } from '@delivery360/shared';

const T0 = Date.parse('2026-12-13T20:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
type Tab = NonNullable<SalaoTable['tab']>;
const mesa = (name: string, tab: Partial<Tab> | null = null): SalaoTable => ({
  id: name,
  name,
  position: 0,
  active: true,
  capacity: null,
  tab: tab
    ? { id: `tab-${name}`, openedAt: at(0), people: null, subtotalCents: 1000, totalCents: 1100, paidCents: 0, rounds: 1, readyCount: 0, kitchenCount: 0, readySince: null, lastPaymentAt: null, waiterId: null, waiterName: null, ...tab }
    : null,
});

describe('painel do salão (regra pura)', () => {
  it('mesa livre não tem sinal nem saldo', () => {
    const t = mesa('Mesa 1');
    expect(tableSignals(t)).toEqual([]);
    expect(tableRemainingCents(t)).toBe(0);
    expect(matchesFilter(t, 'free')).toBe(true);
    expect(needsAction(t)).toBe(false);
  });

  it('rodada na cozinha só informa; "pronto" só depois que a cozinha marca pronto', () => {
    const cozinha = mesa('Mesa 2', { kitchenCount: 2 });
    expect(tableSignals(cozinha).map((s) => [s.kind, s.label])).toEqual([['KITCHEN', 'Na cozinha · 2 rodadas']]);
    expect(needsAction(cozinha)).toBe(false);
    const pronto = mesa('Mesa 3', { readyCount: 1, readySince: at(5), kitchenCount: 1 });
    expect(tableSignals(pronto).map((s) => s.kind)).toEqual(['READY', 'KITCHEN']);
    expect(needsAction(pronto)).toBe(true);
  });

  it('pagamento parcial baixa o saldo; quitada vira "liberar mesa" e continua em atendimento', () => {
    expect(tableRemainingCents(mesa('a', { paidCents: 400 }))).toBe(700);
    const paga = mesa('b', { paidCents: 1100, lastPaymentAt: at(30) });
    expect(tableSignals(paga)).toEqual([{ kind: 'PAID', label: 'Paga · liberar mesa', icon: '✅', since: at(30) }]);
    expect(matchesFilter(paga, 'busy')).toBe(true);
    expect(tableSignals(mesa('c', { subtotalCents: 0, totalCents: 0, rounds: 0 }))[0].label).toBe('Sem consumo · liberar mesa');
  });

  it('prioridade: pronto → paga → atendimento → livre; empate = quem espera há mais tempo', () => {
    const list = [
      mesa('Mesa 10'),
      mesa('Mesa 9', {}),
      mesa('Mesa 8', { paidCents: 1100, lastPaymentAt: at(1) }),
      mesa('Mesa 7', { readyCount: 1, readySince: at(4) }),
      mesa('Mesa 6', { readyCount: 1, readySince: at(2) }),
    ];
    expect(sortTables(list, 'priority').map((t) => t.name)).toEqual(['Mesa 6', 'Mesa 7', 'Mesa 8', 'Mesa 9', 'Mesa 10']);
    expect(sortTables([mesa('Mesa 10'), mesa('Mesa 2')], 'number').map((t) => t.name)).toEqual(['Mesa 2', 'Mesa 10']);
  });

  it('topo: ocupação, a receber e contadores sobre a mesma lista', () => {
    const s = salaoSummary([mesa('1'), mesa('2', { paidCents: 100 }), mesa('3', { readyCount: 1, readySince: at(0) }), { ...mesa('4', {}), active: false }]);
    expect(s).toMatchObject({ active: 3, busy: 2, toReceiveCents: 1000 + 1100, counts: { all: 3, free: 1, busy: 2, action: 1 } });
  });

  it('tempo em minutos ou horas pelo mesmo relógio', () => {
    expect(elapsedLabel(at(0), T0 + 20_000)).toBe('agora');
    expect(elapsedLabel(at(0), T0 + 43 * 60_000)).toBe('43 min');
    expect(elapsedLabel(at(0), T0 + 65 * 60_000)).toBe('1h05');
  });
});
