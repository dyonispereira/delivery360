import { checkDeliveryCode, deliveryCode, maskPhone, randomDeliveryCode } from './delivery-code';

describe('delivery-code', () => {
  it('usa os 4 últimos dígitos do telefone', () => {
    expect(deliveryCode('5511987654321')).toBe('4321');
    expect(checkDeliveryCode('5511987654321', '4321')).toBe(true);
    expect(checkDeliveryCode('5511987654321', ' 43-21 ')).toBe(true);
  });

  it('recusa código errado, curto ou vazio', () => {
    expect(checkDeliveryCode('5511987654321', '1234')).toBe(false);
    expect(checkDeliveryCode('5511987654321', '321')).toBe(false);
    expect(checkDeliveryCode('5511987654321', '')).toBe(false);
    expect(checkDeliveryCode('', '')).toBe(false);
  });

  it('esconde os 4 últimos dígitos para o motoboy', () => {
    expect(maskPhone('5511987654321')).toBe('(11) 98765-••••');
    expect(maskPhone('1133334444')).toBe('(11) 3333-••••');
    expect(maskPhone('5511987654321')).not.toContain('4321');
  });

  it('pedido por telefone: código sorteado de 4 números, nunca o fim do telefone', () => {
    const draws = [4321, 7];
    expect(randomDeliveryCode('5511987654321', () => draws.shift()!)).toBe('0007');
    for (let i = 0; i < 200; i++) expect(randomDeliveryCode('5511987654321')).toMatch(/^\d{4}$/);
  });
});
