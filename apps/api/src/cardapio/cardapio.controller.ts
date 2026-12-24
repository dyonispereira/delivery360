import { SharedLocationService } from './shared-location.service';
import { OrderReturnService } from './order-return.service';
import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, ParseEnumPipe, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { OrderStatus } from '@prisma/client';
import { CurrentTenant, CurrentUser, OpenTo, RequireModule, TenantRoles } from '../access/access.decorators';
import type { AuthUser, TenantContext } from '../access/access.types';
import { CatalogService } from './catalog.service';
import {
  CampaignParticipationDto,
  CategoryDto,
  ComboDto,
  CouponDto,
  UpdateCouponDto,
  OptionDto,
  OptionGroupDto,
  CopyOptionGroupDto,
  PrepDto,
  ProductDto,
  UpdateCategoryDto,
  UpdateOptionDto,
  UpdateOptionGroupDto,
  UpdateOrderStatusDto,
  ReturnTreatmentDto,
  SharedLocationDto,
  UpdateProductDto,
  UpdateStoreDto,
  DigitalMenuDto,
  UpdateZoneDto,
  ZoneDto,
  ReorderDto,
} from './cardapio.dto';
import { OrdersService } from './orders.service';
import { kitchenView } from './kitchen-view';
import { CouponsService } from './coupons.service';
import { CombosService } from './combos.service';
import { PrepsService } from './preps.service';
import { CampaignsService } from './campaigns.service';
import { ProductionService } from './production.service';
import { isStation, isStoreBoss } from '@delivery360/shared';

const UUID = new ParseUUIDPipe();

/**
 * Sistema do restaurante: cardápio, loja e pedidos.
 * Leitura: qualquer usuário do restaurante. Alteração: dono e gerente (e a nossa equipe).
 */
