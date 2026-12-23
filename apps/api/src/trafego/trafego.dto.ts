import { Type } from 'class-transformer';
import { isDay } from '../core/day';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUrl, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested, registerDecorator } from 'class-validator';

const IsDay = () => (target: object, property: string) =>
  registerDecorator({ name: 'isDay', target: target.constructor, propertyName: property, validator: { validate: isDay, defaultMessage: () => 'Data inválida (use AAAA-MM-DD).' } });
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

class AdCreativesDto {
  @IsOptional() @IsUrl({ protocols: ['https'], require_protocol: true }) @MaxLength(2048) feed?: string;
  @IsOptional() @IsUrl({ protocols: ['https'], require_protocol: true }) @MaxLength(2048) story?: string;
  @IsOptional() @IsUrl({ protocols: ['https'], require_protocol: true }) @MaxLength(2048) reels?: string;
}

export class AdCampaignDto {
  @IsOptional() @IsIn(['WHATSAPP', 'MENU']) destination?: 'WHATSAPP' | 'MENU';
  @IsOptional() @IsIn(['CUSTOM', 'BANNER', 'PRODUCT']) creativeSource?: 'CUSTOM' | 'BANNER' | 'PRODUCT';
  @IsOptional() @IsUUID() assetId?: string | null;
  @IsOptional() @ValidateNested() @Type(() => AdCreativesDto) creatives?: AdCreativesDto;
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsIn(['META', 'GOOGLE', 'TIKTOK', 'OTHER']) platform: 'META' | 'GOOGLE' | 'TIKTOK' | 'OTHER';
  /** Código do link (vira minúsculo, sem espaço). */
  @IsString() @MinLength(2) @MaxLength(60) utmCampaign: string;
  @IsOptional() @IsString() @MaxLength(30) metaCampaignId?: string | null;
  @IsOptional() @IsString() @MaxLength(30) couponCode?: string | null;
  @IsOptional() @IsDay() startsAt?: string | null;
  @IsOptional() @IsDay() endsAt?: string | null;
  @IsOptional() @IsString() @MaxLength(300) notes?: string | null;
  @IsOptional() @IsBoolean() active?: boolean;
}

export class AdMetricRowDto {
  @IsDay() date: string;
  @IsInt() @Min(0) @Max(100_000_000) spendCents: number;
  @IsInt() @Min(0) @Max(1_000_000_000) impressions: number;
  @IsInt() @Min(0) @Max(1_000_000_000) reach: number;
  @IsInt() @Min(0) @Max(1_000_000_000) clicks: number;
}

export class AdMetricsDto {
  @IsArray() @ArrayMaxSize(400) @ValidateNested({ each: true }) @Type(() => AdMetricRowDto) rows: AdMetricRowDto[];
}

export class ImportCsvDto {
  @IsString() @MinLength(5) @MaxLength(500_000) csv: string;
}

export class ReportQuery {
  @IsDay() from: string;
  @IsDay() to: string;
}

export class MonthQuery {
  @Matches(MONTH, { message: 'Mês inválido (use AAAA-MM).' }) month: string;
}

export class MetaAccountDto {
  @IsString() @MaxLength(40) adAccountId: string;
}

export class MetaSyncDto {
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) from?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) to?: string;
}
