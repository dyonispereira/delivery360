import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import { CurrentTenant, CurrentUser, Public, RequireModule, TenantRoles } from '../access/access.decorators';
import type { AuthUser, TenantContext } from '../access/access.types';
import { AUDIENCES, AUTOMATIONS, type Audience, type AutomationKind } from './marketing-rules';
import { MarketingService } from './marketing.service';

export class CampaignDto {
  @IsString() @MinLength(2, { message: 'Dê um nome para a campanha.' }) @MaxLength(80) name: string;
  @IsString() @MinLength(5, { message: 'Escreva a mensagem.' }) @MaxLength(1000, { message: 'Mensagem com no máximo 1.000 letras.' }) message: string;
  @IsIn(AUDIENCES) audience: Audience;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(365) days?: number;
  @IsOptional() @IsString() @MaxLength(40) couponCode?: string | null;
}
export class PreviewDto {
  @IsString() @MaxLength(1000) message: string;
  @IsIn(AUDIENCES) audience: Audience;
  @IsOptional() @IsInt() @Min(1) @Max(365) days?: number;
  @IsOptional() @IsString() @MaxLength(40) couponCode?: string | null;
}
export class AutomationDto {
  @IsBoolean() enabled: boolean;
  @IsString() @MinLength(5, { message: 'Escreva a mensagem.' }) @MaxLength(1000) message: string;
  @IsOptional() @IsString() @MaxLength(40) couponCode?: string | null;
  @IsOptional() @IsInt() @Min(7, { message: 'Cliente sumido: de 7 a 180 dias.' }) @Max(180, { message: 'Cliente sumido: de 7 a 180 dias.' }) days?: number;
  @IsOptional() @IsInt() @Min(15, { message: 'Avaliação: de 15 minutos a 12 horas depois.' }) @Max(720, { message: 'Avaliação: de 15 minutos a 12 horas depois.' }) delayMinutes?: number;
}
export class OptOutDto {
  @IsBoolean() optOut: boolean;
}

/** WhatsApp marketing do restaurante: campanhas e mensagens automáticas. */
@RequireModule('cardapio')
@TenantRoles('OWNER', 'MANAGER')
@Controller('cardapio/whatsapp/marketing')
export class MarketingController {
  constructor(private readonly marketing: MarketingService) {}

  /** Quantos clientes autorizaram ofertas (sem nomes nem telefones). */
  @Get('consent')
  consent(@CurrentTenant() t: TenantContext) {
    return this.marketing.consentSummary(t.tenantId);
  }

  @Get('campaigns')
  list(@CurrentTenant() t: TenantContext) {
    return this.marketing.listCampaigns(t.tenantId);
  }

  @Post('preview')
  @HttpCode(200)
  preview(@CurrentTenant() t: TenantContext, @Body() dto: PreviewDto) {
    return this.marketing.preview(t.tenantId, dto);
  }

  @Post('campaigns')
  create(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: CampaignDto) {
    return this.marketing.createCampaign(t.tenantId, u.id, dto);
  }

  @Put('campaigns/:id')
  update(@CurrentTenant() t: TenantContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CampaignDto) {
    return this.marketing.updateCampaign(t.tenantId, id, dto);
  }

  @Delete('campaigns/:id')
  remove(@CurrentTenant() t: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.marketing.deleteCampaign(t.tenantId, id);
  }

  @Post('campaigns/:id/send')
  @HttpCode(200)
  send(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.marketing.sendCampaign(t.tenantId, u.id, id);
  }

  @Post('campaigns/:id/cancel')
  @HttpCode(200)
  cancel(@CurrentTenant() t: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.marketing.cancelCampaign(t.tenantId, id);
  }

  @Get('automations')
  automations(@CurrentTenant() t: TenantContext) {
    return this.marketing.automations(t.tenantId);
  }

  @Put('automations/:kind')
  saveAutomation(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('kind') kind: string, @Body() dto: AutomationDto) {
    if (!AUTOMATIONS.includes(kind as AutomationKind)) throw new NotFoundException('Automação não encontrada.');
    return this.marketing.saveAutomation(t.tenantId, u.id, kind as AutomationKind, dto);
  }
}

/** Link "não quero mais receber" que vai no fim de cada mensagem. */
@Public()
@Controller('public/whatsapp/sair')
export class OptOutController {
  constructor(private readonly marketing: MarketingService) {}

  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 20, ttl: 60_000 } })
  @Get(':token')
  info(@Param('token') token: string) {
    return this.marketing.optOutInfo(token);
  }

  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 20, ttl: 60_000 } })
  @Post(':token')
  @HttpCode(200)
  set(@Param('token') token: string, @Body() dto: OptOutDto) {
    return this.marketing.setOptOut(token, dto.optOut);
  }
}
