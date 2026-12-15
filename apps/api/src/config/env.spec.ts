import { assertEnv, checkEnv, seedPassword } from './env';

const strong = 'x'.repeat(48);
const base = { DATABASE_URL: 'postgresql://u:p@h/db', JWT_SECRET: strong, PAYMENTS_SECRET: strong.replace(/x/g, 'y') };
const prod = { ...base, NODE_ENV: 'production', CORS_ORIGIN: 'https://app.delivery360.app', ASAAS_PLATFORM_WALLET_ID: '48548710-9baa-4ec1-a11f-9010193527c6', RESEND_API_KEY: 'test-key' };

describe('checkEnv', () => {
  it('aceita produção bem configurada', () => {
    expect(checkEnv(prod)).toEqual({ errors: [], warnings: [] });
  });

  it('avisa quando TRUST_PROXY=true vem sem o cabeçalho do IP real', () => {
    expect(checkEnv({ ...prod, TRUST_PROXY: 'true' }).warnings.join(' ')).toContain('CLIENT_IP_HEADER');
    expect(checkEnv({ ...prod, TRUST_PROXY: 'true', CLIENT_IP_HEADER: 'cf-connecting-ip' }).warnings).toEqual([]);
  });

  it('avisa quando falta a chave de e-mail do portal de vendas', () => {
    expect(checkEnv({ ...prod, RESEND_API_KEY: '' }).warnings.join(' ')).toContain('RESEND_API_KEY');
  });

  it('exige banco e JWT_SECRET em qualquer ambiente', () => {
    const r = checkEnv({});
    expect(r.errors.join(' ')).toContain('DATABASE_URL');
    expect(r.errors.join(' ')).toContain('JWT_SECRET');
  });

  it('em produção recusa segredo de exemplo ou curto', () => {
    expect(checkEnv({ ...prod, JWT_SECRET: 'troque-esta-chave-em-producao' }).errors[0]).toContain('valor de exemplo');
    expect(checkEnv({ ...prod, PAYMENTS_SECRET: 'curta' }).errors[0]).toContain('curta demais');
  });

  it('fora de produção, segredo fraco é só aviso', () => {
    const r = checkEnv({ ...base, JWT_SECRET: 'ci-secret' });
    expect(r.errors).toEqual([]);
    expect(r.warnings[0]).toContain('JWT_SECRET');
  });

  it('em produção recusa simuladores ligados e CORS aberto', () => {
    const r = checkEnv({ ...prod, PAYMENTS_FAKE_ENABLED: 'true', WHATSAPP_FAKE_ENABLED: 'true', CORS_ORIGIN: '*' });
    expect(r.errors).toHaveLength(3);
  });

  it('assertEnv para a inicialização quando há erro', () => {
    const log = { warn: jest.fn(), error: jest.fn() };
    expect(() => assertEnv({ ...prod, JWT_SECRET: '' }, log)).toThrow('Configuração insegura');
    expect(log.error).toHaveBeenCalled();
  });
});

describe('seedPassword', () => {
  it('usa a senha padrão só fora de produção', () => {
    expect(seedPassword('SEED_ADMIN_PASSWORD', 'admin123', {})).toBe('admin123');
    expect(() => seedPassword('SEED_ADMIN_PASSWORD', 'admin123', { NODE_ENV: 'production' })).toThrow('Defina SEED_ADMIN_PASSWORD');
  });

  it('em produção exige senha longa', () => {
    expect(() => seedPassword('X', 'a', { NODE_ENV: 'production', X: 'curta' })).toThrow('12 caracteres');
    expect(seedPassword('X', 'a', { NODE_ENV: 'production', X: 'uma-senha-bem-longa' })).toBe('uma-senha-bem-longa');
  });
});

describe('carteira da comissão (split)', () => {
  it('avisa sem carteira em produção e reclama de walletId com formato errado', () => {
    const { ASAAS_PLATFORM_WALLET_ID: _w, ...noWallet } = prod;
    expect(checkEnv(noWallet).warnings.join(' ')).toContain('ASAAS_PLATFORM_WALLET_ID');
    expect(checkEnv({ ...prod, ASAAS_PLATFORM_WALLET_ID_SANDBOX: 'abc' }).errors.join(' ')).toContain('ASAAS_PLATFORM_WALLET_ID_SANDBOX');
  });
});
