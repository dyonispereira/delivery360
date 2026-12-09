import { consentChange, parseBirthday, promotionAllowed, validBirthday, maskCustomerPhone } from '@delivery360/shared';
import { CODE_BURST, canSendCode, customerToken, hashCode, newCode, readCustomerToken, sameHash, SESSION_TTL_MS } from './customer-session';

const T1 = '11111111-1111-1111-1111-111111111111';
const T2 = '22222222-2222-2222-2222-222222222222';

describe('cadastro do cliente: sessão confirmada', () => {
  it('a chave vale só para a loja e o número confirmados', () => {
    const token = customerToken(T1, '65999990000', 'segredo');
    expect(readCustomerToken(token, T1, 'segredo')).toBe('65999990000');
    expect(readCustomerToken(token, T2, 'segredo')).toBeNull();
    expect(readCustomerToken(token, T1, 'outro-segredo')).toBeNull();
  });

  it('recusa chave alterada, vencida ou vazia', () => {
    const now = new Date('2026-12-09T12:00:00Z');
    const token = customerToken(T1, '65999990000', 's', now);
    const [payload, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ t: T1, p: '65888880000', e: now.getTime() + 1000 })).toString('base64url');
    expect(readCustomerToken(`${forged}.${sig}`, T1, 's', now)).toBeNull();
    expect(readCustomerToken(`${payload}.x${sig.slice(1)}`, T1, 's', now)).toBeNull();
    expect(readCustomerToken(token, T1, 's', new Date(now.getTime() + SESSION_TTL_MS + 1))).toBeNull();
    expect(readCustomerToken('', T1, 's')).toBeNull();
    expect(readCustomerToken('lixo', T1, 's')).toBeNull();
  });

  it('código de 6 números e hash por loja e número', () => {
    expect(newCode()).toMatch(/^\d{6}$/);
    const h = hashCode('123456', T1, '65999990000', 's');
    expect(sameHash(h, hashCode('123456', T1, '65999990000', 's'))).toBe(true);
    expect(sameHash(h, hashCode('123456', T2, '65999990000', 's'))).toBe(false);
    expect(sameHash(h, hashCode('123457', T1, '65999990000', 's'))).toBe(false);
  });

  it('limita os códigos por número', () => {
    const now = new Date('2026-12-09T12:00:00Z');
    const ago = (min: number) => new Date(now.getTime() - min * 60_000);
    expect(canSendCode([], now)).toBe(true);
    expect(canSendCode([ago(1), ago(2)], now)).toBe(true);
    expect(canSendCode([ago(1), ago(2), ago(3)], now)).toBe(false);
    expect(canSendCode([ago(CODE_BURST.windowMs / 60_000 + 1), ago(20), ago(30)], now)).toBe(true);
    expect(canSendCode(Array.from({ length: 8 }, (_, i) => ago(60 + i * 60)), now)).toBe(false);
  });
});

describe('cadastro do cliente: autorização e aniversário', () => {
  it('sem tocar na opção mantém a escolha anterior', () => {
    expect(consentChange('GRANTED', undefined)).toBeNull();
    expect(consentChange('REVOKED', undefined)).toBeNull();
    expect(consentChange(null, undefined)).toBeNull();
  });

  it('marcar autoriza (também depois de sair) e desmarcar revoga', () => {
    expect(consentChange(null, true)).toBe('GRANTED');
    expect(consentChange('REVOKED', true)).toBe('GRANTED');
    expect(consentChange('GRANTED', true)).toBeNull();
    expect(consentChange('GRANTED', false)).toBe('REVOKED');
    expect(consentChange(null, false)).toBe('REVOKED');
  });

  it('campanha só para quem autorizou e não saiu da lista', () => {
    expect(promotionAllowed({ marketingConsent: 'GRANTED', marketingOptOut: false })).toBe(true);
    expect(promotionAllowed({ marketingConsent: 'GRANTED', marketingOptOut: true })).toBe(false);
    expect(promotionAllowed({ marketingConsent: null, marketingOptOut: false })).toBe(false);
    expect(promotionAllowed({ marketingConsent: 'REVOKED', marketingOptOut: false })).toBe(false);
  });

  it('valida datas reais, inclusive 29/02', () => {
    expect(parseBirthday('25/03')).toEqual({ day: 25, month: 3 });
    expect(parseBirthday('29/02')).toEqual({ day: 29, month: 2 });
    expect(parseBirthday('')).toBeNull();
    expect(parseBirthday('31/04')).toBe('invalid');
    expect(parseBirthday('30/02')).toBe('invalid');
    expect(parseBirthday('00/05')).toBe('invalid');
    expect(parseBirthday('12/13')).toBe('invalid');
    expect(parseBirthday('abc')).toBe('invalid');
    expect(validBirthday(31, 12)).toBe(true);
  });

  it('mascara o telefone', () => {
    expect(maskCustomerPhone('65999994321')).toBe('(65) 9••••-4321');
  });
});
