import { cardWithCourier, cashWithCourier, drawerMoves, feeOwed, nothingToSettle, settlementTotals } from '@delivery360/shared';

const order = (o: Partial<Parameters<typeof cashWithCourier>[0]> = {}) => ({ status: 'COMPLETED', paymentMethod: 'CASH_ON_DELIVERY', totalCents: 5000, viaPhone: false, paymentPending: true, ...o });

describe('acerto do motoboy', () => {
  it('dinheiro na mão: só entrega concluída e paga em dinheiro', () => {
    expect(cashWithCourier(order())).toBe(5000);
    // Cancelado pelo app depois de entregue: o cliente já pagou ao motoboy.
    expect(cashWithCourier(order({ status: 'CANCELLED' }))).toBe(5000);
    expect(cashWithCourier(order({ status: 'OUT_FOR_DELIVERY' }))).toBe(0);
    for (const paymentMethod of ['PIX', 'CREDIT_CARD', 'CARD_ON_DELIVERY', 'FIADO', 'APP_ONLINE']) expect(cashWithCourier(order({ paymentMethod }))).toBe(0);
    expect(cardWithCourier(order({ paymentMethod: 'CARD_ON_DELIVERY' }))).toBe(5000);
  });

  it('pedido por telefone já recebido no caixa não é cobrado de novo', () => {
    expect(cashWithCourier(order({ viaPhone: true, paymentPending: true }))).toBe(5000);
    expect(cashWithCourier(order({ viaPhone: true, paymentPending: false }))).toBe(0);
  });

  it('o financeiro manda no valor da entrega: pago ou cancelado à mão não é devido', () => {
    expect(feeOwed(700, null)).toBe(700);
    expect(feeOwed(700, { status: 'OPEN', amountCents: 900 })).toBe(900);
    expect(feeOwed(700, { status: 'PAID', amountCents: 700 })).toBe(0);
    expect(feeOwed(700, { status: 'CANCELLED', amountCents: 700 })).toBe(0);
  });

  it('saldo: dinheiro menos entregas e gorjetas', () => {
    const t = settlementTotals([{ cashCents: 5000, cardCents: 0, feeCents: 700 }, { cashCents: 0, cardCents: 3000, feeCents: 700 }], 500);
    expect(t).toEqual({ cashCents: 5000, cardCents: 3000, feesCents: 1400, tipsCents: 500, netCents: 3100 });
    expect(nothingToSettle(t)).toBe(false);
    // Só cartão, sem valor por entrega: não há dinheiro para trocar de mão.
    expect(nothingToSettle(settlementTotals([{ cashCents: 0, cardCents: 3000, feeCents: 0 }], 0))).toBe(true);
  });

  it('a gaveta muda só o que trocou de mão em dinheiro', () => {
    const change = (t: ReturnType<typeof settlementTotals>, phone: number, payout: 'DINHEIRO' | 'PIX') => {
      const m = drawerMoves(t, phone, payout);
      return phone + m.supplyCents - m.withdrawCents;
    };
    const owes = settlementTotals([{ cashCents: 5000, cardCents: 0, feeCents: 1400 }], 0);
    expect(drawerMoves(owes, 2000, 'DINHEIRO')).toEqual({ supplyCents: 3000, withdrawCents: 1400 });
    expect(change(owes, 2000, 'DINHEIRO')).toBe(owes.netCents);
    const receives = settlementTotals([{ cashCents: 1000, cardCents: 0, feeCents: 2500 }], 0);
    expect(change(receives, 1000, 'DINHEIRO')).toBe(-1500);
    // Completa por Pix: ele fica com os R$ 10 que já tem e a gaveta não muda.
    expect(change(receives, 1000, 'PIX')).toBe(0);
    expect(change(receives, 0, 'PIX')).toBe(0);
  });
});
