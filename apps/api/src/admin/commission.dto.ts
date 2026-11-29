import { IsBoolean, IsInt, IsOptional, Max, Min } from 'class-validator';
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
