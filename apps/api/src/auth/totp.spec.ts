import { base32, cleanRecoveryCode, fromBase32, matchTotp, newRecoveryCode, newTotpSecret, totpAt, totpStep, totpUri } from './totp';

describe('código do app autenticador', () => {
  const secret = base32(Buffer.from('12345678901234567890'));

  it('bate com os exemplos da RFC 6238', () => {
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    for (const [seconds, code] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [20000000000, '353130']] as const) {
      expect(totpAt(secret, totpStep(seconds * 1000))).toBe(code);
    }
  });

  it('aceita 30 s de diferença no relógio e mais nada', () => {
    const now = 1_800_000_000_000;
    const step = totpStep(now);
    for (const d of [-1, 0, 1]) expect(matchTotp(secret, totpAt(secret, step + d), now)).toBe(step + d);
    for (const d of [-2, 2]) expect(matchTotp(secret, totpAt(secret, step + d), now)).toBeNull();
    for (const bad of ['', '12345', '1234567', 'abcdef']) expect(matchTotp(secret, bad, now)).toBeNull();
  });

  it('segredo e código de reserva', () => {
    const s = newTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32(fromBase32(s))).toBe(s);
    const code = newRecoveryCode();
    expect(code).toMatch(/^[A-Z2-7]{5}-[A-Z2-7]{5}$/);
    expect(cleanRecoveryCode(` ${code.toLowerCase()} `)).toBe(code.replace('-', ''));
    expect(totpUri(s, 'dono@loja.com')).toBe(`otpauth://totp/Restora360%3Adono%40loja.com?secret=${s}&issuer=Restora360`);
  });
});
