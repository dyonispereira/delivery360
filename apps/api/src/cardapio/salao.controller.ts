import { BadRequestException, Body, Controller, Delete, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import QRCode from 'qrcode';
import { CurrentTenant, CurrentUser, RequireModule, TenantRoles, WaiterAllowed } from '../access/access.decorators';
import type { AuthUser, TenantContext } from '../access/access.types';
import { PrismaService } from '../prisma/prisma.service';
import { BulkTablesDto, CloseTabDto, ServiceFeeDto, TabPaymentDto, TableDto, TableOrderDto, UpdateTabDto, UpdateTableDto } from './cardapio.dto';
import { OrdersService } from './orders.service';
import { SalaoService } from './salao.service';

const UUID = new ParseUUIDPipe();

/**
 * Salão (garçom e caixa): qualquer pessoa do restaurante lança pedidos e fecha a conta da mesa.
 * Cadastrar mesas e mudar a taxa de serviço: dono e gerente.
 */
@RequireModule('cardapio')
@WaiterAllowed()
@Controller('cardapio/salao')
export class SalaoController {
  constructor(
    private readonly salao: SalaoService,
    private readonly orders: OrdersService,
    private readonly prisma: PrismaService,
  ) {}

  @Get('tables')
  tables(@CurrentTenant() t: TenantContext) {
    return this.salao.listTables(t.tenantId);
  }

  /** Todas as mesas, inclusive as desativadas (tela de cadastro). */
  @Get('tables/all')
  allTables(@CurrentTenant() t: TenantContext) {
    return this.salao.listTables(t.tenantId, true);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Get('tables/:id/qr')
  async tableQr(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Query('origin') origin: string) {
    const [table, store] = await Promise.all([
      this.prisma.diningTable.findFirst({ where: { id, tenantId: t.tenantId, active: true }, select: { name: true } }),
      this.prisma.store.findUnique({ where: { tenantId: t.tenantId }, select: { slug: true } }),
    ]);
    if (!table || !store) throw new NotFoundException('Mesa não encontrada.');
    let base: URL;
    try {
      base = new URL(origin);
      if (!['https:', 'http:'].includes(base.protocol) || origin !== base.origin) throw new Error();
    } catch {
      throw new BadRequestException('Endereço do site inválido.');
    }
    const url = new URL(`/loja/${encodeURIComponent(store.slug)}`, base);
    url.searchParams.set('mesa', id);
    return {
      name: table.name,
      url: url.href,
      image: await QRCode.toDataURL(url.href, { width: 1024, margin: 4, errorCorrectionLevel: 'M' }),
    };
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('tables')
  createTable(@CurrentTenant() t: TenantContext, @Body() dto: TableDto) {
    return this.salao.createTable(t.tenantId, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('tables/bulk')
  createTables(@CurrentTenant() t: TenantContext, @Body() dto: BulkTablesDto) {
    return this.salao.createTables(t.tenantId, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Patch('tables/:id')
  updateTable(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Body() dto: UpdateTableDto) {
    return this.salao.updateTable(t.tenantId, id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Delete('tables/:id')
  deleteTable(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.salao.deleteTable(t.tenantId, id);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Put('service-fee')
  serviceFee(@CurrentTenant() t: TenantContext, @Body() dto: ServiceFeeDto) {
    return this.salao.setServiceFee(t.tenantId, dto.serviceFeeBps);
  }

  /** Cardápio para o garçom: o mesmo da loja online (preços de hoje, adicionais, esgotados). */
  @Get('menu')
  async menu(@CurrentTenant() t: TenantContext) {
    const store = await this.prisma.store.findUnique({ where: { tenantId: t.tenantId }, select: { slug: true } });
    if (!store) throw new NotFoundException('Configure a loja em Cardápio e pedidos antes de usar o salão.');
    const menu = await this.orders.getPublicMenu(store.slug);
    return { categories: menu.categories, topProductIds: menu.topProductIds };
  }

  /** Pratos prontos na cozinha esperando o garçom levar, de todas as mesas (o mais antigo primeiro). */
  @Get('ready')
  ready(@CurrentTenant() t: TenantContext) {
    return this.salao.readyRounds(t.tenantId);
  }

  @Get('tables/:id/tab')
  tableTab(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.salao.openTabOf(t.tenantId, id);
  }

  @Post('tables/:id/orders')
  addOrder(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: TableOrderDto) {
    return this.salao.addOrder(t.tenantId, u.id, id, dto);
  }

  @Post('orders/:id/served')
  served(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.salao.markServed(t.tenantId, u.id, id);
  }

  @Post('tabs/:id/assume')
  assume(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.salao.assumeTab(t.tenantId, u.id, id);
  }

  @Get('tabs/closed')
  closed(@CurrentTenant() t: TenantContext) {
    return this.salao.closedToday(t.tenantId);
  }

  @Get('tabs/:id')
  tab(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.salao.tabDetail(t.tenantId, id);
  }

  @Patch('tabs/:id')
  updateTab(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: UpdateTabDto) {
    return this.salao.updateTab(t.tenantId, u.id, id, dto);
  }

  /** Pagamento parcial: cada cartão, Pix ou dinheiro dá baixa na conta; a mesa só libera quitada. */
  @Post('tabs/:id/payments')
  addPayment(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: TabPaymentDto) {
    return this.salao.addPayment(t.tenantId, u.id, id, dto);
  }

  @Delete('tabs/:id/payments/:paymentId')
  removePayment(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Param('paymentId', UUID) paymentId: string) {
    return this.salao.removePayment(t.tenantId, u.id, id, paymentId);
  }

  @Post('tabs/:id/close')
  close(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: CloseTabDto) {
    return this.salao.closeTab(t.tenantId, u.id, id, dto);
  }
}
