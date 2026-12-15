import { clientIp } from './client-ip';

const req = (headers: Record<string, string>, ip = '1.1.1.1') => ({ headers, ip, socket: { remoteAddress: '127.0.0.1' } });

describe('clientIp', () => {
  it('sem CLIENT_IP_HEADER usa o IP do Express', () => {
    expect(clientIp(req({ 'cf-connecting-ip': '9.9.9.9' }), {})).toBe('1.1.1.1');
  });

  it('com CLIENT_IP_HEADER usa o cabeçalho da borda e ignora o X-Forwarded-For inventado', () => {
    const env = { CLIENT_IP_HEADER: 'cf-connecting-ip,true-client-ip' };
    expect(clientIp(req({ 'x-forwarded-for': '6.6.6.6', 'cf-connecting-ip': '200.10.20.30' }), env)).toBe('200.10.20.30');
    expect(clientIp(req({ 'true-client-ip': '2804:14c::1' }), env)).toBe('2804:14c::1');
  });

  it('valor que não é IP é ignorado', () => {
    const env = { CLIENT_IP_HEADER: 'cf-connecting-ip' };
    expect(clientIp(req({ 'cf-connecting-ip': 'abc' }), env)).toBe('1.1.1.1');
  });

  it('tira o prefixo ::ffff: do IPv4', () => {
    expect(clientIp(req({}, '::ffff:10.0.0.5'), {})).toBe('10.0.0.5');
  });
});
