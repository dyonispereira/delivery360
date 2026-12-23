import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsString, Matches, MaxLength } from 'class-validator';
import { CurrentTenant, CurrentUser, Public, RequireModule, TenantRoles } from '../access/access.decorators';
import type { AuthUser, TenantContext } from '../access/access.types';
import { clientIp } from '../core/client-ip';
import { ChatMessageDto, CourierAvailableDto, DeliverDto, FailDeliveryDto, LocationDto, PickupDto, PushDeviceDto, PushEndpointDto, CourierCashTipDto } from './entregas.dto';
import { DeliveryCallService } from './delivery-call.service';
import { DeliveryChatService } from './delivery-chat.service';
import { CourierPushService } from './courier-push.service';
import { EntregasService } from './entregas.service';
import { CourierWalletService } from './courier-wallet.service';
import { CourierAppService } from './courier-app.service';

const UUID = new ParseUUIDPipe();
const test = process.env.NODE_ENV === 'test';
/** Cabeçalho com a sessão do app do motoboy (separado do login da equipe). */
const SESSION = 'x-courier-session';

const PIN = /^\d{6}$/;
const PIN_MSG = { message: 'A senha precisa ter 6 números.' };

export class CourierLoginDto {
  @IsString() @MaxLength(20) cpf: string;
  @IsString() @MaxLength(12) pin: string;
}
export class CourierChangePinDto {
  @IsString() @MaxLength(12) currentPin: string;
  @IsString() @Matches(PIN, PIN_MSG) newPin: string;
}
export class CourierForgotDto {
  @IsString() @MaxLength(20) cpf: string;
}
export class CourierResetDto {
  @IsString() @MaxLength(20) cpf: string;
  @IsString() @MaxLength(10) code: string;
  @IsString() @Matches(PIN, PIN_MSG) newPin: string;
}
export class CourierAccessDto {
  @IsString() @MaxLength(20) cpf: string;
}

type Req = Parameters<typeof clientIp>[0];

/** Loja (dono e gerente): libera, troca a senha provisória ou tira o acesso ao app do motoboy. */
@RequireModule('entregas')
@TenantRoles('OWNER', 'MANAGER')
@Controller('entregas/couriers')
export class CourierAccessController {
  constructor(private readonly app: CourierAppService) {}

  @Get('app-access')
  list(@CurrentTenant() t: TenantContext) {
    return this.app.accessList(t.tenantId);
  }

  @Post(':id/app-access')
  @HttpCode(200)
  grant(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: CourierAccessDto) {
    return this.app.grantAccess(t.tenantId, u.id, id, dto.cpf);
  }

  @Post(':id/app-access/reset')
  @HttpCode(200)
  reset(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.app.resetAccess(t.tenantId, u.id, id);
  }

  @Delete(':id/app-access')
  revoke(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.app.revokeAccess(t.tenantId, u.id, id);
  }
}

/**
 * App Restora360 Motoboy (endereço fixo /entregador): entrar com CPF e senha e trabalhar.
 * As ações de entrega chamam as mesmas regras do link secreto (/public/courier/:token).
 */
@Public()
@Controller('public/courier-app')
export class CourierAppController {
  constructor(
    private readonly app: CourierAppService,
    private readonly entregas: EntregasService,
    private readonly calls: DeliveryCallService,
    private readonly chat: DeliveryChatService,
    private readonly push: CourierPushService,
    private readonly wallets: CourierWalletService,
  ) {}

