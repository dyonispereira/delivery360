import { Transform, Type } from 'class-transformer';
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
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  registerDecorator,
} from 'class-validator';
import {
  MAX_COMMISSION_BPS,
  MAX_COMMISSION_FIXED_CENTS,
  MODULE_CODES,
  SEGMENT_MAX,
  TENANT_ROLES,
  isValidCnpj,
  normalizeCnpj,
  type ModuleCode,
  type TenantRole,
} from '@delivery360/shared';

/** CNPJ com ou sem pontuação e com letras (formato novo); confere os dígitos. Grava só letras e números. */
const Cnpj = () => (target: object, property: string) => {
  Transform(({ value }) => (typeof value === 'string' ? normalizeCnpj(value) || null : value))(target, property);
  registerDecorator({
    name: 'cnpj', target: target.constructor, propertyName: property,
    validator: { validate: (v: unknown) => typeof v === 'string' && isValidCnpj(v), defaultMessage: () => 'CNPJ inválido. Confira os números.' },
  });
};

/** Pode faltar, mas não pode vir vazio (null): nome e status são obrigatórios no banco. */
const IfSent = () => ValidateIf((_, value) => value !== undefined);

/** O bcrypt só usa os primeiros 72 bytes: senha maior seria cortada sem avisar. */
const PasswordRule = () => (target: object, property: string) => {
  MinLength(8, { message: 'A senha precisa ter pelo menos 8 caracteres.' })(target, property);
  registerDecorator({
    name: 'passwordBytes', target: target.constructor, propertyName: property,
    validator: { validate: (v: unknown) => typeof v === 'string' && Buffer.byteLength(v, 'utf8') <= 72, defaultMessage: () => 'A senha deve ter no máximo 72 caracteres.' },
  });
};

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
  @Cnpj()
  cnpj?: string | null;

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
  @IfSent()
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
  @Cnpj()
  cnpj?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  phone?: string;

  @IsOptional()
  @IsEmail()
  email?: string;

  @IfSent()
  @IsIn(['ACTIVE', 'ONBOARDING', 'SUSPENDED', 'CANCELLED'])
  status?: 'ACTIVE' | 'ONBOARDING' | 'SUSPENDED' | 'CANCELLED';

  /** Desconto fixo na mensalidade, combinado no contrato (só super admin). */
  @IfSent()
  @IsInt()
  @Min(0)
  @Max(10_000_000, { message: 'Desconto alto demais.' })
  monthlyDiscountCents?: number;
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
  @PasswordRule()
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
  @PasswordRule()
  password: string;

  @IsIn(['SUPER_ADMIN', 'ACCOUNT_MANAGER', 'SELLER'])
  staffRole: 'SUPER_ADMIN' | 'ACCOUNT_MANAGER' | 'SELLER';
}

/** Pessoa da equipe: muda só o que vier. */
export class UpdateStaffDto {
  @IfSent()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @IfSent()
  @IsIn(['SUPER_ADMIN', 'ACCOUNT_MANAGER', 'SELLER'])
  staffRole?: 'SUPER_ADMIN' | 'ACCOUNT_MANAGER' | 'SELLER';

  @IfSent()
  @IsBoolean()
  active?: boolean;

  /** Senha nova (derruba as sessões abertas da pessoa). */
  @IfSent()
  @IsString()
  @PasswordRule()
  password?: string;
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
