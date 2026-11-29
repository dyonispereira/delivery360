import { Body, Controller, Get, Param, ParseUUIDPipe, Put, Query } from '@nestjs/common';
import { CurrentUser, StaffOnly } from '../access/access.decorators';
import type { AuthUser } from '../access/access.types';
import { CommissionAdminService } from './commission-admin.service';
import { CommissionRateDto, TenantCommissionDto } from './commission.dto';

/** Comissão da Delivery360 (split do Asaas). Só o super admin mexe em dinheiro da rede. */
@StaffOnly('SUPER_ADMIN')
@Controller('admin/commission')
export class CommissionController {
  constructor(private readonly svc: CommissionAdminService) {}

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
}
