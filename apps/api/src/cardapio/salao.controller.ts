import { Body, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { CurrentTenant, CurrentUser, OpenTo, RequireModule, TenantRoles } from '../access/access.decorators';
import type { AuthUser, TenantContext } from '../access/access.types';
import { PrismaService } from '../prisma/prisma.service';
import { BulkTablesDto, CloseTabDto, ServiceFeeDto, TabPaymentDto, TableDto, TableOrderDto, UpdateTabDto, UpdateTableDto, TableQrDto, TableQrPrepaidDto } from './cardapio.dto';
import { OrdersService } from './orders.service';
import { SalaoService } from './salao.service';
import { TableQrPixService } from './table-qr-pix.service';

const UUID = new ParseUUIDPipe();

/**
 * Garçom (sem ser da equipe Restora360). Ele lança pedidos e pagamentos, mas não apaga pagamento
 * nem fecha a conta como "Recebimento externo": sem isso, dava para liberar a mesa sem o dinheiro entrar.
 */
const isWaiter = (t: TenantContext, u: AuthUser) => t.role === 'WAITER' && !u.staffRole;

/**
 * Salão (garçom e caixa): qualquer pessoa do restaurante lança pedidos e fecha a conta da mesa.
 * Cadastrar mesas e mudar a taxa de serviço: dono e gerente.
 */
@RequireModule('salao')
@OpenTo('WAITER', 'CASHIER')
@Controller('cardapio/salao')
export class SalaoController {
  constructor(
    private readonly salao: SalaoService,
    private readonly orders: OrdersService,
    private readonly prisma: PrismaService,
    private readonly tableQrPix: TableQrPixService,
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

  /** QR Code das mesas: liga/desliga e lista os links para imprimir. */
  @TenantRoles('OWNER', 'MANAGER')
  @Get('qr')
  qrCodes(@CurrentTenant() t: TenantContext) {
    return this.salao.tableQrCodes(t.tenantId);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Put('qr')
  setQr(@CurrentTenant() t: TenantContext, @Body() dto: TableQrDto) {
    return this.salao.setTableQr(t.tenantId, dto.enabled);
  }

  /** Pix antecipado do QR (mesa fechada paga antes): liga/desliga. */
  @TenantRoles('OWNER', 'MANAGER')
  @Put('qr/pix')
  setQrPix(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: TableQrPrepaidDto) {
    return this.tableQrPix.setPrepaid(t.tenantId, u.id, dto.prepaid);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('tables/:id/qr/reset')
  resetQr(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.salao.resetTableQr(t.tenantId, id);
  }

  /** Chamados das mesas (garçom ou conta) pelo QR Code. */
  @Get('calls')
  calls(@CurrentTenant() t: TenantContext) {
    return this.salao.openCalls(t.tenantId);
  }

  @Post('calls/:id/done')
  callDone(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.salao.resolveCall(t.tenantId, u.id, id);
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
    if (isWaiter(t, u)) throw new ForbiddenException('Só o caixa, o gerente ou o dono podem apagar um pagamento.');
    return this.salao.removePayment(t.tenantId, u.id, id, paymentId);
  }

  @Post('tabs/:id/close')
  close(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: CloseTabDto) {
    if (dto.external && isWaiter(t, u)) throw new ForbiddenException('Recebimento externo só pelo caixa, gerente ou dono.');
    if (dto.refundExcess && isWaiter(t, u)) throw new ForbiddenException('Devolução ao cliente só pelo caixa, gerente ou dono.');
    return this.salao.closeTab(t.tenantId, u.id, id, dto);
  }
}
