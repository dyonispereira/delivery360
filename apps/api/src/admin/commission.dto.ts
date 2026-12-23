import { IsBoolean, IsInt, IsOptional, IsUUID, Matches, Max, Min } from 'class-validator';
import { MAX_COMMISSION_BPS, MAX_COMMISSION_FIXED_CENTS } from '@delivery360/shared';

export class CommissionRateDto {
  @IsInt() @Min(0) @Max(MAX_COMMISSION_BPS, { message: 'O percentual máximo é 20%.' })
  bps: number;

  @IsInt() @Min(0) @Max(MAX_COMMISSION_FIXED_CENTS, { message: 'O valor fixo máximo é R$ 20,00.' })
  fixedCents: number;
}

/** Comissão de um restaurante: useDefault=true volta para o padrão da rede. */
export class TenantCommissionDto {
  @IsOptional() @IsBoolean()
  useDefault?: boolean;

  @IsOptional() @IsInt() @Min(0) @Max(MAX_COMMISSION_BPS, { message: 'O percentual máximo é 20%.' })
  bps?: number;

  @IsOptional() @IsInt() @Min(0) @Max(MAX_COMMISSION_FIXED_CENTS, { message: 'O valor fixo máximo é R$ 20,00.' })
  fixedCents?: number;
}

export class BillingSettingsDto {
  @IsInt() @Min(1) @Max(30, { message: 'O prazo máximo é 30 dias.' })
  invoiceDueDays: number;

  @IsBoolean()
  blockOnOverdue: boolean;

  @IsInt() @Min(1) @Max(90)
  blockAfterDays: number;

  /** Dias de teste grátis da mensalidade do plano. */
  @IsOptional() @IsInt() @Min(0) @Max(90, { message: 'O teste grátis vai até 90 dias.' })
  trialDays?: number;
}

export class CloseMonthDto {
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'Informe o mês no formato AAAA-MM.' })
  month: string;
}

export class RecalculateMonthDto extends CloseMonthDto {
  @IsUUID()
  tenantId: string;
}
