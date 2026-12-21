import { ifoodFeeCents, ifoodRatesLabel, ifoodSavings, type SavingsOrder } from '@delivery360/shared';

const rates = { commissionBps: 1200, paymentFeeBps: 320 };
const restora = { bps: 289, fixedCents: 0 };
const order = (o: Partial<SavingsOrder> = {}): SavingsOrder => ({
  type: 'DELIVERY',
  channel: 'LOJA',
  status: 'DELIVERED',
  subtotalCents: 10_000,
  discountCents: 0,
  totalCents: 10_800,
  paymentMethod: 'PIX',
  ...o,
});

describe('economia com o iFood', () => {
  it('cobra a comissão sobre os itens com desconto e a taxa do pagamento sobre o total', () => {
    // 12% de 90,00 = 10,80 · 3,2% de 98,00 = 3,14 (arredonda)
    expect(ifoodFeeCents({ subtotalCents: 10_000, discountCents: 1_000, totalCents: 9_800 }, rates)).toBe(1_080 + 314);
  });

  it('conta só entrega e retirada do canal próprio, sem cancelados nem totem', () => {
    const r = ifoodSavings(
      [
        order(),
        order({ type: 'PICKUP' }),
        order({ type: 'COUNTER' }),
        order({ type: 'DINE_IN' }),
        order({ channel: 'IFOOD' }),
        order({ status: 'CANCELLED' }),
        order({ type: 'PICKUP', fromTotem: true }),
      ],
      rates,
      restora,
    );
    expect(r.orders).toBe(2);
    expect(r.salesCents).toBe(21_600);
  });

  it('desconta a comissão da Restora360 só do que foi pago online', () => {
    const r = ifoodSavings([order(), order({ paymentMethod: 'CASH_ON_DELIVERY' })], rates, restora);
    const fee = 1_200 + 346; // 12% de 100,00 + 3,2% de 108,00
    expect(r.ifoodCents).toBe(fee * 2);
    expect(r.restoraCents).toBe(312); // 2,89% de 108,00, só o Pix
    expect(r.savedCents).toBe(fee * 2 - 312);
  });

  it('nunca mostra economia negativa', () => {
    const r = ifoodSavings([order()], { commissionBps: 0, paymentFeeBps: 0 }, restora);
    expect(r.savedCents).toBe(0);
  });

  it('escreve as taxas como o dono lê', () => {
    expect(ifoodRatesLabel(rates)).toBe('12% + 3,2%');
    expect(ifoodRatesLabel({ commissionBps: 2300, paymentFeeBps: 0 })).toBe('23%');
  });
});
