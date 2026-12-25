import { Body, Controller, Delete, Get, HttpCode, Param, ParseEnumPipe, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { EntryStatus, EntryType } from '@prisma/client';
import { MODULES } from '@delivery360/shared';
import { CurrentTenant, CurrentUser, RequireModule, TenantRoles } from '../access/access.decorators';
import type { AuthUser, TenantContext } from '../access/access.types';
import { AccountDto, EntryDto, FinanceSettingsDto, MarginQuery, OpMonthQuery, PayDto, PayManyDto, PayoutDto, PeriodQuery, UpdateAccountDto, UpdateEntryDto } from './gestao.dto';
import { GestaoService } from './gestao.service';
import { IndicadoresService } from './indicadores.service';
import { CmvPanelService } from './cmv-panel.service';
import { PromocoesService } from './promocoes.service';

const UUID = new ParseUUIDPipe();
const TYPES: EntryType[] = ['RECEIVABLE', 'PAYABLE'];
const STATUSES = ['OPEN', 'PAID', 'CANCELLED', 'OVERDUE'] as const;

/** Financeiro é assunto do dono e do gerente: a equipe (STAFF) não vê. */
@RequireModule('gestao')
@TenantRoles('OWNER', 'MANAGER')
@Controller('gestao')
export class GestaoController {
  constructor(
    private readonly gestao: GestaoService,
    private readonly indicadores: IndicadoresService,
    private readonly promocoes: PromocoesService,
    private readonly cmv: CmvPanelService,
  ) {}

  @Get('status')
  status(@CurrentTenant() t: TenantContext) {
    return { module: MODULES.gestao.code, tenantId: t.tenantId, ok: true };
  }

  @Get('summary')
  summary(@CurrentTenant() t: TenantContext) {
    return this.gestao.summary(t.tenantId);
  }

  @Get('dre')
  dre(@CurrentTenant() t: TenantContext, @Query() q: PeriodQuery) {
    return this.gestao.dre(t.tenantId, q.from, q.to);
  }

  /** Indicadores do período: vendas por origem, ticket, horários, dias, resultado e curva ABC. */
  @Get('indicadores')
  indicators(@CurrentTenant() t: TenantContext, @Query() q: PeriodQuery) {
    return this.indicadores.indicators(t.tenantId, q.from, q.to);
  }

  /** Entregas do período: por dia, semana e mês, ranking de motoboys e bairros. */
  @Get('indicadores/entregas')
  deliveryIndicators(@CurrentTenant() t: TenantContext, @Query() q: PeriodQuery) {
    return this.indicadores.deliveries(t.tenantId, q.from, q.to);
  }

  @Get('products-margin')
  productsMargin(@CurrentTenant() t: TenantContext, @Query() q: MarginQuery) {
    return this.gestao.productsMargin(t.tenantId, q.from, q.to, q.channel);
  }

  /** Painel de CMV por prato: foto, custo, o que sobra, grupo do prato e comparação com o período anterior. */
  @Get('painel-cmv')
  cmvPanel(@CurrentTenant() t: TenantContext, @Query() q: MarginQuery) {
    return this.cmv.panel(t.tenantId, q.from, q.to, q.channel);
  }

  /** Alerta de prejuízo: itens vendidos abaixo do custo no período (desconto, comissão, taxas e ficha técnica), por canal. */
  @Get('prejuizo')
  promoLoss(@CurrentTenant() t: TenantContext, @Query() q: PeriodQuery) {
    return this.promocoes.loss(t.tenantId, q.from, q.to);
  }

  /** Base do simulador de promoção: produtos (preço por canal e custo), taxas dos apps e imposto. */
  @Get('simulador-promocao')
  promoSimulator(@CurrentTenant() t: TenantContext) {
    return this.promocoes.simulatorBase(t.tenantId);
  }

  /** Resultado por canal de venda (loja, iFood, 99Food, Keeta) e o que cada app tem para repassar. */
  @Get('channels')
  channels(@CurrentTenant() t: TenantContext, @Query() q: PeriodQuery) {
    return this.gestao.channels(t.tenantId, q.from, q.to);
  }

  @Post('channels/:channel/payout')
  @HttpCode(200)
  payout(
    @CurrentTenant() t: TenantContext,
    @CurrentUser() user: AuthUser,
    @Param('channel', new ParseEnumPipe({ IFOOD: 'IFOOD', FOOD99: 'FOOD99', KEETA: 'KEETA' })) channel: 'IFOOD' | 'FOOD99' | 'KEETA',
    @Body() dto: PayoutDto,
  ) {
    return this.gestao.registerPayout(t.tenantId, user.id, channel, dto.until, dto.paidAt);
  }

  @Get('settings')
  settings(@CurrentTenant() t: TenantContext) {
    return this.gestao.settings(t.tenantId);
  }

  /** Despesas e vendas de um mês (padrão: o passado) para preencher o custo operacional. */
  @Get('custo-operacional/apurado')
  opCost(@CurrentTenant() t: TenantContext, @Query() q: OpMonthQuery) {
    return this.gestao.opCostFromDre(t.tenantId, q.mes);
  }

  @Put('settings')
  updateSettings(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: FinanceSettingsDto) {
    return this.gestao.updateSettings(t.tenantId, u.id, dto);
  }

  @Get('accounts')
  accounts(@CurrentTenant() t: TenantContext) {
    return this.gestao.accounts(t.tenantId);
  }

  @Post('accounts')
  createAccount(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: AccountDto) {
    return this.gestao.createAccount(t.tenantId, u.id, dto);
  }

  @Patch('accounts/:id')
  updateAccount(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: UpdateAccountDto) {
    return this.gestao.updateAccount(t.tenantId, u.id, id, dto);
  }

  @Get('entries')
  entries(
    @CurrentTenant() t: TenantContext,
    @Query('type') type?: string,
    @Query('status') status?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('accountId') accountId?: string,
    @Query('search') search?: string,
    @Query('page') page?: string,
  ) {
    const date = (d?: string) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : undefined);
    return this.gestao.entries(t.tenantId, {
      page: /^\d{1,6}$/.test(page ?? '') ? Number(page) : undefined,
      type: TYPES.includes(type as EntryType) ? (type as EntryType) : undefined,
      status: (STATUSES as readonly string[]).includes(status ?? '') ? (status as EntryStatus | 'OVERDUE') : undefined,
      from: date(from),
      to: date(to),
      accountId: accountId && /^[0-9a-f-]{36}$/i.test(accountId) ? accountId : undefined,
      search: search?.trim().slice(0, 80) || undefined,
    });
  }

  @Post('entries')
  create(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: EntryDto) {
    return this.gestao.createEntry(t.tenantId, u.id, dto);
  }

  @Patch('entries/:id')
  update(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: UpdateEntryDto) {
    return this.gestao.updateEntry(t.tenantId, u.id, id, dto);
  }

  @Post('entries/:id/pay')
  @HttpCode(200)
  pay(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: PayDto) {
    return this.gestao.pay(t.tenantId, u.id, [id], dto);
  }

  @Post('entries/pay-many')
  @HttpCode(200)
  payMany(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: PayManyDto) {
    return this.gestao.pay(t.tenantId, u.id, [...new Set(dto.ids)], dto);
  }

  @Post('entries/:id/reopen')
  @HttpCode(200)
  reopen(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.gestao.reopen(t.tenantId, u.id, id);
  }

  @Delete('entries/:id')
  cancel(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.gestao.cancel(t.tenantId, u.id, id);
  }
}
