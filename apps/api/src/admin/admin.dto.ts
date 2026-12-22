import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsEmail,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  MAX_COMMISSION_BPS,
  MAX_COMMISSION_FIXED_CENTS,
  MODULE_CODES,
  SEGMENT_MAX,
  TENANT_ROLES,
  type ModuleCode,
  type TenantRole,
} from '@delivery360/shared';

const CNPJ_RE = /^\d{14}$/;

export class CreateTenantDto {
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  legalName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(SEGMENT_MAX)
  segment?: string;

  @IsOptional()
  @Matches(CNPJ_RE, { message: 'CNPJ deve ter 14 números, sem pontuação.' })
  cnpj?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsUUID()
  planId?: string;
}

export class UpdateTenantDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  legalName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(SEGMENT_MAX)
  segment?: string;

  @IsOptional()
  @Matches(CNPJ_RE, { message: 'CNPJ deve ter 14 números, sem pontuação.' })
  cnpj?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IsOptional()
  @IsIn(['ACTIVE', 'ONBOARDING', 'SUSPENDED', 'CANCELLED'])
  status?: 'ACTIVE' | 'ONBOARDING' | 'SUSPENDED' | 'CANCELLED';
}

export class SetPlanDto {
  @IsUUID()
  planId: string;
}

/** Cadastro e edição de plano comercial (só super admin). */
export class PlanDto {
  @IsString()
  @MinLength(2, { message: 'Dê um nome ao plano.' })
  @MaxLength(60)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  description?: string | null;

  @IsInt()
  @Min(0)
  @Max(10_000_000, { message: 'Mensalidade alta demais.' })
  monthlyCents: number;

  /** Plano grátis: pedidos do cardápio digital por mês sem mensalidade. Vazio = sem limite. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100_000)
  freeOrdersPerMonth?: number | null;

  /** Preço de 1 mês sem limite depois que o grátis acaba. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000_000)
  overLimitCents?: number;

  /** Vazio = usa o padrão da rede. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_COMMISSION_BPS, { message: 'O percentual máximo é 20%.' })
  commissionBps?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_COMMISSION_FIXED_CENTS, { message: 'O valor fixo máximo é R$ 20,00.' })
  commissionFixedCents?: number | null;

  @IsOptional() @IsInt() @Min(0) @Max(10_000_000)
  setupCents?: number;

  @IsOptional() @IsInt() @Min(0) @Max(999)
  sortOrder?: number;

  @IsOptional() @IsBoolean()
  highlight?: boolean;

  @IsOptional() @IsBoolean()
  active?: boolean;

  @IsArray()
  @ArrayMinSize(1, { message: 'Escolha pelo menos um módulo.' })
  @IsIn(MODULE_CODES, { each: true })
  modules: ModuleCode[];
}

/** Preço avulso de um módulo (só super admin). */
export class ModulePriceDto {
  @IsInt() @Min(0) @Max(10_000_000, { message: 'Preço alto demais.' })
  monthlyCents: number;

  @IsOptional() @IsInt() @Min(0) @Max(10_000_000)
  setupCents?: number;

  @IsOptional() @IsBoolean()
  active?: boolean;

  @IsOptional() @IsInt() @Min(0) @Max(999)
  sortOrder?: number;
}

export class SetModuleDto {
  @IsBoolean()
  active: boolean;

  /** Fim opcional (teste grátis). null remove a data. */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  endsAt?: Date | null;
}

export class AddTenantUserDto {
  @IsString()
  @MinLength(2)
  name: string;

  @IsEmail()
  email: string;

  /** Obrigatória só quando o e-mail ainda não tem conta. */
  @IsOptional()
  @IsString()
  @MinLength(8, { message: 'A senha precisa ter pelo menos 8 caracteres.' })
  password?: string;

  @IsIn(TENANT_ROLES)
  role: TenantRole;
}

export class UpdateTenantUserDto extends AddTenantUserDto {}

export class CreateStaffDto {
  @IsString()
  @MinLength(2)
  name: string;

  @IsEmail()
  email: string;

  @IsString()
  @MinLength(8, { message: 'A senha precisa ter pelo menos 8 caracteres.' })
  password: string;

  @IsIn(['SUPER_ADMIN', 'ACCOUNT_MANAGER', 'SELLER'])
  staffRole: 'SUPER_ADMIN' | 'ACCOUNT_MANAGER' | 'SELLER';
}

export class SetAccountManagersDto {
  @IsUUID('all', { each: true })
  userIds: string[];
}

export class LinkUserStoresDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Selecione pelo menos um restaurante.' })
  @IsUUID(undefined, { each: true })
  tenantIds: string[];

  @IsIn(['OWNER', 'MANAGER'])
  role: 'OWNER' | 'MANAGER';
}
