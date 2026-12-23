import type { ModuleCode } from './modules';

/** Papéis da nossa equipe (painel admin). Um usuário de restaurante não tem papel de equipe. */
export const STAFF_ROLES = ['SUPER_ADMIN', 'ACCOUNT_MANAGER', 'SELLER'] as const;

/** Papéis do escritório (painel admin). O vendedor (SELLER) só usa o portal de vendas. */
export const BACKOFFICE_STAFF_ROLES: readonly StaffRole[] = ['SUPER_ADMIN', 'ACCOUNT_MANAGER'];
export type StaffRole = (typeof STAFF_ROLES)[number];

/** Papéis dentro de um restaurante. */
export const TENANT_ROLES = ['OWNER', 'MANAGER', 'CASHIER', 'WAITER', 'KITCHEN', 'STAFF'] as const;
export type TenantRole = (typeof TENANT_ROLES)[number];

export const TENANT_ROLE_LABELS: Record<TenantRole, string> = {
  OWNER: 'Dono',
  MANAGER: 'Gerente',
  CASHIER: 'Caixa',
  WAITER: 'Garçom',
  KITCHEN: 'Cozinha',
  STAFF: 'Funcionário',
};

/** O que cada cargo vê, em uma frase (tela Equipe). */
export const TENANT_ROLE_HINTS: Record<TenantRole, string> = {
  OWNER: 'Vê e altera tudo, inclusive a conta de pagamento e a equipe.',
  MANAGER: 'Vê tudo, inclusive o financeiro. Não mexe na equipe nem na conta de pagamento.',
  CASHIER: 'Balcão, caixa, pedidos, salão e entregas. Não vê o financeiro nem mexe no cardápio.',
  WAITER: 'Só o salão: mesas, pedidos e a conta.',
  KITCHEN: 'Só a tela da cozinha, sem preço nem telefone do cliente.',
  STAFF: 'Toda a operação, inclusive a cozinha. Consulta o cardápio, mas não vê o financeiro.',
};

/** Cargos que o dono distribui no painel. Outro dono (sócio) só a equipe Restora360 cadastra. */
export const TEAM_ROLES = ['MANAGER', 'CASHIER', 'WAITER', 'KITCHEN', 'STAFF'] as const satisfies readonly TenantRole[];
export type TeamRole = (typeof TEAM_ROLES)[number];

/** Dono ou gerente. Sem papel na loja = equipe Restora360, que vê o mesmo que eles. */
export const isStoreBoss = (role: TenantRole | null) => role === null || role === 'OWNER' || role === 'MANAGER';

/**
 * Cargos presos a algumas telas. A API é fechada para eles e abre rota por rota (`@OpenTo`);
 * aqui ficam as telas da web, na ordem de preferência para a tela inicial.
 */
export const LIMITED_ROLE_SCREENS: Partial<Record<TenantRole, readonly { href: string; module: ModuleCode }[]>> = {
  WAITER: [{ href: '/app/salao', module: 'salao' }],
  KITCHEN: [{ href: '/app/cozinha', module: 'cardapio' }],
  CASHIER: [
    { href: '/app/pdv', module: 'pdv' },
    { href: '/app/pedidos', module: 'cardapio' },
    { href: '/app/salao', module: 'salao' },
    { href: '/app/motoboy', module: 'entregas' },
    { href: '/app/entregas', module: 'entregas' },
  ],
};

/** Para onde mandar quem abriu uma tela fora do cargo; null = pode ficar. */
export function roleRedirect(role: TenantRole | null, path: string, modules: readonly ModuleCode[]): string | null {
  const screens = role ? LIMITED_ROLE_SCREENS[role] : undefined;
  if (!screens || screens.some((s) => path === s.href || path.startsWith(`${s.href}/`))) return null;
  return (screens.find((s) => modules.includes(s.module)) ?? screens[0]).href;
}

export const STAFF_ROLE_LABELS: Record<StaffRole, string> = {
  SUPER_ADMIN: 'Super admin',
  ACCOUNT_MANAGER: 'Gestor de conta',
  SELLER: 'Vendedor',
};
