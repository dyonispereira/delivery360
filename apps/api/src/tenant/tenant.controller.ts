import { Controller, Get } from '@nestjs/common';
import { CurrentTenant, OpenTo, TenantScoped } from '../access/access.decorators';
import type { TenantContext } from '../access/access.types';
import { PrismaService } from '../prisma/prisma.service';
import { storeTimezone } from '@delivery360/shared';

/** Dados do restaurante atual (cabeçalho x-tenant-id), usados para montar o menu da web e dos apps. */
@TenantScoped()
@OpenTo('WAITER', 'KITCHEN', 'CASHIER')
@Controller('tenant')
export class TenantController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('context')
  async context(@CurrentTenant() tenant: TenantContext) {
    const t = await this.prisma.tenant.findUniqueOrThrow({
      where: { id: tenant.tenantId },
      select: { id: true, name: true, status: true, store: { select: { timezone: true, city: true } } },
    });
    const { store, ...rest } = t;
    // Fuso da loja: a web mostra as horas do painel nele.
    return { ...rest, role: tenant.role, activeModules: tenant.activeModules, timezone: storeTimezone(store) };
  }
}
