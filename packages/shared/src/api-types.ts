import type { ModuleCode } from './modules';
import type { StaffRole, TenantRole } from './roles';

/** ONBOARDING = contrato fechado, aguardando implantação (a equipe ainda está configurando). */
export type TenantStatus = 'ACTIVE' | 'ONBOARDING' | 'SUSPENDED' | 'CANCELLED';

export interface LoginResponse {
  accessToken: string;
  user: MeResponse;
}

/** Senha (ou Google) certa, mas a conta tem 2 fatores: falta o código. A chave vale 5 minutos e não abre nada sozinha. */
export interface TwoFactorChallenge {
  twoFactor: { ticket: string };
}

/** Tela Segurança da conta (/conta). */
export interface AccountSecurity {
  email: string;
  twoFactor: { enabled: boolean; since: string | null; recoveryLeft: number; trustedDevices: number };
  /** `available` = as chaves do Google estão configuradas no servidor. */
  google: { available: boolean; linked: boolean };
}

export interface MeTenant {
  id: string;
  name: string;
  status: TenantStatus;
  /** Papel do usuário no restaurante; null quando o acesso vem da equipe (admin/gestor de conta). */
  role: TenantRole | null;
  activeModules: ModuleCode[];
}

export interface MeResponse {
  id: string;
  name: string;
  email: string;
  staffRole: StaffRole | null;
  tenants: MeTenant[];
}

export interface TenantModuleState {
  code: ModuleCode;
  name: string;
  active: boolean;
  startsAt: string | null;
  endsAt: string | null;
}

export interface TenantSummary {
  id: string;
  name: string;
  legalName: string | null;
  /** Ramo (pizzaria, marmitaria...). Vazio nos cadastros antigos. */
  segment: string | null;
  cnpj: string | null;
  status: TenantStatus;
  plan: { id: string; name: string } | null;
  activeModules: ModuleCode[];
  createdAt: string;
}

export interface PlanSummary {
  id: string;
  name: string;
  description: string | null;
  /** Mensalidade em centavos (0 = sem mensalidade). */
  monthlyCents: number;
  /** Implantação, cobrada no fechamento da venda. */
  setupCents: number;
  /** Plano grátis: pedidos do cardápio digital por mês sem mensalidade (null = sem limite) e o preço de 1 mês depois disso. */
  freeOrdersPerMonth: number | null;
  overLimitCents: number;
  /** Comissão própria do plano; null nos dois = usa o padrão da rede. */
  commissionBps: number | null;
  commissionFixedCents: number | null;
  sortOrder: number;
  highlight: boolean;
  active: boolean;
  modules: ModuleCode[];
  /** Quantos restaurantes estão neste plano. */
  tenants: number;
}

/** Pessoa da equipe da loja (tela Equipe, só o dono). */
export interface TeamMember {
  id: string;
  name: string;
  email: string;
  role: TenantRole;
  /** É quem está vendo a tela. */
  me: boolean;
  /** Dono e equipe Restora360 não mudam por aqui. */
  canEdit: boolean;
  /** Nome, e-mail e senha: só quando a pessoa não entra em loja de outro dono. */
  canEditLogin: boolean;
}
