import type { StaffRole, TenantRole } from '@delivery360/shared';

/**
 * Quem pode mudar o login (nome, e-mail e senha) de uma pessoa.
 * A conta é uma só para todas as lojas: se ela também entra numa loja que não é deste dono, trocar a senha
 * aqui daria a ele o acesso de lá. Por isso ele precisa ser dono de TODAS as lojas da pessoa, e ela não pode
 * ser dona de nenhuma.
 */
export function controlsLogin(
  actor: { staffRole: StaffRole | null; ownedTenantIds: string[] },
  memberships: { tenantId: string; role: TenantRole }[],
): boolean {
  if (actor.staffRole === 'SUPER_ADMIN') return true;
  return memberships.every((m) => m.role !== 'OWNER' && actor.ownedTenantIds.includes(m.tenantId));
}
