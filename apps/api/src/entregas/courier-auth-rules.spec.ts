import { formatCpf, isPinFormat, isValidCpf, isWeakPin, maskCpf, newPinProblem, normalizeCpf } from '@delivery360/shared';
import { FAILURE_MEMORY_MS, FREE_FAILURES, hashToken, liveFailures, lockMs, temporaryPin, waitText } from './courier-auth-rules';

describe('CPF do motoboy', () => {
  it('aceita com ou sem máscara e confere os dígitos', () => {
    expect(normalizeCpf('529.982.247-25')).toBe('52998224725');
    expect(isValidCpf('529.982.247-25')).toBe(true);
    expect(isValidCpf('52998224725')).toBe(true);
    expect(isValidCpf('529.982.247-24')).toBe(false);
    expect(isValidCpf('111.111.111-11')).toBe(false);
    expect(isValidCpf('1234567890')).toBe(false);
  });

  it('mostra a máscara enquanto digita e esconde nas listas', () => {
    expect(formatCpf('5299')).toBe('529.9');
    expect(formatCpf('52998224725')).toBe('529.982.247-25');
    expect(maskCpf('52998224725')).toBe('***.982.247-**');
  });
});

describe('senha de 6 números', () => {
  it('aceita zero à esquerda e recusa o que não tem 6 números', () => {
    expect(isPinFormat('012345')).toBe(true);
    expect(isPinFormat('12345')).toBe(false);
    expect(isPinFormat('12345a')).toBe(false);
  });

  it('recusa senha fácil (repetida ou em sequência) e igual à atual', () => {
    expect(isWeakPin('000000')).toBe(true);
    expect(isWeakPin('123456')).toBe(true);
    expect(isWeakPin('654321')).toBe(true);
    expect(isWeakPin('890123')).toBe(true);
    expect(isWeakPin('048213')).toBe(false);
    expect(newPinProblem('048213', '048213')).toMatch(/diferente/);
    expect(newPinProblem('048213', '771940')).toBeNull();
  });

  it('senha provisória nunca é fácil', () => {
    for (let i = 0; i < 200; i++) {
      const pin = temporaryPin();
      expect(isPinFormat(pin)).toBe(true);
      expect(isWeakPin(pin)).toBe(false);
    }
  });
});

describe('limite de tentativas', () => {
  it('espera cresce depois dos erros livres', () => {
    const f = FREE_FAILURES.cpf;
    expect(lockMs(f - 1, f)).toBe(0);
    expect(lockMs(f, f)).toBe(60_000);
    expect(lockMs(f + 1, f)).toBe(5 * 60_000);
    expect(lockMs(f + 2, f)).toBe(15 * 60_000);
    expect(lockMs(f + 10, f)).toBe(60 * 60_000);
  });

  it('a contagem zera depois de 24 h sem erro', () => {
    const now = new Date('2026-12-16T12:00:00Z');
    expect(liveFailures({ failures: 7, updatedAt: new Date(now.getTime() - 1000) }, now)).toBe(7);
    expect(liveFailures({ failures: 7, updatedAt: new Date(now.getTime() - FAILURE_MEMORY_MS - 1) }, now)).toBe(0);
    expect(liveFailures(null, now)).toBe(0);
  });

  it('texto da espera em minutos', () => {
    const now = new Date('2026-12-16T12:00:00Z');
    expect(waitText(new Date(now.getTime() + 30_000), now)).toBe('1 minuto');
    expect(waitText(new Date(now.getTime() + 14 * 60_000 + 1), now)).toBe('15 minutos');
  });

  it('o banco guarda só o hash da sessão', () => {
    expect(hashToken('abc')).not.toContain('abc');
    expect(hashToken('abc')).toBe(hashToken('abc'));
  });
});
