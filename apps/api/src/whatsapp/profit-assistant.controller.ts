import { BadRequestException, Body, Controller, Get, HttpCode, Post, Put, Query, Res } from '@nestjs/common';
import { PROFIT_MENU } from '@delivery360/shared';
import { ArrayMaxSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';
import type { Response } from 'express';
import { CurrentTenant, RequireModule, TenantRoles } from '../access/access.decorators';
import type { TenantContext } from '../access/access.types';
import { ProfitAssistantService } from '../gestao/profit-assistant.service';
import { PrismaService } from '../prisma/prisma.service';
import { whatsappNumber } from './order-messages';
import { ProfitMenuService } from './profit-menu.service';
import { WhatsappService } from './whatsapp.service';

export class ProfitQuestionDto {
  @IsString() @MinLength(1) @MaxLength(500) question: string;
}

export class ProfitPhonesDto {
  @IsArray() @ArrayMaxSize(5) @IsString({ each: true }) @MaxLength(20, { each: true }) phones: string[];
  /** Menu diário em imagem para esses celulares. */
  @IsOptional() @IsBoolean() menuEnabled?: boolean;
  /** Hora do envio, no relógio da loja. */
  @IsOptional() @IsInt() @Min(6) @Max(20) menuHour?: number;
}

/** Gerente de lucro: perguntas do dono (painel e WhatsApp) e os celulares autorizados. */
@RequireModule('gestao')
@TenantRoles('OWNER', 'MANAGER')
@Controller('gestao/gerente')
export class ProfitAssistantController {
  constructor(
    private readonly assistant: ProfitAssistantService,
    private readonly whatsapp: WhatsappService,
    private readonly prisma: PrismaService,
    private readonly menu: ProfitMenuService,
  ) {}

  @Get()
  async config(@CurrentTenant() t: TenantContext) {
    const store = await this.prisma.store.findUnique({ where: { tenantId: t.tenantId }, select: { profitAssistantPhones: true, profitMenuEnabled: true, profitMenuHour: true } });
    const wa = await this.prisma.whatsappAccount.findUnique({ where: { tenantId: t.tenantId }, select: { status: true } });
    return { phones: store?.profitAssistantPhones ?? [], menuEnabled: store?.profitMenuEnabled ?? true, menuHour: store?.profitMenuHour ?? 9, whatsappConnected: wa?.status === 'CONNECTED', usage: await this.assistant.usage(t.tenantId) };
  }

  @Put()
  async setPhones(@CurrentTenant() t: TenantContext, @Body() dto: ProfitPhonesDto) {
    const phones: string[] = [];
    for (const raw of dto.phones.filter((p) => p.trim())) {
      const n = whatsappNumber(raw);
      if (!n) throw new BadRequestException(`Celular inválido: ${raw}. Use DDD + número.`);
      if (!phones.includes(n)) phones.push(n);
    }
    const done = await this.prisma.store.updateMany({ where: { tenantId: t.tenantId }, data: { profitAssistantPhones: phones, profitMenuEnabled: dto.menuEnabled, profitMenuHour: dto.menuHour } });
    if (!done.count) throw new BadRequestException('Cadastre a loja no Cardápio antes de ligar o gerente de lucro.');
    // Liga o recebimento de mensagens no WhatsApp da loja (sem travar o salvar).
    const incoming = phones.length ? await this.whatsapp.enableIncoming(t.tenantId) : 'OFF';
    return { phones, incoming };
  }

  /** Prévia do que chega no WhatsApp: sem `opcao` = o menu; 1 a 15 = o resumo daquela opção. Não envia nada. */
  @Get('imagem.jpg')
  async image(@CurrentTenant() t: TenantContext, @Query('opcao') option: string | undefined, @Res() res: Response) {
    const n = Number(option || 0);
    if (!Number.isInteger(n) || n < 0 || n > PROFIT_MENU.length) throw new BadRequestException(`Escolha uma opção de 1 a ${PROFIT_MENU.length}.`);
    let jpg: Buffer;
    if (!n) jpg = await this.menu.menuImage(t.tenantId);
    else {
      const { ready } = await this.assistant.respond(t.tenantId, PROFIT_MENU[n - 1].question, 'PAINEL');
      jpg = await this.menu.answerImage(t.tenantId, ready!);
    }
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store' });
    res.end(jpg);
  }

  @Post('menu/enviar')
  @HttpCode(200)
  sendMenu(@CurrentTenant() t: TenantContext) {
    return this.menu.sendNow(t.tenantId);
  }

  @Post('perguntar')
  @HttpCode(200)
  ask(@CurrentTenant() t: TenantContext, @Body() dto: ProfitQuestionDto) {
    return this.assistant.ask(t.tenantId, dto.question, 'PAINEL');
  }
}
