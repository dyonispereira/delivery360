import { BadRequestException, Body, Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import { ArrayMaxSize, IsArray, IsString, MaxLength, MinLength } from 'class-validator';
import { CurrentTenant, RequireModule, TenantRoles } from '../access/access.decorators';
import type { TenantContext } from '../access/access.types';
import { ProfitAssistantService } from '../gestao/profit-assistant.service';
import { PrismaService } from '../prisma/prisma.service';
import { whatsappNumber } from './order-messages';
import { WhatsappService } from './whatsapp.service';

export class ProfitQuestionDto {
  @IsString() @MinLength(1) @MaxLength(500) question: string;
}

export class ProfitPhonesDto {
  @IsArray() @ArrayMaxSize(5) @IsString({ each: true }) @MaxLength(20, { each: true }) phones: string[];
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
  ) {}

  @Get()
  async config(@CurrentTenant() t: TenantContext) {
    const store = await this.prisma.store.findUnique({ where: { tenantId: t.tenantId }, select: { profitAssistantPhones: true } });
    const wa = await this.prisma.whatsappAccount.findUnique({ where: { tenantId: t.tenantId }, select: { status: true } });
    return { phones: store?.profitAssistantPhones ?? [], whatsappConnected: wa?.status === 'CONNECTED', usage: await this.assistant.usage(t.tenantId) };
  }

  @Put()
  async setPhones(@CurrentTenant() t: TenantContext, @Body() dto: ProfitPhonesDto) {
    const phones: string[] = [];
    for (const raw of dto.phones.filter((p) => p.trim())) {
      const n = whatsappNumber(raw);
      if (!n) throw new BadRequestException(`Celular inválido: ${raw}. Use DDD + número.`);
      if (!phones.includes(n)) phones.push(n);
    }
    const done = await this.prisma.store.updateMany({ where: { tenantId: t.tenantId }, data: { profitAssistantPhones: phones } });
    if (!done.count) throw new BadRequestException('Cadastre a loja no Cardápio antes de ligar o gerente de lucro.');
    // Liga o recebimento de mensagens no WhatsApp da loja (sem travar o salvar).
    const incoming = phones.length ? await this.whatsapp.enableIncoming(t.tenantId) : 'OFF';
    return { phones, incoming };
  }

  @Post('perguntar')
  @HttpCode(200)
  ask(@CurrentTenant() t: TenantContext, @Body() dto: ProfitQuestionDto) {
    return this.assistant.ask(t.tenantId, dto.question, 'PAINEL');
  }
}
