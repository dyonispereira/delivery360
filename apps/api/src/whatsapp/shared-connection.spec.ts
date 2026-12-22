import { sharedAllows, sharedTestNumbers } from './shared-connection';

describe('WhatsApp emprestado de outra loja', () => {
  it('lê os números de teste em qualquer formato e ignora os inválidos', () => {
    expect([...sharedTestNumbers('(65) 99999-1111, 5511988887777, 123, ')]).toEqual(['5565999991111', '5511988887777']);
    expect(sharedTestNumbers(undefined).size).toBe(0);
  });

  it('conexão própria manda para qualquer cliente; emprestada só para os números de teste', () => {
    const allowed = sharedTestNumbers('65999991111');
    expect(sharedAllows(false, '5511900000000', allowed)).toBe(true);
    expect(sharedAllows(true, '5565999991111', allowed)).toBe(true);
    expect(sharedAllows(true, '5511900000000', allowed)).toBe(false);
    expect(sharedAllows(true, null, allowed)).toBe(false);
    expect(sharedAllows(true, '5565999991111', new Set())).toBe(false);
  });
});
