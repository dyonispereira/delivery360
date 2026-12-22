import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { CurrentTenant, CurrentUser, RequireModule, TenantRoles } from '../access/access.decorators';
import type { AuthUser, TenantContext } from '../access/access.types';
import { CourierSettlementService } from './courier-settlement.service';
import { CourierSettlementDto } from './entregas.dto';

/** Acerto do motoboy: mexe com dinheiro e com o que ele ganha, então só dono e gerente. */
@RequireModule('entregas')
@TenantRoles('OWNER', 'MANAGER')
@Controller('entregas/acertos')
export class CourierSettlementController {
  constructor(private readonly settlements: CourierSettlementService) {}

  @Get()
  view(@CurrentTenant() t: TenantContext) {
    return this.settlements.view(t.tenantId);
  }

  @Post(':courierId')
  @HttpCode(200)
  settle(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('courierId', new ParseUUIDPipe()) courierId: string, @Body() dto: CourierSettlementDto) {
    return this.settlements.settle(t.tenantId, u.id, courierId, dto);
  }
}
