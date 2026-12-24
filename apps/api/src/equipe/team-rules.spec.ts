import { controlsLogin } from './team-rules';

const owner = { staffRole: null, ownedTenantIds: ['a', 'b'] };

describe('controlsLogin', () => {
  it('dono cuida do login de quem só trabalha nas lojas dele', () => {
    expect(controlsLogin(owner, [{ tenantId: 'a', role: 'CASHIER' }])).toBe(true);
    expect(controlsLogin(owner, [{ tenantId: 'a', role: 'MANAGER' }, { tenantId: 'b', role: 'WAITER' }])).toBe(true);
  });
  it('não troca a senha de quem também trabalha em loja de outro dono', () =>
    expect(controlsLogin(owner, [{ tenantId: 'a', role: 'WAITER' }, { tenantId: 'z', role: 'WAITER' }])).toBe(false));
  it('não troca a senha de quem é dono em alguma loja', () =>
    expect(controlsLogin(owner, [{ tenantId: 'a', role: 'WAITER' }, { tenantId: 'b', role: 'OWNER' }])).toBe(false));
  it('na nossa equipe, só o super admin', () => {
    expect(controlsLogin({ staffRole: 'SUPER_ADMIN', ownedTenantIds: [] }, [{ tenantId: 'z', role: 'WAITER' }])).toBe(true);
    expect(controlsLogin({ staffRole: 'ACCOUNT_MANAGER', ownedTenantIds: [] }, [{ tenantId: 'z', role: 'WAITER' }])).toBe(false);
  });
});
