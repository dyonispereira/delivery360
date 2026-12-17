import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentTenant, CurrentUser, RequireModule, TenantRoles } from '../access/access.decorators';
import type { AuthUser, TenantContext } from '../access/access.types';
import { AdjustDto, ManualStockMoveDto, StockReportQuery, ProductionDto, PurchaseDto, StockItemDto, UnitChangeQuery, UpdateStockItemDto, WriteOffDto } from './estoque.dto';
import { StockService } from './stock.service';

const UUID = new ParseUUIDPipe();

/** Estoque: itens, compras, produção de preparos, contagem e quanto dá para montar. Dono e gerente. */
@RequireModule('cardapio')
@TenantRoles('OWNER', 'MANAGER')
@Controller('estoque')
export class EstoqueController {
  constructor(private readonly stock: StockService) {}

  @Get('itens')
  list(@CurrentTenant() t: TenantContext) {
    return this.stock.listItems(t.tenantId);
  }

  @Post('itens')
  create(@CurrentTenant() t: TenantContext, @Body() dto: StockItemDto) {
    return this.stock.createItem(t.tenantId, dto);
  }

  @Patch('itens/:id')
  update(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: UpdateStockItemDto) {
    return this.stock.updateItem(t.tenantId, id, dto, u.id);
  }

  /** Prévia da troca de medida: o que converte, quais fichas e preparos mudam, ou por que não dá. */
  @Get('itens/:id/troca-medida')
  unitChange(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Query() q: UnitChangeQuery) {
    return this.stock.unitChangePlan(t.tenantId, id, q.para);
  }

  @Delete('itens/:id')
  @HttpCode(204)
  async remove(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    await this.stock.deleteItem(t.tenantId, u.id, id);
  }

  @Get('itens/:id/movimentos')
  moves(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.stock.moves(t.tenantId, id);
  }

  @Post('itens/:id/contagem')
  adjust(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: AdjustDto) {
    return this.stock.adjust(t.tenantId, u.id, id, dto);
  }

  @Post('itens/:id/movimentos')
  manual(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: ManualStockMoveDto) {
    return this.stock.manualMove(t.tenantId, u.id, id, dto);
  }

  @Get('relatorio')
  report(@CurrentTenant() t: TenantContext, @Query() q: StockReportQuery) {
    return this.stock.report(t.tenantId, q.from, q.to);
  }

  @Post('baixas')
  writeOff(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: WriteOffDto) {
    return this.stock.writeOff(t.tenantId, u.id, dto);
  }

  @Get('baixas')
  writeOffs(@CurrentTenant() t: TenantContext, @Query() q: StockReportQuery) {
    return this.stock.writeOffReport(t.tenantId, q.from, q.to);
  }

  @Get('compras')
  purchases(@CurrentTenant() t: TenantContext) {
    return this.stock.listPurchases(t.tenantId);
  }

  @Post('compras')
  purchase(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: PurchaseDto) {
    return this.stock.purchase(t.tenantId, u.id, dto);
  }

  @Delete('compras/:id')
  cancelPurchase(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.stock.cancelPurchase(t.tenantId, u.id, id);
  }

  @Post('producao')
  produce(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: ProductionDto) {
    return this.stock.produce(t.tenantId, u.id, dto);
  }

  @Get('producao/proporcao')
  proportion(@CurrentTenant() t: TenantContext, @Query() q: StockReportQuery) {
    return this.stock.proportion(t.tenantId, q.from, q.to);
  }

  @Get('montar')
  buildable(@CurrentTenant() t: TenantContext) {
    return this.stock.buildable(t.tenantId);
  }
}