@RequireModule('cardapio')
@Controller('cardapio')
export class CardapioManageController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly orders: OrdersService,
    private readonly coupons: CouponsService,
    private readonly combos: CombosService,
    private readonly preps: PrepsService,
    private readonly campaigns: CampaignsService,
    private readonly production: ProductionService,
    private readonly orderReturn: OrderReturnService,
    private readonly sharedLocation: SharedLocationService,
  ) {}

  @OpenTo('CASHIER')
  @Get('store')
  getStore(@CurrentTenant() t: TenantContext) {
    return this.catalog.getStore(t.tenantId).then((s) => this.catalog.withHours(s));
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Put('store')
  updateStore(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: UpdateStoreDto) {
    return this.catalog.updateStore(t.tenantId, u.id, dto);
  }

  /** Botão "Abrir / Fechar cardápio digital" da Home: estado salvo e o que vale agora. */
  @Get('store/digital-menu')
  digitalMenu(@CurrentTenant() t: TenantContext) {
    return this.catalog.digitalMenu(t.tenantId);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Put('store/digital-menu')
  setDigitalMenu(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: DigitalMenuDto) {
    return this.catalog.setDigitalMenu(t.tenantId, u.id, dto.paused);
  }

  @Get('zones')
  listZones(@CurrentTenant() t: TenantContext) {
    return this.catalog.listZones(t.tenantId);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('zones')
  createZone(@CurrentTenant() t: TenantContext, @Body() dto: ZoneDto) {
    return this.catalog.createZone(t.tenantId, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Patch('zones/:id')
  updateZone(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Body() dto: UpdateZoneDto) {
    return this.catalog.updateZone(t.tenantId, id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Delete('zones/:id')
  deleteZone(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.catalog.deleteZone(t.tenantId, id);
  }

  /** Impostos e taxas do restaurante para a ficha técnica (configurados em Gestão). */
  @TenantRoles('OWNER', 'MANAGER')
  @Get('cost-rates')
  costRates(@CurrentTenant() t: TenantContext) {
    return this.catalog.costRates(t.tenantId);
  }

  @Get('menu')
  async getMenu(@CurrentTenant() t: TenantContext) {
    const menu = await this.catalog.getMenu(t.tenantId);
    // Custos (ficha técnica) são só para dono e gerente.
    return !isStoreBoss(t.role) ? JSON.parse(JSON.stringify(menu, (k, v) => (k === 'costItems' || k === 'costCents' || k === 'extraCostBps' ? undefined : v))) : menu;
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('categories')
  createCategory(@CurrentTenant() t: TenantContext, @Body() dto: CategoryDto) {
    return this.catalog.createCategory(t.tenantId, dto);
  }

  /** Ordem das categorias no cardápio e na loja online (setas ↑ ↓). */
  @TenantRoles('OWNER', 'MANAGER')
  @Put('categories/order')
  reorderCategories(@CurrentTenant() t: TenantContext, @Body() dto: ReorderDto) {
    return this.catalog.reorderCategories(t.tenantId, dto.ids);
  }

  /** Ordem dos produtos dentro da categoria. */
  @TenantRoles('OWNER', 'MANAGER')
  @Put('categories/:id/products/order')
  reorderProducts(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Body() dto: ReorderDto) {
    return this.catalog.reorderProducts(t.tenantId, id, dto.ids);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Patch('categories/:id')
  updateCategory(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Body() dto: UpdateCategoryDto) {
    return this.catalog.updateCategory(t.tenantId, id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Delete('categories/:id')
  deleteCategory(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.catalog.deleteCategory(t.tenantId, id);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('products')
  createProduct(@CurrentTenant() t: TenantContext, @Body() dto: ProductDto) {
    return this.catalog.createProduct(t.tenantId, dto);
  }

  /** Funcionário também pode marcar "esgotado" (só o campo available). */
  @TenantRoles('OWNER', 'MANAGER', 'STAFF')
  @Patch('products/:id/available')
  setAvailable(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Body() body: UpdateProductDto) {
    return this.catalog.updateProduct(t.tenantId, id, { available: body.available });
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Patch('products/:id')
  updateProduct(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Body() dto: UpdateProductDto) {
    return this.catalog.updateProduct(t.tenantId, id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Delete('products/:id')
  deleteProduct(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.catalog.deleteProduct(t.tenantId, id);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('products/:id/groups')
  createGroup(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Body() dto: OptionGroupDto) {
    return this.catalog.createGroup(t.tenantId, id, dto);
  }

  /** Copia um grupo de adicionais de outro produto para este (cópia independente: mudar um não muda o outro). */
  @TenantRoles('OWNER', 'MANAGER')
  @Post('products/:id/groups/copy')
  copyGroup(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Body() dto: CopyOptionGroupDto) {
    return this.catalog.copyGroup(t.tenantId, id, dto.groupId);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Patch('groups/:id')
  updateGroup(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Body() dto: UpdateOptionGroupDto) {
    return this.catalog.updateGroup(t.tenantId, id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Delete('groups/:id')
  deleteGroup(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.catalog.deleteGroup(t.tenantId, id);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('groups/:id/options')
  createOption(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Body() dto: OptionDto) {
    return this.catalog.createOption(t.tenantId, id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Patch('options/:id')
  updateOption(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Body() dto: UpdateOptionDto) {
    return this.catalog.updateOption(t.tenantId, id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Delete('options/:id')
  deleteOption(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.catalog.deleteOption(t.tenantId, id);
  }

  /** Painel e cozinha: pedidos em andamento e os finalizados recentes. */
  /**
   * Antes de listar, decide a estação (cozinha/bar) dos pedidos recém-liberados para produção.
   * `?impressora=KITCHEN,BAR`: esta tela imprime para essas estações (sinal de impressora ligada).
   */
  @OpenTo('CASHIER', 'KITCHEN')
  @Get('orders/board')
  async board(@CurrentTenant() t: TenantContext, @Query('impressora') printer?: string) {
    await this.production.assignPending(t.tenantId);
    const stations = (printer ?? '').split(',').map((s) => s.trim().toUpperCase()).filter(isStation);
    if (stations.length) await this.production.heartbeat(t.tenantId, stations);
    const list = await this.orders.listBoard(t.tenantId);
    return t.role === 'KITCHEN' ? list.map(kitchenView) : list;
  }

  /** Qualquer pessoa do restaurante muda o status (cozinha, balcão); cancelar só dono e gerente. */
  @OpenTo('CASHIER', 'KITCHEN')
  @Patch('orders/:id/status')
  async updateOrderStatus(
    @CurrentTenant() t: TenantContext,
    @CurrentUser() user: AuthUser,
    @Param('id', UUID) id: string,
    @Body() dto: UpdateOrderStatusDto,
  ) {
    if (dto.status === 'CANCELLED' && !isStoreBoss(t.role)) {
      throw new ForbiddenException('Só o dono ou o gerente pode cancelar pedidos.');
    }
    const order = await this.orders.updateStatus(t.tenantId, user.id, id, dto.status, dto.note, dto.cancelCause);
    return t.role === 'KITCHEN' ? { id: order.id, status: order.status } : order;
  }

  /** Pedido cancelado por engano volta para a operação (dono e gerente). */
  @Post('orders/:id/reactivate')
  @TenantRoles('OWNER', 'MANAGER')
  @HttpCode(200)
  reactivateOrder(@CurrentTenant() t: TenantContext, @CurrentUser() user: AuthUser, @Param('id', UUID) id: string) {
    return this.orders.reactivate(t.tenantId, user.id, id);
  }

  /** Devolução de entrega: Perda ou Uso e consumo (cancela o pedido e registra a baixa). Dono e gerente. */
  @Post('orders/:id/return-treatment')
  @TenantRoles('OWNER', 'MANAGER')
  @HttpCode(200)
  treatReturn(@CurrentTenant() t: TenantContext, @CurrentUser() user: AuthUser, @Param('id', UUID) id: string, @Body() dto: ReturnTreatmentDto) {
    return this.orderReturn.treat(t.tenantId, user.id, id, dto.kind, dto.note);
  }

  /** Localização que o cliente mandou no WhatsApp: ponto, distância da loja em linha reta e pela rota. */
  @OpenTo('CASHIER')
  @Post('location')
  @HttpCode(200)
  resolveLocation(@CurrentTenant() t: TenantContext, @Body() dto: SharedLocationDto) {
    return this.sharedLocation.resolve(t.tenantId, dto.text);
  }

  @OpenTo('CASHIER')
  @Get('orders/:id/detail')
  detail(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.orders.orderDetail(t.tenantId, id);
  }

  @OpenTo('CASHIER')
  @Post('orders/:id/printed')
  @HttpCode(200)
  printed(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.orders.markPrinted(t.tenantId, id);
  }

  /** Vendas dos últimos 7 dias (Home), somadas no servidor no fuso da loja. */
  @Get('orders/semana')
  weekSummary(@CurrentTenant() t: TenantContext) {
    return this.orders.weekSummary(t.tenantId);
  }

  @Get('orders')
  listOrders(
    @CurrentTenant() t: TenantContext,
    @Query('status', new ParseEnumPipe(OrderStatus, { optional: true })) status?: OrderStatus,
  ) {
    return this.orders.listOrders(t.tenantId, status);
  }

  // ---------- Cupons ----------

  @Get('coupons')
  listCoupons(@CurrentTenant() t: TenantContext) {
    return this.coupons.list(t.tenantId);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('coupons')
  createCoupon(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: CouponDto) {
    return this.coupons.create(t.tenantId, u, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Patch('coupons/:id')
  updateCoupon(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: UpdateCouponDto) {
    return this.coupons.update(t.tenantId, u, id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Delete('coupons/:id')
  removeCoupon(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.coupons.remove(t.tenantId, u, id);
  }

  // ---------- Campanhas da rede ----------

  @Get('campaigns')
  listCampaigns(@CurrentTenant() t: TenantContext) {
    return this.campaigns.forTenant(t.tenantId);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Put('campaigns/:id/participation')
  setCampaignParticipation(
    @CurrentTenant() t: TenantContext,
    @CurrentUser() u: AuthUser,
    @Param('id', UUID) id: string,
    @Body() dto: CampaignParticipationDto,
  ) {
    return this.campaigns.setParticipation(t.tenantId, u, id, dto.participating);
  }

  // ---------- Combos ----------

  @TenantRoles('OWNER', 'MANAGER')
  @Post('combos')
  createCombo(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: ComboDto) {
    return this.combos.create(t.tenantId, u.id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Put('combos/:id')
  updateCombo(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: ComboDto) {
    return this.combos.update(t.tenantId, u.id, id, dto);
  }

  // ---------- Preparos (hambúrguer, molho...) ----------

  @TenantRoles('OWNER', 'MANAGER')
  @Get('preparos')
  listPreps(@CurrentTenant() t: TenantContext) {
    return this.preps.list(t.tenantId);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('preparos')
  createPrep(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: PrepDto) {
    return this.preps.create(t.tenantId, u.id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Put('preparos/:id')
  updatePrep(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: PrepDto) {
    return this.preps.update(t.tenantId, u.id, id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Delete('preparos/:id')
  @HttpCode(204)
  async removePrep(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    await this.preps.remove(t.tenantId, u.id, id);
  }
}