  @Throttle({ default: { limit: test ? 1000 : 10, ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  login(@Body() dto: CourierLoginDto, @Req() req: Req) {
    return this.app.login(dto.cpf, dto.pin, clientIp(req));
  }

  @Get('me')
  me(@Headers(SESSION) s?: string) {
    return this.app.me(s);
  }

  @Throttle({ default: { limit: test ? 1000 : 10, ttl: 60_000 } })
  @Post('pin')
  @HttpCode(200)
  changePin(@Headers(SESSION) s: string | undefined, @Body() dto: CourierChangePinDto) {
    return this.app.changePin(s, dto.currentPin, dto.newPin);
  }

  @Post('logout')
  @HttpCode(200)
  logout(@Headers(SESSION) s?: string) {
    return this.app.logout(s);
  }

  @Throttle({ default: { limit: test ? 1000 : 5, ttl: 60_000 } })
  @Post('forgot')
  @HttpCode(200)
  forgot(@Body() dto: CourierForgotDto) {
    return this.app.forgot(dto.cpf);
  }

  @Throttle({ default: { limit: test ? 1000 : 10, ttl: 60_000 } })
  @Post('reset')
  @HttpCode(200)
  reset(@Body() dto: CourierResetDto) {
    return this.app.reset(dto.cpf, dto.code, dto.newPin);
  }

  // ---------- Trabalho (mesmas regras do link) ----------

  @Get('couriers/:courierId')
  async view(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string) {
    const key = await this.app.courierKey(s, courierId);
    const [view, state] = await Promise.all([this.entregas.courierView(key), this.calls.courierState(key)]);
    return { ...view, available: state.available, callOffer: state.offer, pushKey: this.push.publicKey() };
  }

  /** Avisos no celular com o app fechado: ligar, desligar e testar. */
  @Throttle({ default: { limit: test ? 1000 : 20, ttl: 60_000 } })
  @Post('couriers/:courierId/celular')
  @HttpCode(200)
  async pushOn(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string, @Body() dto: PushDeviceDto) {
    const { courier, sessionId } = await this.app.courierSession(s, courierId);
    return this.push.register(courier, dto, sessionId);
  }

  @Post('couriers/:courierId/celular/desligar')
  @HttpCode(200)
  async pushOff(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string, @Body() dto: PushEndpointDto) {
    return this.push.remove((await this.app.courierSession(s, courierId)).courier.id, dto.endpoint);
  }

  @Throttle({ default: { limit: test ? 1000 : 5, ttl: 60_000 } })
  @Post('couriers/:courierId/celular/testar')
  @HttpCode(200)
  async pushTest(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string, @Body() dto: PushEndpointDto) {
    return this.push.test((await this.app.courierSession(s, courierId)).courier.id, dto.endpoint);
  }

  @Post('couriers/:courierId/disponivel')
  @HttpCode(200)
  async available(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string, @Body() dto: CourierAvailableDto) {
    return this.calls.setAvailable(await this.app.courierKey(s, courierId), dto.available);
  }

  @Post('couriers/:courierId/chamadas/:offerId/aceitar')
  @HttpCode(200)
  async accept(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string, @Param('offerId', UUID) offerId: string) {
    return this.calls.accept(await this.app.courierKey(s, courierId), offerId);
  }

  @Post('couriers/:courierId/chamadas/:offerId/recusar')
  @HttpCode(200)
  async refuse(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string, @Param('offerId', UUID) offerId: string) {
    return this.calls.refuse(await this.app.courierKey(s, courierId), offerId);
  }

  @Throttle({ default: { limit: test ? 1000 : 30, ttl: 60_000 } })
  @Post('couriers/:courierId/pickup')
  @HttpCode(200)
  async pickup(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string, @Body() dto: PickupDto) {
    return this.entregas.pickup(await this.app.courierKey(s, courierId), dto.orderIds);
  }

  @Throttle({ default: { limit: test ? 1000 : 20, ttl: 60_000 } })
  @Post('couriers/:courierId/orders/:id/deliver')
  @HttpCode(200)
  async deliver(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string, @Param('id', UUID) id: string, @Body() dto: DeliverDto) {
    return this.entregas.deliver(await this.app.courierKey(s, courierId), id, dto.code, dto.receiverName, dto);
  }

  @Throttle({ default: { limit: test ? 1000 : 20, ttl: 60_000 } })
  @Post('couriers/:courierId/orders/:id/fail')
  @HttpCode(200)
  async fail(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string, @Param('id', UUID) id: string, @Body() dto: FailDeliveryDto) {
    return this.entregas.fail(await this.app.courierKey(s, courierId), id, dto);
  }

  @Post('couriers/:courierId/avisos/:id/lido')
  @HttpCode(200)
  async readNotice(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string, @Param('id', UUID) id: string) {
    return this.entregas.readNotice(await this.app.courierKey(s, courierId), id);
  }

  @Get('couriers/:courierId/carteira')
  async wallet(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string) {
    return this.wallets.wallet(await this.worker(s, courierId));
  }

  @Get('couriers/:courierId/carteira/dias/:day')
  async walletDay(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string, @Param('day') day: string) {
    return this.wallets.day(await this.worker(s, courierId), day);
  }

  @Get('couriers/:courierId/carteira/acertos/:id')
  async walletReceipt(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string, @Param('id', UUID) id: string) {
    return this.wallets.receipt(await this.worker(s, courierId), id);
  }

  @Throttle({ default: { limit: test ? 1000 : 30, ttl: 60_000 } })
  @Post('couriers/:courierId/carteira/gorjetas')
  @HttpCode(200)
  async cashTip(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string, @Body() dto: CourierCashTipDto) {
    return this.wallets.setCashTip(await this.worker(s, courierId), dto.orderId, dto.amountCents);
  }

  @Delete('couriers/:courierId/carteira/gorjetas/:orderId')
  async removeCashTip(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string, @Param('orderId', UUID) orderId: string) {
    return this.wallets.removeCashTip(await this.worker(s, courierId), orderId);
  }

  @Get('couriers/:courierId/history')
  async history(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string) {
    return this.entregas.courierHistory(await this.app.courierKey(s, courierId));
  }

  // ---------- Chat da entrega com o cliente ----------

  @Get('couriers/:courierId/orders/:id/chat')
  async chatMessages(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string, @Param('id', UUID) id: string) {
    return this.chat.courierMessages(await this.app.courierKey(s, courierId), id);
  }

  @Throttle({ default: { limit: test ? 1000 : 20, ttl: 60_000 } })
  @Post('couriers/:courierId/orders/:id/chat')
  @HttpCode(200)
  async chatSend(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string, @Param('id', UUID) id: string, @Body() dto: ChatMessageDto) {
    return this.chat.courierSend(await this.app.courierKey(s, courierId), id, dto.text);
  }

  @Throttle({ default: { limit: test ? 1000 : 30, ttl: 60_000 } })
  @Post('couriers/:courierId/location')
  @HttpCode(200)
  async location(@Headers(SESSION) s: string | undefined, @Param('courierId', UUID) courierId: string, @Body() dto: LocationDto) {
    return this.entregas.updateLocation(await this.app.courierKey(s, courierId), dto);
  }

  /** Motoboy da sessão, conferido como no link: ativo e com a loja funcionando. */
  private async worker(session: string | undefined, courierId: string) {
    return this.entregas.courierByToken(await this.app.courierKey(session, courierId));
  }
}
