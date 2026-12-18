import { Body, Controller, Get, Param, ParseUUIDPipe, Put, Query } from '@nestjs/common';
import { lapsedDays, SCORE_BAND_LABELS, type ScoreBand } from '@delivery360/shared';
import { CurrentTenant, CurrentUser, RequireModule, TenantRoles } from '../access/access.decorators';
import type { AuthUser, TenantContext } from '../access/access.types';
import { CustomerScoreWeightsDto } from './cardapio.dto';
import { CustomerWalletService } from './customer-wallet.service';

const UUID = new ParseUUIDPipe();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Carteira de clientes com score: dono e gerente. */
@RequireModule('cardapio')
@TenantRoles('OWNER', 'MANAGER')
@Controller('cardapio/carteira')
export class CustomerWalletController {
  constructor(private readonly wallet: CustomerWalletService) {}

  @Get()
  list(
    @CurrentTenant() t: TenantContext,
    @Query('busca') search?: string,
    @Query('faixa') band?: string,
    @Query('sumidos') lapsed?: string,
    @Query('produto') product?: string,
  ) {
    return this.wallet.list(t.tenantId, search, band && band in SCORE_BAND_LABELS ? (band as ScoreBand) : undefined, {
      lapsedDays: lapsed ? lapsedDays(lapsed) : undefined,
      productId: product && UUID_RE.test(product) ? product : undefined,
    });
  }

  /** Resumão: sumidos há mais de X dias, itens mais pedidos e horário de pico. */
  @Get('resumo')
  summary(@CurrentTenant() t: TenantContext, @Query('dias') days?: string) {
    return this.wallet.summary(t.tenantId, lapsedDays(days));
  }

  @Get('pesos')
  weights(@CurrentTenant() t: TenantContext) {
    return this.wallet.weights(t.tenantId);
  }

  @Put('pesos')
  saveWeights(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: CustomerScoreWeightsDto) {
    return this.wallet.saveWeights(t.tenantId, u.id, dto);
  }

  @Get(':id')
  detail(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.wallet.detail(t.tenantId, id);
  }
}
