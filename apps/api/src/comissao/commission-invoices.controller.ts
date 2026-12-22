import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentTenant, CurrentUser, TenantRoles, TenantScoped } from '../access/access.decorators';
import type { AuthUser, TenantContext } from '../access/access.types';
import { ClientIp } from '../core/client-ip';
import { CommissionBillingService } from './commission-billing.service';
import { LimitCardDto, LimitPixDto } from './free-plan.dto';
import { FreePlanService } from './free-plan.service';

/** O dono vê as faturas da Restora360 e o relatório das vendas de cada uma. No plano grátis, vê o uso e paga ao chegar no limite. */
@TenantScoped()
@TenantRoles('OWNER', 'MANAGER')
@Controller('commission-invoices')
export class CommissionInvoicesController {
  constructor(
    private readonly billing: CommissionBillingService,
    private readonly freePlan: FreePlanService,
  ) {}

  @Get()
  list(@CurrentTenant() t: TenantContext) {
    return this.billing.forTenant(t.tenantId);
  }

  /** Uso do plano grátis neste mês (`limit: null` = o plano não tem limite de pedidos). */
  @Get('limite')
  async limit(@CurrentTenant() t: TenantContext) {
    return { limit: await this.freePlan.status(t.tenantId) };
  }

  /** Gera (ou troca) a cobrança para Pix e devolve o QR Code. */
  @Post('limite/pix')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  limitPix(@CurrentTenant() t: TenantContext, @Body() dto: LimitPixDto) {
    return this.freePlan.pix(t.tenantId, dto.months);
  }

  /** Paga no cartão, em uma vez. */
  @Post('limite/cartao')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async limitCard(@CurrentTenant() t: TenantContext, @CurrentUser() user: AuthUser, @Body() { months, ...card }: LimitCardDto, @ClientIp() ip: string) {
    return { status: await this.freePlan.card(t.tenantId, user.id, months, card, ip) };
  }

  /** A tela pergunta de tempos em tempos se o pagamento já caiu. */
  @Post('limite/conferir')
  @HttpCode(200)
  async limitCheck(@CurrentTenant() t: TenantContext) {
    return { limit: await this.freePlan.refresh(t.tenantId) };
  }

  @Get(':id')
  detail(@CurrentTenant() t: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.billing.detail(id, t.tenantId);
  }
}
