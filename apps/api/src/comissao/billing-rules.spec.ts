import { monthlyFeeCents, closedMonths, billingStartDay, blockedByOverdue, canClose, daysInMonth, daysLate, dueDay, monthRange, planFeeCents, previousMonth } from './billing-rules';

const at = (iso: string) => new Date(iso);

describe('fatura mensal da comissão', () => {
  it('mês em Brasília (UTC−3)', () => {
    expect(monthRange('2026-11')).toEqual({ gte: at('2026-11-01T03:00:00Z'), lt: at('2026-12-01T03:00:00Z') });
    expect(monthRange('2026-12').lt).toEqual(at('2027-01-01T03:00:00Z'));
  });

  it('mês anterior e só fecha mês que acabou', () => {
    expect(previousMonth(at('2026-12-01T02:59:00Z'))).toBe('2026-10'); // ainda 30/11 em Brasília
    expect(previousMonth(at('2027-01-05T12:00:00Z'))).toBe('2026-12');
    expect(canClose('2026-11', at('2026-12-01T03:00:00Z'))).toBe(true);
    expect(canClose('2026-11', at('2026-11-30T23:00:00Z'))).toBe(false);
    expect(canClose('2026-13', at('2027-05-01T12:00:00Z'))).toBe(false);
  });

  it('vencimento e atraso', () => {
    const now = at('2026-12-01T12:00:00Z');
    expect(dueDay(5, now)).toBe('2026-12-06');
    expect(daysLate({ status: 'OPEN', dueDate: '2026-11-25' }, now)).toBe(6);
    expect(daysLate({ status: 'OPEN', dueDate: at('2026-12-06T00:00:00Z') }, now)).toBe(0);
    expect(daysLate({ status: 'PAID', dueDate: '2026-11-01' }, now)).toBe(0);
  });

  it('bloqueio só quando ligado e passado o prazo', () => {
    const now = at('2026-12-20T12:00:00Z');
    const inv = [{ status: 'OPEN', dueDate: '2026-12-06' }]; // 14 dias
    expect(blockedByOverdue(inv, { blockOnOverdue: false, blockAfterDays: 10 }, now)).toBe(false);
    expect(blockedByOverdue(inv, { blockOnOverdue: true, blockAfterDays: 10 }, now)).toBe(true);
    expect(blockedByOverdue(inv, { blockOnOverdue: true, blockAfterDays: 20 }, now)).toBe(false);
  });
});

describe('mensalidade do plano na fatura', () => {
  it('teste grátis conta do dia do cadastro em Brasília', () => {
    expect(billingStartDay(at('2026-11-10T12:00:00Z'), 7)).toBe('2026-11-17');
    expect(billingStartDay(at('2026-11-01T02:00:00Z'), 7)).toBe('2026-11-07'); // ainda 31/10 em Brasília
    expect(billingStartDay(at('2026-11-10T12:00:00Z'), 0)).toBe('2026-11-10');
  });

  it('mês cheio, proporcional ou zero', () => {
    expect(daysInMonth('2026-02')).toBe(28);
    expect(planFeeCents(48900, '2026-11', '2026-10-20')).toBe(48900);
    expect(planFeeCents(48900, '2026-11', '2026-11-01')).toBe(48900);
    expect(planFeeCents(30000, '2026-11', '2026-11-16')).toBe(15000); // 15 de 30 dias
    expect(planFeeCents(48900, '2026-11', '2026-12-02')).toBe(0); // ainda em teste
    expect(planFeeCents(0, '2026-11', '2026-10-01')).toBe(0);
  });
});

