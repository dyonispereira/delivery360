import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { isStoreBoss } from '@delivery360/shared';
import { CurrentTenant, CurrentUser, OpenTo, Public, RequireModule, TenantRoles } from '../access/access.decorators';
import type { AuthUser, TenantContext } from '../access/access.types';
import { CourierAvailableDto, CourierDto, CourierNoticeDto, DeliveryCallDto, DeliveryCallResendDto, CreateBatchDto, DeliverDto, PickupDto, ReassignDto, DeliveryDestinationDto, FailDeliveryDto, FixAttemptDto, LocationDto, PushDeviceDto, PushEndpointDto, CourierCashTipDto, UpdateCourierDto } from './entregas.dto';
import { CourierPushService } from './courier-push.service';
import { EntregasService } from './entregas.service';
import { CourierWalletService } from './courier-wallet.service';
import { CourierNoticeService } from './courier-notice.service';
import { DeliveryCallService } from './delivery-call.service';

/** Suporte da Restora360 (equipe do escritório, não vendedor): pode trocar o motoboy de corrida aceita. */
const isSupport = (u: AuthUser) => !!u.staffRole && u.staffRole !== 'SELLER';

const UUID = new ParseUUIDPipe();

/** Restaurante: motoboys e lotes. Montar lote é do dia a dia (qualquer pessoa da equipe); cadastro é do dono e gerente. */
@RequireModule('entregas')
@OpenTo('CASHIER')
@Controller('entregas')
export class EntregasManageController {
  constructor(
    private readonly entregas: EntregasService,
    private readonly notices: CourierNoticeService,
    private readonly calls: DeliveryCallService,
  ) {}

  // ---------- Chamar motoboy com aceite (itens 05/06) ----------

  @Get('chamadas')
  callList(@CurrentTenant() t: TenantContext) {
    return this.calls.list(t.tenantId);
  }

  @Post('chamadas')
  callCreate(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: DeliveryCallDto) {
    return this.calls.request(t.tenantId, u.id, dto.orderIds, dto.bonusCents ?? 0);
  }

  /** Pendência (10 min sem aceite): muda o acréscimo e chama de novo. */
  @Post('chamadas/:id/reenviar')
  @HttpCode(200)
  callResend(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: DeliveryCallResendDto) {
    return this.calls.resend(t.tenantId, u.id, id, dto.bonusCents);
  }

  @Post('chamadas/:id/cancelar')
  @HttpCode(200)
  callCancel(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.calls.cancel(t.tenantId, u.id, id);
  }

  // ---------- Avisos para os motoboys ----------

