import {
  businessDays, commissionBase, commissionDelta, commissionRowStatus, cumulativeCommission, eligibleShare, goalProgress, monthOf, monthRange,
  parsePercentBps, qualifiedVisits, rampPct, rateBps, resolveCommissionRate, shiftMonth, suggestGoal,
} from '@delivery360/shared';

describe('comissão do vendedor: percentuais', () => {
  it('aceita 0 a 100 com até duas casas e guarda em pontos-base', () => {
    expect(parsePercentBps('10')).toEqual({ ok: true, bps: 1000 });
    expect(parsePercentBps('7,5')).toEqual({ ok: true, bps: 750 });
    expect(parsePercentBps('12.25%')).toEqual({ ok: true, bps: 1225 });
    expect(parsePercentBps('0')).toEqual({ ok: true, bps: 0 });
    expect(parsePercentBps('')).toEqual({ ok: true, bps: null });
    expect(parsePercentBps('100')).toEqual({ ok: true, bps: 10_000 });
    expect(parsePercentBps('100,01').ok).toBe(false);
    expect(parsePercentBps('1,234').ok).toBe(false);
    expect(parsePercentBps('-1').ok).toBe(false);
  });

  it('precedência: vendedor → plano → geral; 0% é regra, vazio herda', () => {
    expect(resolveCommissionRate({ sellerPlanBps: 1500, planBps: 1000, defaultBps: 500 })).toEqual({ bps: 1500, source: 'SELLER_PLAN' });
    expect(resolveCommissionRate({ sellerPlanBps: 0, planBps: 1000, defaultBps: 500 })).toEqual({ bps: 0, source: 'SELLER_PLAN' });
    expect(resolveCommissionRate({ sellerPlanBps: null, planBps: 1000, defaultBps: 500 })).toEqual({ bps: 1000, source: 'COMMERCIAL_PLAN' });
    expect(resolveCommissionRate({ planBps: 0, defaultBps: 500 })).toEqual({ bps: 0, source: 'COMMERCIAL_PLAN' });
    // Plano novo (sem linha de plano) usa o geral.
    expect(resolveCommissionRate({ defaultBps: 500 })).toEqual({ bps: 500, source: 'COMMERCIAL_DEFAULT' });
    expect(resolveCommissionRate({ defaultBps: 0 })).toEqual({ bps: 0, source: 'COMMERCIAL_DEFAULT' });
    expect(resolveCommissionRate({})).toEqual({ bps: null, source: 'NONE' });
  });
});

describe('comissão do vendedor: base e apuração', () => {
  it('mensal: 1ª mensalidade após desconto, sem implantação', () => {
    const b = commissionBase({ billingMode: 'MONTHLY', monthlyCents: 50_000, discountMonthlyCents: 5_000, annualTotalCents: 0, setupCents: 30_000, discountSetupCents: 10_000 });
    expect(b).toEqual({ baseCents: 45_000, setupNetCents: 20_000, chargeTotalCents: 65_000 });
    // Exemplo do spec: 10% sobre R$ 450,00 = R$ 45,00.
    expect(cumulativeCommission(1000, b.baseCents)).toBe(4_500);
  });

  it('anual à vista: total anual após desconto', () => {
    const b = commissionBase({ billingMode: 'ANNUAL', monthlyCents: 50_000, discountMonthlyCents: 0, annualTotalCents: 390_000, setupCents: 0, discountSetupCents: 0 });
    expect(b.baseCents).toBe(390_000);
    expect(eligibleShare(390_000, b.baseCents, b.chargeTotalCents)).toBe(390_000);
  });

  it('parte elegível é proporcional e nunca passa da base', () => {
    expect(eligibleShare(65_000, 45_000, 65_000)).toBe(45_000);
    expect(eligibleShare(32_500, 45_000, 65_000)).toBe(22_500);
    expect(eligibleShare(99_999, 45_000, 65_000)).toBe(45_000);
    expect(eligibleShare(0, 45_000, 65_000)).toBe(0);
  });

  it('pagamento parcial: lança só o incremento e o total fecha com o arredondamento do acumulado', () => {
    const base = 10_001;
    let posted = 0;
    let received = 0;
    for (const part of [3_333, 3_333, 3_335]) {
      received += part;
      const d = commissionDelta({ rateBps: 333, receivedEligibleCents: received, reversedEligibleCents: 0, postedCents: posted, baseCents: base });
      posted += d;
    }
    expect(posted).toBe(Math.round((10_001 * 333) / 10_000));
  });

  it('webhook repetido não lança de novo; estorno lança a diferença negativa proporcional', () => {
    const first = commissionDelta({ rateBps: 1000, receivedEligibleCents: 45_000, reversedEligibleCents: 0, postedCents: 0, baseCents: 45_000 });
    expect(first).toBe(4_500);
    expect(commissionDelta({ rateBps: 1000, receivedEligibleCents: 45_000, reversedEligibleCents: 0, postedCents: 4_500, baseCents: 45_000 })).toBe(0);
    expect(commissionDelta({ rateBps: 1000, receivedEligibleCents: 45_000, reversedEligibleCents: 22_500, postedCents: 4_500, baseCents: 45_000 })).toBe(-2_250);
    expect(commissionDelta({ rateBps: 1000, receivedEligibleCents: 45_000, reversedEligibleCents: 45_000, postedCents: 2_250, baseCents: 45_000 })).toBe(-2_250);
  });

  it('sem regra (NONE) não lança valor; situação do extrato', () => {
    expect(commissionDelta({ rateBps: null, receivedEligibleCents: 45_000, reversedEligibleCents: 0, postedCents: 0, baseCents: 45_000 })).toBe(0);
    expect(commissionRowStatus({ rateSource: 'NONE', receivedEligibleCents: 0, reversedEligibleCents: 0, entries: [] }).code).toBe('REVIEW');
    expect(commissionRowStatus({ rateSource: 'COMMERCIAL_DEFAULT', receivedEligibleCents: 0, reversedEligibleCents: 0, entries: [] }).code).toBe('FORECAST');
    expect(commissionRowStatus({ rateSource: 'COMMERCIAL_DEFAULT', receivedEligibleCents: 1, reversedEligibleCents: 0, entries: [{ amountCents: 1, status: 'AVAILABLE' }] }).code).toBe('AVAILABLE');
    expect(commissionRowStatus({ rateSource: 'COMMERCIAL_DEFAULT', receivedEligibleCents: 1, reversedEligibleCents: 1, entries: [{ amountCents: 1, status: 'PAID' }] }).code).toBe('REVERSED');
  });
});

