import { orderOrigin, paymentSituation, phoneOrderAction, phoneOrderMissing } from '@delivery360/shared';

describe('pedido por telefone (regras puras)', () => {
  it('origem Telefone, independente da modalidade; app e totem continuam com o nome deles', () => {
    expect(orderOrigin('DELIVERY', 'LOJA', false, true)).toBe('Telefone');
    expect(orderOrigin('PICKUP', 'LOJA', false, true)).toBe('Telefone');
    expect(orderOrigin('DELIVERY', 'LOJA')).toBe('Cardápio Digital');
    expect(orderOrigin('DELIVERY', 'IFOOD', false, true)).toBe('iFood');
  });

  it('entrega exige nome, contato e endereço para despachar; complemento e referência são opcionais', () => {
    expect(phoneOrderMissing('DELIVERY', { name: 'Maria Silva', phone: '(65) 99999-0000', address: { street: 'Rua A', number: '10', zoneId: 'z' } })).toEqual([]);
    expect(phoneOrderMissing('DELIVERY', { name: 'Maria', phone: '65 9999', address: { street: 'Rua A', number: '', neighborhood: '' } })).toEqual([
      'WhatsApp/telefone com DDD',
      'número',
      'bairro',
    ]);
    expect(phoneOrderMissing('DELIVERY', { name: '', phone: '', address: null })).toHaveLength(5);
  });

  it('retirada pede só o nome para chamada e o telefone', () => {
    expect(phoneOrderMissing('PICKUP', { name: 'João', phone: '65999990000' })).toEqual([]);
    expect(phoneOrderMissing('PICKUP', { name: ' ', phone: '' })).toEqual(['nome para chamada', 'telefone com DDD']);
  });

  it('botão do checkout', () => {
    expect(phoneOrderAction('DELIVERY', 'NOW')).toBe('Gerar cobrança');
    expect(phoneOrderAction('DELIVERY', 'ON_SITE')).toBe('Registrar pedido e cobrar na entrega');
    expect(phoneOrderAction('PICKUP', 'ON_SITE')).toBe('Registrar pedido e cobrar na retirada');
  });

  it('situação do pagamento: pago, a cobrar com troco e online pendente (link enviado não é pago)', () => {
    expect(paymentSituation({ totalCents: 5700, paymentMethod: 'PIX', paymentStatus: 'PAID' })).toMatchObject({ paid: true, label: 'Pago', toCollectCents: 0 });
    expect(paymentSituation({ totalCents: 5700, paymentMethod: 'APP_ONLINE', paymentStatus: null })).toMatchObject({ paid: true, toCollectCents: 0 });
    expect(paymentSituation({ totalCents: 5700, paymentMethod: 'PIX', paymentStatus: 'PENDING' })).toMatchObject({ paid: false, toCollectCents: 0, label: 'Aguardando pagamento online' });
    expect(paymentSituation({ totalCents: 5700, paymentMethod: 'CASH_ON_DELIVERY', paymentStatus: 'PENDING', changeForCents: 10000 })).toMatchObject({
      paid: false, toCollectCents: 5700, changeCents: 4300, label: 'Cobrar R$ 57,00',
    });
    expect(paymentSituation({ totalCents: 5700, paymentMethod: 'CARD_ON_DELIVERY', paymentStatus: 'PENDING', changeForCents: 10000 })).toMatchObject({ changeCents: 0, toCollectCents: 5700 });
    // Pedido online que já saiu de "aguardando pagamento" foi confirmado pelo provedor.
    expect(paymentSituation({ totalCents: 5700, paymentMethod: 'PIX', paymentStatus: 'PENDING', orderStatus: 'OUT_FOR_DELIVERY' })).toMatchObject({ paid: true });
    expect(paymentSituation({ totalCents: 5700, paymentMethod: 'PIX', paymentStatus: 'PENDING', orderStatus: 'AWAITING_PAYMENT' })).toMatchObject({ paid: false });
    // Recebido no caixa (prestação de contas): pago.
    expect(paymentSituation({ totalCents: 5700, paymentMethod: 'CASH_ON_DELIVERY', paymentStatus: 'PAID' })).toMatchObject({ paid: true });
  });

  it('fiado: ninguém cobra na porta nem no balcão', () => {
    expect(paymentSituation({ totalCents: 4500, paymentMethod: 'FIADO', paymentStatus: 'PENDING' })).toMatchObject({ paid: true, toCollectCents: 0, label: 'Fiado: não cobrar (fica na conta do cliente)', methodLabel: 'Fiado' });
  });
});
