import { Type } from 'class-transformer';
import { IsEmail, IsIn, IsString, Length, Matches, ValidateNested } from 'class-validator';
import { FREE_PLAN_MONTHS, type FreePlanMonths } from '@delivery360/shared';
import { CardDto } from '../vendas/vendas.dto';

/** Período a pagar quando o plano grátis chega no limite: 12 meses à vista ou 1 mês. */
export class LimitPixDto {
  @IsIn(FREE_PLAN_MONTHS, { message: 'Escolha 12 meses à vista ou 1 mês.' }) months: FreePlanMonths;
}

export class LimitCardDto extends LimitPixDto {
  @ValidateNested()
  @Type(() => CardDto)
  card: CardDto;

  @IsEmail({}, { message: 'Informe um e-mail válido.' }) email: string;
  @IsString() @Matches(/^\d{8}$/, { message: 'CEP precisa ter 8 números.' }) postalCode: string;
  @IsString() @Length(1, 10) addressNumber: string;
}
