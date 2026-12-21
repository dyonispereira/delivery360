import { BadRequestException, Body, Controller, Header, HttpCode, Post, StreamableFile } from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { diagnose } from '@delivery360/shared';
import { CurrentUser, StaffOnly } from '../access/access.decorators';
import type { AuthUser } from '../access/access.types';
import { localDate } from '../gestao/chart';
import { PrismaService } from '../prisma/prisma.service';
import { diagnosisPdf } from './diagnostico-pdf';
import { readIfoodSheet } from './ifood-sheet';

const MAX = 2_000_000_000;

export class SheetDto {
  @IsString() @MaxLength(200) fileName: string;
  /** Arquivo em base64 (até ~3,5 MB). */
  @IsString() @MinLength(4) @MaxLength(4_800_000) @Matches(/^[A-Za-z0-9+/=\s]+$/) dataBase64: string;
}

export class TotalsDto {
  @IsInt() @Min(0) @Max(1_000_000) orders: number;
  @IsInt() @Min(1) @Max(366) days: number;
  @IsInt() @Min(0) @Max(MAX) grossCents: number;
  @IsInt() @Min(0) @Max(MAX) commissionCents: number;
  @IsInt() @Min(0) @Max(MAX) paymentFeeCents: number;
  @IsInt() @Min(0) @Max(MAX) storePromoCents: number;
  @IsInt() @Min(0) @Max(MAX) monthlyFeeCents: number;
}

export class DiagnosisDto {
  @IsString() @MinLength(2) @MaxLength(120) restaurant: string;
  @ValidateNested() @Type(() => TotalsDto) totals: TotalsDto;
  /** Parte dos pedidos no canal próprio (100 = 1%). */
  @IsOptional() @IsInt() @Min(500) @Max(10_000) migrateBps?: number;
}

/** Diagnóstico de lucro grátis: o vendedor sobe a planilha do iFood do restaurante e gera o PDF. Nada fica gravado. */
@StaffOnly('SUPER_ADMIN', 'SELLER')
@Controller('sales/diagnostico')
export class DiagnosticoController {
  constructor(private readonly prisma: PrismaService) {}

  @Post('planilha')
  @HttpCode(200)
  async sheet(@Body() dto: SheetDto) {
    const buf = Buffer.from(dto.dataBase64, 'base64');
    if (!buf.length) throw new BadRequestException('Arquivo vazio.');
    try {
      return await readIfoodSheet(buf, dto.fileName);
    } catch (e) {
      throw new BadRequestException(e instanceof Error ? e.message : 'Não consegui ler a planilha.');
    }
  }

  @Post('calcular')
  @HttpCode(200)
  calc(@Body() dto: DiagnosisDto) {
    return diagnose(dto.totals, { migrateBps: dto.migrateBps });
  }

  @Post('pdf')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async pdf(@CurrentUser() actor: AuthUser, @Body() dto: DiagnosisDto) {
    const seller = await this.prisma.user.findUnique({ where: { id: actor.id }, select: { name: true } });
    const migrateBps = dto.migrateBps ?? 3000;
    const d = diagnose(dto.totals, { migrateBps });
    const pdf = await diagnosisPdf({ restaurant: dto.restaurant.trim(), seller: seller?.name ?? 'Restora360', date: localDate(new Date()).split('-').reverse().join('/'), totals: dto.totals, d, migrateBps });
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: 'attachment; filename="diagnostico-de-lucro.pdf"' });
  }
}
