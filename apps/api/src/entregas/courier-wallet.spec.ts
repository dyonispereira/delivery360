import { walletPeriod, walletRange, walletSum, type WalletDelivery } from '@delivery360/shared';

const d = (over: Partial<WalletDelivery> = {}): WalletDelivery => ({
  orderId: 'a', number: 1, zone: 'Centro', at: '2026-12-23T22:00:00.000Z', day: '2026-12-23', feeCents: 700, bonusCents: 0, feeState: 'OPEN',
  tipPixCents: 0, tipPixPaid: false, tipCashCents: 0, paidInCash: false, byStore: false, ...over,
});

describe('carteira do motoboy', () => {
  it('soma entregas e gorjetas e separa o que falta receber', () => {
    const s = walletSum([
      d({ feeCents: 1000, bonusCents: 300 }),
      d({ tipPixCents: 500 }),
      d({ feeState: 'PAID', tipPixCents: 400, tipPixPaid: true }),
      d({ feeState: 'OUTSIDE', tipCashCents: 520 }),
    ]);
    expect(s).toEqual({ deliveries: 4, feesCents: 3100, tipsPixCents: 900, tipsPixCount: 2, tipsCashCents: 520, tipsCashCount: 1, totalCents: 4520, openCents: 2200, outsideCents: 700 });
  });

  it('gorjeta em dinheiro nunca entra no que a loja deve', () => {
    expect(walletSum([d({ feeState: 'PAID', tipCashCents: 1000 })])).toMatchObject({ totalCents: 1700, openCents: 0 });
  });

  it('semana de segunda a domingo e mês inteiro', () => {
    expect(walletRange('semana', '2026-12-23')).toEqual({ from: '2026-12-21', to: '2026-12-27' });
    expect(walletRange('semana', '2026-12-21').from).toBe('2026-12-21');
    expect(walletRange('semana', '2026-12-27').from).toBe('2026-12-21');
    expect(walletRange('semana', '2027-01-01')).toEqual({ from: '2026-12-28', to: '2027-01-03' });
    expect(walletRange('mes', '2028-02-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(walletRange('dia', '2026-12-23')).toEqual({ from: '2026-12-23', to: '2026-12-23' });
  });

  it('período traz todos os dias e só o que é dele', () => {
    const w = walletPeriod('semana', '2026-12-23', [d(), d({ day: '2026-12-21', feeCents: 900 }), d({ day: '2026-12-20' })]);
    expect(w.days).toHaveLength(7);
    expect(w.days.map((x) => x.totalCents)).toEqual([900, 0, 700, 0, 0, 0, 0]);
    expect(w).toMatchObject({ deliveries: 2, totalCents: 1600 });
  });
});