  @Get('avisos')
  noticeList(@CurrentTenant() t: TenantContext) {
    return this.notices.list(t.tenantId);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('avisos')
  noticeCreate(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: CourierNoticeDto) {
    return this.notices.create(t.tenantId, u.id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Delete('avisos/:id')
  noticeArchive(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.notices.archive(t.tenantId, u.id, id);
  }

  @Get('couriers')
  async couriers(@CurrentTenant() t: TenantContext) {
    const list = await this.entregas.listCouriers(t.tenantId);
    // Chave Pix e observação interna: só dono e gerente.
    return !isStoreBoss(t.role) ? list.map(({ pixKey: _p, notes: _n, ...c }) => c) : list;
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('couriers')
  createCourier(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: CourierDto) {
    return this.entregas.createCourier(t.tenantId, u.id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Patch('couriers/:id')
  updateCourier(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: UpdateCourierDto) {
    return this.entregas.updateCourier(t.tenantId, u.id, id, dto);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('couriers/:id/new-link')
  @HttpCode(200)
  rotate(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.entregas.rotateToken(t.tenantId, u.id, id);
  }

  @Get('overview')
  overview(@CurrentTenant() t: TenantContext) {
    return this.entregas.overview(t.tenantId);
  }

  @Get('map')
  map(@CurrentTenant() t: TenantContext) {
    return this.entregas.mapOverview(t.tenantId);
  }

  @Get('map/route/:id')
  route(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string) {
    return this.entregas.mapRoute(t.tenantId, id);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Patch('orders/:id/destination')
  destination(@CurrentTenant() t: TenantContext, @Param('id', UUID) id: string, @Body() dto: DeliveryDestinationDto) {
    return this.entregas.setDestination(t.tenantId, id, dto);
  }

  @Post('batches')
  createBatch(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: CreateBatchDto) {
    return this.entregas.createBatch(t.tenantId, u.id, dto);
  }

  /** Troca o motoboy de um pedido que ainda não foi retirado. */
  @Post('orders/:id/reassign')
  @HttpCode(200)
  reassign(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: ReassignDto) {
    return this.entregas.reassign(t.tenantId, u.id, id, dto.courierId, isSupport(u));
  }

  @Post('orders/:id/remove-from-batch')
  @HttpCode(200)
  remove(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.entregas.removeFromBatch(t.tenantId, u.id, id, isSupport(u));
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('orders/:id/unlock-code')
  @HttpCode(200)
  unlock(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.entregas.unlockCode(t.tenantId, u.id, id);
  }

  @Get('tips')
  tips(@CurrentTenant() t: TenantContext) {
    return this.entregas.tips(t.tenantId);
  }

  @TenantRoles('OWNER', 'MANAGER')
  @Post('couriers/:id/tips/pay-out')
  @HttpCode(200)
  payOut(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.entregas.payOutTips(t.tenantId, u.id, id);
  }

  /** Depois de entregue, só o restaurante (dono ou gerente) corrige o registro. */
  @TenantRoles('OWNER', 'MANAGER')
  @Patch('attempts/:id')
  fixAttempt(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: FixAttemptDto) {
    return this.entregas.fixAttempt(t.tenantId, u.id, id, dto);
  }
}

/** Tela do entregador: sem login, pelo link secreto do motoboy. */
@Public()
@Controller('public/courier')
export class CourierPublicController {
  constructor(
    private readonly entregas: EntregasService,
    private readonly calls: DeliveryCallService,
    private readonly push: CourierPushService,
    private readonly wallets: CourierWalletService,
  ) {}

  @Get(':token')
  async view(@Param('token') token: string) {
    const [view, state] = await Promise.all([this.entregas.courierView(token), this.calls.courierState(token)]);
    return { ...view, available: state.available, callOffer: state.offer, pushKey: this.push.publicKey() };
  }

  /** Avisos no celular com o app fechado: ligar, desligar e testar. */
  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 20, ttl: 60_000 } })
  @Post(':token/celular')
  @HttpCode(200)
  async pushOn(@Param('token') token: string, @Body() dto: PushDeviceDto) {
    return this.push.register(await this.entregas.courierByToken(token), dto, null);
  }

  @Post(':token/celular/desligar')
  @HttpCode(200)
  async pushOff(@Param('token') token: string, @Body() dto: PushEndpointDto) {
    return this.push.remove((await this.entregas.courierByToken(token)).id, dto.endpoint);
  }

  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 5, ttl: 60_000 } })
  @Post(':token/celular/testar')
  @HttpCode(200)
  async pushTest(@Param('token') token: string, @Body() dto: PushEndpointDto) {
    return this.push.test((await this.entregas.courierByToken(token)).id, dto.endpoint);
  }

  @Post(':token/disponivel')
  @HttpCode(200)
  available(@Param('token') token: string, @Body() dto: CourierAvailableDto) {
    return this.calls.setAvailable(token, dto.available);
  }

  @Post(':token/chamadas/:offerId/aceitar')
  @HttpCode(200)
  accept(@Param('token') token: string, @Param('offerId', UUID) offerId: string) {
    return this.calls.accept(token, offerId);
  }

  @Post(':token/chamadas/:offerId/recusar')
  @HttpCode(200)
  refuse(@Param('token') token: string, @Param('offerId', UUID) offerId: string) {
    return this.calls.refuse(token, offerId);
  }

  /** "Confirmar retirada": o motoboy pegou os pedidos no restaurante e eles ficam a caminho. */
  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 30, ttl: 60_000 } })
  @Post(':token/pickup')
  @HttpCode(200)
  pickup(@Param('token') token: string, @Body() dto: PickupDto) {
    return this.entregas.pickup(token, dto.orderIds);
  }

  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 20, ttl: 60_000 } })
  @Post(':token/orders/:id/deliver')
  @HttpCode(200)
  deliver(@Param('token') token: string, @Param('id', UUID) id: string, @Body() dto: DeliverDto) {
    return this.entregas.deliver(token, id, dto.code, dto.receiverName, dto);
  }

  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 20, ttl: 60_000 } })
  @Post(':token/orders/:id/fail')
  @HttpCode(200)
  fail(@Param('token') token: string, @Param('id', UUID) id: string, @Body() dto: FailDeliveryDto) {
    return this.entregas.fail(token, id, dto);
  }

  @Post(':token/avisos/:id/lido')
  @HttpCode(200)
  readNotice(@Param('token') token: string, @Param('id', UUID) id: string) {
    return this.entregas.readNotice(token, id);
  }

  /** Carteira: saldo com a loja, ganhos, acertos e gorjeta em dinheiro anotada por ele. */
  @Get(':token/carteira')
  async wallet(@Param('token') token: string) {
    return this.wallets.wallet(await this.entregas.courierByToken(token));
  }

  @Get(':token/carteira/dias/:day')
  async walletDay(@Param('token') token: string, @Param('day') day: string) {
    return this.wallets.day(await this.entregas.courierByToken(token), day);
  }

  @Get(':token/carteira/acertos/:id')
  async walletReceipt(@Param('token') token: string, @Param('id', UUID) id: string) {
    return this.wallets.receipt(await this.entregas.courierByToken(token), id);
  }

  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 30, ttl: 60_000 } })
  @Post(':token/carteira/gorjetas')
  @HttpCode(200)
  async cashTip(@Param('token') token: string, @Body() dto: CourierCashTipDto) {
    return this.wallets.setCashTip(await this.entregas.courierByToken(token), dto.orderId, dto.amountCents);
  }

  @Delete(':token/carteira/gorjetas/:orderId')
  async removeCashTip(@Param('token') token: string, @Param('orderId', UUID) orderId: string) {
    return this.wallets.removeCashTip(await this.entregas.courierByToken(token), orderId);
  }

  @Get(':token/history')
  history(@Param('token') token: string) {
    return this.entregas.courierHistory(token);
  }

  /** O celular manda a posição a cada ~10 s durante a entrega. */
  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 30, ttl: 60_000 } })
  @Post(':token/location')
  @HttpCode(200)
  location(@Param('token') token: string, @Body() dto: LocationDto) {
    return this.entregas.updateLocation(token, dto);
  }
}
