import { Body, Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import { IsBase64, IsBoolean, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { CurrentTenant, CurrentUser, RequireModule, TenantRoles } from '../access/access.decorators';
import type { AuthUser, TenantContext } from '../access/access.types';
import { PaymentAccountsService } from '../payments/payment-accounts.service';
import { PrismaService } from '../prisma/prisma.service';
import { publicWebUrl } from './order-messages';
import { OrderBotService } from './order-bot.service';
import { WhatsappService } from './whatsapp.service';

export class OrderBotDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  /** Montar o pedido na conversa e mandar o Pix. */
  @IsOptional() @IsBoolean() checkout?: boolean;
  /** Ouvir os áudios dos clientes. */
  @IsOptional() @IsBoolean() audio?: boolean;
}

export class OrderBotAudioTestDto {
  /** Gravação do microfone em base64 (até 2 MB de áudio). */
  @IsBase64() @MaxLength(2_800_000) audio: string;
  @IsString() @MaxLength(80) @Matches(/^audio\/(?:ogg|webm|mp4|mpeg|wav|x-m4a|aac)\b/) mimeType: string;
  @IsOptional() @IsBoolean() restart?: boolean;
}

export class OrderBotTestDto {
  @IsString() @MinLength(1) @MaxLength(500) text: string;
  /** Começar a conversa de teste do zero. */
  @IsOptional() @IsBoolean() restart?: boolean;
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
    private readonly payments: PaymentAccountsService,
  ) {}

  @Get()
  async get(@CurrentTenant() t: TenantContext) {
    const store = await this.prisma.store.findUnique({ where: { tenantId: t.tenantId }, select: { orderBotEnabled: true, orderBotCheckout: true, orderBotAudio: true } });
    const facts = store ? await this.bot.facts(t.tenantId, 'https://exemplo.invalid/loja') : null;
    return { enabled: !!store?.orderBotEnabled, checkout: !!store?.orderBotCheckout, audio: !!store?.orderBotAudio, pixReady: !!(await this.payments.gatewayFor(t.tenantId)), suggestion: facts?.suggestion?.name ?? null, usage: await this.bot.usage(t.tenantId) };
  }

  @Put()
  async set(@CurrentTenant() t: TenantContext, @Body() dto: OrderBotDto) {
    const store = await this.prisma.store.update({
      where: { tenantId: t.tenantId },
      data: { orderBotEnabled: dto.enabled, orderBotCheckout: dto.checkout, orderBotAudio: dto.audio },
      select: { orderBotEnabled: true, orderBotCheckout: true, orderBotAudio: true },
    });
    // Liga o recebimento de mensagens no WhatsApp da loja (sem travar o salvar).
    const incoming = dto.enabled === undefined ? null : dto.enabled ? await this.whatsapp.enableIncoming(t.tenantId) : 'OFF';
    return { enabled: store.orderBotEnabled, checkout: store.orderBotCheckout, audio: store.orderBotAudio, incoming };
  }

  /** "Testar o robô": responde como se fosse um cliente, sem mandar nada no WhatsApp. */
  @Post('teste')
  @HttpCode(200)
  async test(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: OrderBotTestDto) {
    return this.bot.preview(t.tenantId, u.id, dto.text, await this.menuUrl(t.tenantId), dto.restart);
  }

  /** "Testar o robô" falando no microfone do aparelho. */
  @Post('teste-audio')
  @HttpCode(200)
  async testAudio(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: OrderBotAudioTestDto) {
    return this.bot.previewAudio(t.tenantId, u.id, { data: Buffer.from(dto.audio, 'base64'), mimeType: dto.mimeType }, await this.menuUrl(t.tenantId), dto.restart);
  }

  private async menuUrl(tenantId: string) {
    const store = await this.prisma.store.findUniqueOrThrow({ where: { tenantId }, select: { slug: true } });
    const menu = new URL(`${publicWebUrl() ?? 'https://app.restora360.com.br'}/loja/${encodeURIComponent(store.slug)}`);
    menu.searchParams.set('utm_source', 'whatsapp');
    menu.searchParams.set('utm_campaign', 'robo');
    return menu.href;
  }
}
