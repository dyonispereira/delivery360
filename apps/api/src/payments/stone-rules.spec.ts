import { readStoneCharge, stoneOutcome, stoneTicket } from './stone-rules';

const paid = { id: 'ch_1', code: '116', amount: 2600, paid_amount: 2600, status: 'paid', metadata: { account_funding_source: 'Credit', scheme_name: 'Visa', authorization_code: '0124', installment_quantity: null } };

describe('stone-rules', () => {
  it('lê forma, bandeira, NSU e autorização', () => {
    expect(readStoneCharge(paid)).toEqual({ chargeId: 'ch_1', amountCents: 2600, kind: 'CREDIT', brand: 'Visa', installments: null, nsu: '116', authCode: '0124', refund: 'NONE' });
    expect(readStoneCharge({ ...paid, metadata: { account_funding_source: 'debit' } })?.kind).toBe('DEBIT');
    expect(readStoneCharge({ ...paid, metadata: { account_funding_source: 'Prepaid' } })?.kind).toBeNull();
  });
  it('sem dinheiro não é pagamento; cancelada depois de paga é estorno', () => {
    expect(readStoneCharge({ ...paid, status: 'pending', paid_amount: null })).toBeNull();
    expect(readStoneCharge({ ...paid, status: 'failed' })).toBeNull();
    expect(readStoneCharge({ ...paid, status: 'canceled', paid_amount: null })).toBeNull();
    expect(readStoneCharge({ ...paid, status: 'canceled', canceled_amount: 2600 })?.refund).toBe('FULL');
    expect(readStoneCharge({ ...paid, canceled_amount: 600 })?.refund).toBe('PARTIAL');
  });
  it('a situação vem das cobranças, não do status do pedido', () => {
    const p = readStoneCharge(paid)!;
    expect(stoneOutcome(2600, { closed: false }, [])).toEqual({ status: 'PENDING', receivedCents: 0 });
    expect(stoneOutcome(2600, { closed: false }, [p])).toEqual({ status: 'PAID', receivedCents: 2600 });
    expect(stoneOutcome(5000, { closed: false }, [p])).toEqual({ status: 'PENDING', receivedCents: 2600 });
    expect(stoneOutcome(5000, { closed: true }, [p])).toEqual({ status: 'PAID', receivedCents: 2600 });
    expect(stoneOutcome(2600, { closed: true }, [])).toEqual({ status: 'CANCELLED', receivedCents: 0 });
    expect(stoneOutcome(2600, { closed: false }, [{ ...p, refund: 'FULL' }]).status).toBe('PENDING');
  });
  it('o nome na máquina é curto e fixo', () => {
    expect(stoneTicket('0000002a-0000-4000-8000-000000000000')).toBe('Caixa 0042');
  });
});
