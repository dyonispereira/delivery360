import { Controller, Get } from '@nestjs/common';
import { CurrentTenant, RequireModule, TenantRoles } from '../access/access.decorators';
import type { TenantContext } from '../access/access.types';
import { IfoodSavingsService } from './ifood-savings.service';

/** Economia com o iFood (Home): dono e gerente. */
@RequireModule('cardapio')
@TenantRoles('OWNER', 'MANAGER')
@Controller('cardapio/economia-ifood')
export class IfoodSavingsController {
  constructor(private readonly savings: IfoodSavingsService) {}

  @Get()
  summary(@CurrentTenant() t: TenantContext) {
    return this.savings.summary(t.tenantId);
  }
}
