import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { BadRequestException } from '@nestjs/common';
import { isStation, type ProductionStation } from '@delivery360/shared';
import { CurrentTenant, CurrentUser, OpenTo, RequireModule, TenantRoles } from '../access/access.decorators';
import type { AuthUser, TenantContext } from '../access/access.types';
import { ProductionService } from './production.service';
import { PrintClaimDto, PrintFailedDto, ProductionSettingsDto, StationRuleDto } from './production.dto';

const UUID = new ParseUUIDPipe();

function station(v: string): ProductionStation {
  const s = v.toUpperCase();
  if (!isStation(s)) throw new BadRequestException('Estação: cozinha (KITCHEN) ou bar (BAR).');
  return s;
}

/**
 * Produção por estação (cozinha e bar): configuração e o preparo de cada estação.
 * Configurar: dono e gerente. Preparar e imprimir: qualquer pessoa do restaurante (como a tela da cozinha).
 */
@RequireModule('cardapio')
@Controller('cardapio')
export class ProductionController {
  constructor(private readonly production: ProductionService) {}

  @OpenTo('KITCHEN')
  @Get('producao')
  settings(@CurrentTenant() t: TenantContext) {
    return this.production.settings(t.tenantId);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Put('producao')
  update(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: ProductionSettingsDto) {
    return this.production.updateSettings(t.tenantId, u.id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Put('producao/categorias/:id')
  category(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: StationRuleDto) {
    return this.production.setCategoryStation(t.tenantId, u.id, id, dto.station ?? null);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Put('producao/produtos/:id')
  product(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: StationRuleDto) {
    return this.production.setProductStation(t.tenantId, u.id, id, dto.station ?? null);
  }

  @OpenTo('KITCHEN')
  @Post('orders/:id/estacoes/:station/iniciar')
  @HttpCode(200)
  start(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Param('station') s: string) {
    return this.production.start(t.tenantId, u.id, id, station(s));
  }

  @OpenTo('KITCHEN')
  @Post('orders/:id/estacoes/:station/pronto')
  @HttpCode(200)
  ready(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Param('station') s: string) {
    return this.production.ready(t.tenantId, u.id, id, station(s));
  }

  @OpenTo('KITCHEN')
  @Post('orders/:id/estacoes/:station/desfazer-pronto')
  @HttpCode(200)
  undo(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Param('station') s: string) {
    return this.production.undoReady(t.tenantId, id, station(s));
  }

  /** Comanda da estação: automática (só a primeira tela imprime) ou reimpressão escolhida pelo operador. */
  @OpenTo('KITCHEN')
  @Post('orders/:id/estacoes/:station/imprimir')
  @HttpCode(200)
  print(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Param('station') s: string, @Body() dto: PrintClaimDto) {
    return this.production.claimPrint(t.tenantId, id, station(s), dto.reprint === true);
  }

  @OpenTo('KITCHEN')
  @Post('orders/:id/estacoes/:station/falha-impressao')
  @HttpCode(200)
  failed(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Param('station') s: string, @Body() dto: PrintFailedDto) {
    return this.production.printFailed(t.tenantId, id, station(s), dto.reason);
  }

  @OpenTo('KITCHEN')
  @Post('orders/:id/estacoes/:station/aviso-cancelado')
  @HttpCode(200)
  cancelNotice(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Param('station') s: string) {
    return this.production.claimCancelNotice(t.tenantId, id, station(s));
  }
}
