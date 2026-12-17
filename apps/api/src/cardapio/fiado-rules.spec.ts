import { addDaysToDay, allocateFiadoPayment, checkFiadoLimit, FiadoError, fiadoBalance } from '@delivery360/shared';

const charges = [
  { id: 'b', amountCents: 3000, paidCents: 0, dueDate: '2026-12-30' },
  { id: 'a', amountCents: 2000, paidCents: 500, dueDate: '2026-12-10' },
  { id: 'c', amountCents: 1000, paidCents: 1000, dueDate: '2026-12-01' },
];

describe('fiado (regras)', () => {
  it('abate primeiro a dívida que vence antes, ignorando as quitadas', () => {
    expect(allocateFiadoPayment(charges, 2000)).toEqual([
      { chargeId: 'a', amountCents: 1500 },
      { chargeId: 'b', amountCents: 500 },
    ]);
    expect(allocateFiadoPayment(charges, 4500)).toEqual([
      { chargeId: 'a', amountCents: 1500 },
      { chargeId: 'b', amountCents: 3000 },
    ]);
  });

  it('não aceita valor zero nem acima do saldo', () => {
    expect(() => allocateFiadoPayment(charges, 0)).toThrow(FiadoError);
    expect(() => allocateFiadoPayment(charges, 4501)).toThrow(/saldo em aberto \(R\$ 45,00\)/);
  });

  it('saldo, vencido e próximo vencimento', () => {
    expect(fiadoBalance(charges, '2026-12-17')).toEqual({ openCents: 4500, overdueCents: 1500, nextDue: '2026-12-10' });
    expect(fiadoBalance([], '2026-12-17')).toEqual({ openCents: 0, overdueCents: 0, nextDue: null });
  });

  it('limite: sem limite passa; passou do limite avisa com valores', () => {
    expect(() => checkFiadoLimit(4500, 10000, null)).not.toThrow();
    expect(() => checkFiadoLimit(4500, 500, 5000)).not.toThrow();
    expect(() => checkFiadoLimit(4500, 501, 5000)).toThrow(/limite do fiado deste cliente \(R\$ 50,00\)\. Em aberto: R\$ 45,00/);
  });

  it('vencimento padrão soma dias atravessando o mês', () => {
    expect(addDaysToDay('2026-12-17', 30)).toBe('2027-01-16');
  });
});