describe('preço do pacote (plano + módulos avulsos)', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { packagePrice, planSavingsCents } = require('@delivery360/shared');
  const cardapio = { code: 'cardapio', name: 'Cardápio e pedidos', monthlyCents: 14900 };
  const entregas = { code: 'entregas', name: 'Entregas', monthlyCents: 5900 };
  const redes = { code: 'redes', name: 'Redes sociais', monthlyCents: 149000 };
  const plan = { name: 'Cardápio Digital', monthlyCents: 14900, modules: ['cardapio'] };

  it('plano + módulos fora do plano', () => {
    expect(packagePrice(plan, [cardapio, redes])).toMatchObject({ monthlyCents: 163900, label: 'Cardápio Digital + Redes sociais' });
    expect(packagePrice(plan, [cardapio])).toMatchObject({ monthlyCents: 14900, label: 'Cardápio Digital' });
  });

  it('sem plano soma os módulos ligados', () => {
    expect(packagePrice(null, [cardapio, entregas])).toMatchObject({ monthlyCents: 20800, label: 'Cardápio e pedidos + Entregas' });
    expect(packagePrice(null, [])).toMatchObject({ monthlyCents: 0, label: '' });
  });

  it('economia do plano em relação aos avulsos', () => {
    expect(planSavingsCents({ name: 'X', monthlyCents: 18000, modules: ['cardapio', 'entregas'] }, [cardapio, entregas, redes])).toBe(2800);
    expect(planSavingsCents(plan, [cardapio])).toBe(0);
  });
});

describe('mensalidade do mês (plano + módulos − desconto)', () => {
  const base = { month: '2026-11', startDay: '2026-10-01', planCents: 30_000, extras: [] };

  it('módulo ligado no meio do mês paga só os dias em que ficou ligado', () => {
    expect(monthlyFeeCents({ ...base, extras: [{ monthlyCents: 15_000, fromDay: '2026-11-16' }] })).toBe(37_500);
    expect(monthlyFeeCents({ ...base, extras: [{ monthlyCents: 15_000, fromDay: '2026-12-02' }] })).toBe(30_000); // ligado depois
  });

  it('desconto do contrato sai de toda mensalidade e nunca deixa negativa', () => {
    expect(monthlyFeeCents({ ...base, discountCents: 4_000 })).toBe(26_000);
    expect(monthlyFeeCents({ ...base, startDay: '2026-11-16', discountCents: 4_000 })).toBe(13_000);
    expect(monthlyFeeCents({ ...base, discountCents: 90_000 })).toBe(0);
  });

  const annual = { startDay: '2027-11-30', planCents: 14_900, extras: [], prepaid: { fromDay: '2026-11-30', untilDay: '2027-11-30' } };

  it('anual à vista: não cobra o pacote pago durante os 12 meses; volta proporcional no mês em que vence', () => {
    for (const month of ['2026-11', '2026-12', '2027-06', '2027-10']) expect(monthlyFeeCents({ ...annual, month })).toBe(0);
    expect(monthlyFeeCents({ ...annual, month: '2027-11' })).toBe(Math.round(14_900 / 30)); // só o dia 30
    expect(monthlyFeeCents({ ...annual, month: '2027-12' })).toBe(14_900);
  });

  it('anual à vista: módulo de fora do que foi pago entra na fatura; o pago não', () => {
    expect(monthlyFeeCents({ ...annual, month: '2027-01', extras: [{ monthlyCents: 9_900, fromDay: '2026-12-10' }] })).toBe(9_900);
    expect(monthlyFeeCents({ ...annual, month: '2027-01', extras: [{ monthlyCents: 9_900, fromDay: '2026-11-30', covered: true }] })).toBe(0);
    expect(monthlyFeeCents({ ...annual, month: '2027-12', extras: [{ monthlyCents: 9_900, fromDay: '2026-11-30', covered: true }] })).toBe(24_800);
  });

  it('anual à vista: plano mais caro no meio do período cobra a diferença a partir da troca', () => {
    const up = { ...annual, planCents: 44_900, prepaid: { ...annual.prepaid, upgrade: { monthlyCents: 30_000, fromDay: '2027-04-16' } } };
    expect(monthlyFeeCents({ ...up, month: '2027-03' })).toBe(0);
    expect(monthlyFeeCents({ ...up, month: '2027-04' })).toBe(15_000);
    expect(monthlyFeeCents({ ...up, month: '2027-05' })).toBe(30_000);
    expect(monthlyFeeCents({ ...up, month: '2027-12' })).toBe(44_900);
  });

  it('meses encerrados atravessam o ano', () => {
    expect(closedMonths(3, at('2027-02-10T12:00:00Z'))).toEqual(['2027-01', '2026-12', '2026-11']);
  });
});
