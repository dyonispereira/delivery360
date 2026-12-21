import { Body, Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import { IsBoolean, IsString, MaxLength, MinLength } from 'class-validator';
import { CurrentTenant, RequireModule, TenantRoles } from '../access/access.decorators';
import type { TenantContext } from '../access/access.types';
import { PrismaService } from '../prisma/prisma.service';
import { publicWebUrl } from './order-messages';
import { OrderBotService } from './order-bot.service';
import { WhatsappService } from './whatsapp.service';

export class OrderBotDto {
  @IsBoolean() enabled: boolean;
}

export class OrderBotTestDto {
  @IsString() @MinLength(1) @MaxLength(500) text: string;
}

/** Robô de pedidos no WhatsApp da loja: liga/desliga e mostra o uso. */
@RequireModule('cardapio')
@TenantRoles('OWNER', 'MANAGER')
@Controller('cardapio/whatsapp/robo')
export class OrderBotController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly bot: OrderBotService,
    private readonly whatsapp: WhatsappService,
  ) {}

  @Get()
  async get(@CurrentTenant() t: TenantContext) {
    const store = await this.prisma.store.findUnique({ where: { tenantId: t.tenantId }, select: { orderBotEnabled: true } });
    const facts = store ? await this.bot.facts(t.tenantId, 'https://exemplo.invalid/loja') : null;
    return { enabled: !!store?.orderBotEnabled, suggestion: facts?.suggestion?.name ?? null, usage: await this.bot.usage(t.tenantId) };
  }

  @Put()
  async set(@CurrentTenant() t: TenantContext, @Body() dto: OrderBotDto) {
    await this.prisma.store.updateMany({ where: { tenantId: t.tenantId }, data: { orderBotEnabled: dto.enabled } });
    // Liga o recebimento de mensagens no WhatsApp da loja (sem travar o salvar).
    const incoming = dto.enabled ? await this.whatsapp.enableIncoming(t.tenantId) : 'OFF';
    return { enabled: dto.enabled, incoming };
  }

  /** "Testar o robô": responde como se fosse um cliente, sem mandar nada no WhatsApp. */
  @Post('teste')
  @HttpCode(200)
  async test(@CurrentTenant() t: TenantContext, @Body() dto: OrderBotTestDto) {
    const store = await this.prisma.store.findUniqueOrThrow({ where: { tenantId: t.tenantId }, select: { slug: true } });
    const menu = new URL(`${publicWebUrl() ?? 'https://app.restora360.com.br'}/loja/${encodeURIComponent(store.slug)}`);
    menu.searchParams.set('utm_source', 'whatsapp');
    menu.searchParams.set('utm_campaign', 'robo');
    return this.bot.preview(t.tenantId, dto.text, menu.href);
  }
}
