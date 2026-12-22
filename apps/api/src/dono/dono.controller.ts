import { Controller, Get } from '@nestjs/common';
import { CurrentTenant, TenantRoles } from '../access/access.decorators';
import type { TenantContext } from '../access/access.types';
import { DonoService } from './dono.service';

/** App do dono no celular: o dia da loja numa tela (dono e gerente). */
@TenantRoles('OWNER', 'MANAGER')
@Controller('dono')
export class DonoController {
  constructor(private readonly dono: DonoService) {}

  @Get('resumo')
  summary(@CurrentTenant() t: TenantContext) {
    return this.dono.summary(t.tenantId, t.activeModules);
  }
}
