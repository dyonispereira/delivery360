import { connectionOwner, sharedAllows, sharedBorrowers, sharedTestNumbers } from './shared-connection';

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

  it('lê da variável quem usa o número de outra loja; variável vazia ou inválida não marca ninguém', () => {
    expect([...sharedBorrowers('{"fornalha":"lobao-burger"}')]).toEqual(['fornalha']);
    expect(sharedBorrowers('{"lobao-burger":"lobao-burger"}').size).toBe(0);
    for (const raw of [undefined, '', '{errado', 'null', '["fornalha"]']) expect(sharedBorrowers(raw).size).toBe(0);
  });

  describe('dona do número', () => {
    const old = new Date('2026-11-27T00:00:00Z');
    const recent = new Date('2026-12-13T00:00:00Z');
    const conta = (slug: string, createdAt: Date) => ({ tenantId: `t-${slug}`, slug, createdAt });
    const borrowers = sharedBorrowers('{"fornalha":"lobao-burger"}');

    it('é a loja dona da variável, mesmo com a conta mais nova que a da loja que usa', () => {
      expect(connectionOwner([conta('fornalha', old), conta('lobao-burger', recent)], borrowers)?.slug).toBe('lobao-burger');
      expect(connectionOwner([conta('fornalha', recent), conta('lobao-burger', old)], borrowers)?.slug).toBe('lobao-burger');
    });

    it('loja que usa nunca vira dona, mesmo sozinha na conexão', () => {
      expect(connectionOwner([conta('fornalha', old)], borrowers)).toBeNull();
    });

    it('loja com conexão própria é a dona; sem a variável, vale a conta mais antiga', () => {
      expect(connectionOwner([conta('outra', recent)], borrowers)?.slug).toBe('outra');
      expect(connectionOwner([conta('b', recent), conta('a', old)], new Set())?.slug).toBe('a');
    });
  });
});
