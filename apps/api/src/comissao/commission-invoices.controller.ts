import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { CurrentTenant, TenantRoles, TenantScoped } from '../access/access.decorators';
import type { TenantContext } from '../access/access.types';
import { CommissionBillingService } from './commission-billing.service';

/** O dono vê as faturas da Delivery360 e o relatório das vendas de cada uma. */
@TenantScoped()
@TenantRoles('OWNER', 'MANAGER')
@Controller('commission-invoices')
export class CommissionInvoicesController {
  constructor(private readonly billing: CommissionBillingService) {}

  @Get()
  list(@CurrentTenant() t: TenantContext) {
    return this.billing.forTenant(t.tenantId);
  }

  @Get(':id')
  detail(@CurrentTenant() t: TenantContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.billing.detail(id, t.tenantId);
  }
}