describe('metas: competência no fuso comercial', () => {
  it('virada do mês em Cuiabá (UTC−4)', () => {
    // 01/01/2027 02:00 UTC = 31/12/2026 22:00 em Cuiabá.
    expect(monthOf(new Date('2027-01-01T02:00:00Z'))).toBe('2026-12');
    expect(monthOf(new Date('2027-01-01T04:00:00Z'))).toBe('2027-01');
    const r = monthRange('2026-12');
    expect(r.from.toISOString()).toBe('2026-12-01T04:00:00.000Z');
    expect(r.to.toISOString()).toBe('2027-01-01T04:00:00.000Z');
    expect(shiftMonth('2027-01', -1)).toBe('2026-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
  });

  it('dias úteis e ritmo esperado', () => {
    const d = businessDays('2026-12', new Date('2026-12-21T15:00:00Z'));
    expect(d).toEqual({ total: 23, elapsed: 15 });
    expect(goalProgress(5, 23, d)).toMatchObject({ pct: 21.7, missing: 18, expected: 15, onPace: false });
    expect(goalProgress(5, null, d)).toMatchObject({ goal: null, pct: null });
    expect(businessDays('2026-11', new Date('2026-12-21T15:00:00Z')).elapsed).toBe(21);
  });
});

describe('metas: visitas qualificadas', () => {
  const range = monthRange('2026-12');
  it('exclui agendada, fechado, ausente e sem lead; uma por lead por dia; retornos separados', () => {
    const v = (leadId: string | null, iso: string, result = 'DEMO_DONE') => ({ leadId, visitedAt: new Date(iso), result });
    const r = qualifiedVisits([
      v('a', '2026-11-20T15:00:00Z'), // mês anterior: faz da próxima um retorno
      v('a', '2026-12-02T15:00:00Z'),
      v('b', '2026-12-03T13:00:00Z'),
      v('b', '2026-12-03T20:00:00Z'), // mesmo dia: duplicada
      v('c', '2026-12-04T13:00:00Z', 'SCHEDULED'),
      v('d', '2026-12-04T13:00:00Z', 'OWNER_ABSENT'),
      v(null, '2026-12-05T13:00:00Z'),
      v('b', '2026-12-10T13:00:00Z', 'RETURN_SCHEDULED'), // retorno
    ], range);
    expect(r).toEqual({ qualified: 3, returns: 2, uniqueLeads: 2, total: 7 });
  });
});

describe('metas: sugestão', () => {
  it('exemplo do spec: 8 contratos, 20% e R$ 600 → 40 visitas e R$ 4.800', () => {
    expect(suggestGoal({ fullContracts: 8, conversionBps: 2000, avgTicketCents: 60_000 })).toEqual({ contracts: 8, qualifiedVisits: 40, revenueCents: 480_000 });
  });
  it('rampa do vendedor novo e conversão indisponível', () => {
    expect(rampPct(0)).toBe(50);
    expect(rampPct(1)).toBe(75);
    expect(rampPct(5)).toBe(100);
    expect(suggestGoal({ fullContracts: 8, conversionBps: null, avgTicketCents: null, rampPct: 50 })).toEqual({ contracts: 4, qualifiedVisits: null, revenueCents: null });
    expect(rateBps(1, 0)).toBeNull();
    expect(rateBps(2, 10)).toBe(2000);
  });
});
