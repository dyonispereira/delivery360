import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { CurrentUser, StaffOnly } from '../access/access.decorators';
import type { AuthUser } from '../access/access.types';
import { CommissionAdminService } from './commission-admin.service';
import { BillingSettingsDto, CloseMonthDto, RecalculateMonthDto, CommissionRateDto, TenantCommissionDto } from './commission.dto';
import { CommissionBillingService } from '../comissao/commission-billing.service';

/** Comissão da Restora360 (split do Asaas). Só o super admin mexe em dinheiro da rede. */
@StaffOnly('SUPER_ADMIN')
@Controller('admin/commission')
export class CommissionController {
  constructor(
    private readonly svc: CommissionAdminService,
    private readonly billing: CommissionBillingService,
  ) {}

  @Get()
  settings() {
    return this.svc.settings();
  }

  @Put()
  setDefault(@CurrentUser() actor: AuthUser, @Body() dto: CommissionRateDto) {
    return this.svc.setDefault(actor, dto);
  }

  @Put('tenants/:id')
  setTenant(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TenantCommissionDto) {
    return this.svc.setTenant(actor, id, dto);
  }

  @Get('report')
  report(@Query('from') from: string, @Query('to') to: string) {
    return this.svc.report(from ?? '', to ?? '');
  }

  // ---------- Fatura mensal (vendas fora do Asaas) ----------

  @Get('billing/settings')
  billingSettings() {
    return this.billing.settings();
  }

  @Put('billing/settings')
  setBillingSettings(@CurrentUser() actor: AuthUser, @Body() dto: BillingSettingsDto) {
    return this.billing.setSettings(actor.id, dto);
  }

  @Get('billing/preview')
  preview(@Query('month') month: string) {
    return this.billing.preview(month ?? '');
  }

  @Post('billing/close')
  close(@CurrentUser() actor: AuthUser, @Body() dto: CloseMonthDto) {
    return this.billing.generate(actor.id, dto.month);
  }

  /** Corrigiu um cadastro errado: recalcula a mensalidade de um mês encerrado com o plano e os módulos de hoje. */
  @Post('billing/recalculate')
  @HttpCode(200)
  recalculate(@CurrentUser() actor: AuthUser, @Body() dto: RecalculateMonthDto) {
    return this.billing.unfreeze(actor.id, dto.tenantId, dto.month);
  }

  @Post('billing/refresh')
  @HttpCode(200)
  refresh() {
    return this.billing.refresh();
  }

  @Get('invoices')
  invoices(@Query('month') month?: string) {
    return this.billing.list(month || undefined);
  }

  @Get('invoices/:id')
  invoice(@Param('id', ParseUUIDPipe) id: string) {
    return this.billing.detail(id);
  }

  @Post('invoices/:id/send')
  @HttpCode(200)
  send(@Param('id', ParseUUIDPipe) id: string) {
    return this.billing.resend(id);
  }

  @Post('invoices/:id/paid')
  @HttpCode(200)
  paid(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.billing.payOutside(id, actor.id);
  }

  @Post('invoices/:id/cancel')
  @HttpCode(200)
  cancel(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.billing.cancel(id, actor.id);
  }
}
