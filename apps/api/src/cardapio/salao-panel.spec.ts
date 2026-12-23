import { elapsedLabel, matchesFilter, needsAction, salaoSummary, SALAO_STALE_HOURS, sortTables, tableRemainingCents, tableSignals, tableState, type SalaoTable } from '@delivery360/shared';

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
    expect(tableSignals(t, T0)).toEqual([]);
    expect(tableRemainingCents(t)).toBe(0);
    expect(matchesFilter(t, 'free', T0)).toBe(true);
    expect(needsAction(t, T0)).toBe(false);
  });

  it('rodada na cozinha só informa; "pronto" só depois que a cozinha marca pronto', () => {
    const cozinha = mesa('Mesa 2', { kitchenCount: 2 });
    expect(tableSignals(cozinha, T0).map((s) => [s.kind, s.label])).toEqual([['KITCHEN', 'Na cozinha · 2 rodadas']]);
    expect(needsAction(cozinha, T0)).toBe(false);
    const pronto = mesa('Mesa 3', { readyCount: 1, readySince: at(5), kitchenCount: 1 });
    expect(tableSignals(pronto, T0).map((s) => s.kind)).toEqual(['READY', 'KITCHEN']);
    expect(needsAction(pronto, T0)).toBe(true);
  });

  it('pagamento parcial baixa o saldo; quitada vira "liberar mesa" e continua em atendimento', () => {
    expect(tableRemainingCents(mesa('a', { paidCents: 400 }))).toBe(700);
    const paga = mesa('b', { paidCents: 1100, lastPaymentAt: at(30) });
    expect(tableSignals(paga, T0)).toEqual([{ kind: 'PAID', label: 'Paga · liberar mesa', icon: '✅', since: at(30) }]);
    expect(matchesFilter(paga, 'busy', T0)).toBe(true);
    expect(tableSignals(mesa('c', { subtotalCents: 0, totalCents: 0, rounds: 0 }), T0)[0].label).toBe('Sem consumo · liberar mesa');
  });

  it('prioridade: pronto → paga → atendimento → livre; empate = quem espera há mais tempo', () => {
    const list = [
      mesa('Mesa 10'),
      mesa('Mesa 9', {}),
      mesa('Mesa 8', { paidCents: 1100, lastPaymentAt: at(1) }),
      mesa('Mesa 7', { readyCount: 1, readySince: at(4) }),
      mesa('Mesa 6', { readyCount: 1, readySince: at(2) }),
    ];
    expect(sortTables(list, 'priority', T0).map((t) => t.name)).toEqual(['Mesa 6', 'Mesa 7', 'Mesa 8', 'Mesa 9', 'Mesa 10']);
    expect(sortTables([mesa('Mesa 10'), mesa('Mesa 2')], 'number', T0).map((t) => t.name)).toEqual(['Mesa 2', 'Mesa 10']);
  });

  it('topo: ocupação, a receber e contadores sobre a mesma lista', () => {
    const s = salaoSummary([mesa('1'), mesa('2', { paidCents: 100 }), mesa('3', { readyCount: 1, readySince: at(0) }), { ...mesa('4', {}), active: false }], T0);
    expect(s).toMatchObject({ active: 3, busy: 2, toReceiveCents: 1000 + 1100, counts: { all: 3, free: 1, busy: 2, action: 1 } });
  });

  it('mesa esquecida: só a partir do limite, pede ação e vem antes das mesas em atendimento', () => {
    const limite = T0 + SALAO_STALE_HOURS * 3_600_000;
    const aberta = mesa('Mesa 1', {});
    expect(needsAction(aberta, limite - 1)).toBe(false);
    expect(tableSignals(aberta, limite).map((s) => [s.kind, s.since])).toEqual([['STALE', at(0)]]);
    expect(matchesFilter(aberta, 'action', limite)).toBe(true);
    // Paga pede só para liberar: um aviso basta.
    expect(tableSignals(mesa('Mesa 2', { paidCents: 1100, lastPaymentAt: at(1) }), limite).map((s) => s.kind)).toEqual(['PAID']);
    const lista = [mesa('Mesa 4'), mesa('Mesa 3', { openedAt: at(600) }), aberta, mesa('Mesa 5', { paidCents: 1100 })];
    expect(sortTables(lista, 'priority', limite).map((t) => t.name)).toEqual(['Mesa 5', 'Mesa 1', 'Mesa 3', 'Mesa 4']);
  });

  it('situação que dá a cor da mesa: prato pronto vence, depois paga', () => {
    expect(tableState(null)).toBe('free');
    expect(tableState({ ready: false, paidCents: 0, totalCents: 1100 })).toBe('busy');
    expect(tableState({ ready: false, paidCents: 1100, totalCents: 1100 })).toBe('paid');
    expect(tableState({ ready: true, paidCents: 1100, totalCents: 1100 })).toBe('ready');
  });

  it('tempo em minutos, horas ou dias pelo mesmo relógio', () => {
    expect(elapsedLabel(at(0), T0 + 20_000)).toBe('agora');
    expect(elapsedLabel(at(0), T0 + 43 * 60_000)).toBe('43 min');
    expect(elapsedLabel(at(0), T0 + 65 * 60_000)).toBe('1h05');
    expect(elapsedLabel(at(0), T0 + 1439 * 60_000)).toBe('23h59');
    expect(elapsedLabel(at(0), T0 + 1440 * 60_000)).toBe('1 dia');
    expect(elapsedLabel(at(0), T0 + (624 * 60 + 29) * 60_000)).toBe('26 dias');
  });
});
