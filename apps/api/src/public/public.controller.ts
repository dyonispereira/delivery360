import { BadRequestException, Body, Controller, Get, Headers, HttpCode, HttpException, Param, ParseUUIDPipe, Post, Query, Res, UnauthorizedException } from '@nestjs/common';
import type { Response } from 'express';
import { PaymentAccountsService } from '../payments/payment-accounts.service';
import { validSignature } from '../payments/mercadopago-connect';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { ClientIp } from '../core/client-ip';
import { Public } from '../access/access.decorators';
import { BannerTrackDto, CreateOrderDto, DeliveryFeeDto, PayCardDto, QuoteOrderDto, RateOrderDto, TableCallDto, TableOrderDto, TableQrPixDto, TipDto, TotemOrderDto } from '../cardapio/cardapio.dto';
import { SalaoService } from '../cardapio/salao.service';
import { TableQrPixService } from '../cardapio/table-qr-pix.service';
import { CampaignsService } from '../cardapio/campaigns.service';
import { TotemService } from '../cardapio/totem.service';
import { OrdersService } from '../cardapio/orders.service';
import { PdvPointService } from '../cardapio/pdv-point.service';
import { PdvStoneService } from '../cardapio/pdv-stone.service';
import { LoyaltyService } from '../cardapio/loyalty.service';
import { CommissionBillingService } from '../comissao/commission-billing.service';
import { normalizePhone } from '../cardapio/order-pricing';
import { customerSecret, readCustomerToken } from '../cardapio/customer-session';

/** Rotas abertas da loja online (sem login). */
@Public()
@Controller('public')
export class PublicController {
  constructor(
    private readonly orders: OrdersService,
    private readonly loyalty: LoyaltyService,
    private readonly totem: TotemService,
    private readonly billing: CommissionBillingService,
    private readonly point: PdvPointService,
    private readonly stone: PdvStoneService,
    private readonly salao: SalaoService,
    private readonly tableQrPix: TableQrPixService,
    private readonly campaigns: CampaignsService,
    private readonly accounts: PaymentAccountsService,
  ) {}

  /** Banners que apareceram e o toque no banner: viram o relatório do patrocinador. */
  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 30, ttl: 60_000 } })
  @Post('stores/:slug/banners/eventos')
  @HttpCode(200)
  async bannerEvents(@Param('slug') slug: string, @Body() dto: BannerTrackDto) {
    const store = await this.orders.findPublicStore(slug);
    return this.campaigns.track(store.tenantId, dto.views ?? [], dto.click ?? null);
  }

  /** QR Code da mesa: a loja, a mesa e a conta até agora. Limite folgado: todas as mesas saem pelo mesmo Wi-Fi. */
  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 240, ttl: 60_000 } })
  @Get('mesa/:token')
  mesa(@Param('token') token: string) {
    return this.salao.publicTable(token);
  }

  /** Pedido do cliente pela mesa: vai direto para a cozinha, na conta da mesa. */
  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 10, ttl: 60_000 } })
  @Post('mesa/:token/orders')
  mesaOrder(@Param('token') token: string, @Body() dto: TableOrderDto) {
    return this.salao.publicOrder(token, dto);
  }

  /** Mesa fechada com Pix antecipado: gera o Pix com os itens; o pedido só vai para a cozinha depois que o Pix cai. */
  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 10, ttl: 60_000 } })
  @Post('mesa/:token/pix')
  mesaPix(@Param('token') token: string, @Body() dto: TableQrPixDto) {
    const { document, ...order } = dto;
    return this.tableQrPix.create(token, order, document);
  }

  /** A tela do cliente confere se o Pix da mesa caiu (e o número do pedido na cozinha). */
  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 60, ttl: 60_000 } })
  @Get('mesa/:token/pix/:id')
  mesaPixStatus(@Param('token') token: string, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.tableQrPix.status(token, id);
  }

  /** Só no ambiente de teste (PAYMENTS_FAKE_ENABLED): simula o pagamento do Pix de teste. */
  @Post('mesa/:token/pix/:id/simular')
  @HttpCode(200)
  mesaPixSimulate(@Param('token') token: string, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.tableQrPix.simulate(token, id);
  }

  /** Chamar o garçom ou pedir a conta. */
  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 10, ttl: 60_000 } })
  @Post('mesa/:token/call')
  @HttpCode(200)
  mesaCall(@Param('token') token: string, @Body() dto: TableCallDto) {
    return this.salao.callWaiter(token, dto.reason);
  }

  /** Totem de autoatendimento: nome, se está ligado e os modos de consumo. */
  @Get('stores/:slug/totem/:id')
  totemInfo(@Param('slug') slug: string, @Param('id', new ParseUUIDPipe()) id: string) {
    return this.totem.publicTotem(slug, id);
  }

  /** Pedido do totem (aguarda pagamento no caixa). Repetir com a mesma chave devolve o mesmo pedido. */
  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 30, ttl: 60_000 } })
  @Post('stores/:slug/totem/:id/orders')
  totemOrder(@Param('slug') slug: string, @Param('id', new ParseUUIDPipe()) id: string, @Body() dto: TotemOrderDto) {
    return this.totem.createOrder(slug, id, dto);
  }

  @Get('stores/:slug')
  store(@Param('slug') slug: string) {
    return this.orders.getPublicMenu(slug);
  }

  /**
   * Fidelidade da loja: regras, prêmios e níveis. Com o telefone confirmado pelo WhatsApp (cabeçalho
   * x-customer-token), o saldo e o nível do cliente. Limite por IP para ninguém varrer telefones.
   */
  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 20, ttl: 60_000 } })
  @Get('stores/:slug/fidelidade')
  async loyaltyInfo(@Param('slug') slug: string, @Query('telefone') phone?: string, @Headers('x-customer-token') customerToken?: string) {
    const store = await this.orders.findPublicStore(slug);
    const program = await this.loyalty.publicProgram(store.tenantId);
    if (!program || !phone) return { program, customer: null };
    const digits = normalizePhone(phone);
    if (!digits) throw new BadRequestException('Informe um telefone com DDD.');
    // Saldo e nível só para quem confirmou o número pelo WhatsApp (o telefone sozinho não mostra nada).
    if (readCustomerToken(customerToken, store.tenantId, customerSecret()) !== digits) return { program, customer: null, confirmNeeded: true };
    return { program, customer: await this.loyalty.customerStatus(store.tenantId, digits) };
  }

  /** Limite por IP para evitar pedidos em massa. */
  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 10, ttl: 60_000 } })
  @Post('stores/:slug/orders')
  createOrder(@Param('slug') slug: string, @Body() dto: CreateOrderDto) {
    return this.orders.createPublicOrder(slug, dto);
  }

  /** Taxa por distância: o cliente manda a localização (ou o endereço) e recebe a distância e a taxa. */
  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 20, ttl: 60_000 } })
  @Post('stores/:slug/delivery-fee')
  @HttpCode(200)
  deliveryFee(@Param('slug') slug: string, @Body() dto: DeliveryFeeDto) {
    return this.orders.deliveryFee(slug, dto);
  }

  /** Prévia da conta com cupom. Limite por IP para ninguém testar códigos em massa. */
  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 30, ttl: 60_000 } })
  @Post('stores/:slug/quote')
  @HttpCode(200)
  quote(@Param('slug') slug: string, @Body() dto: QuoteOrderDto, @Headers('x-customer-token') customerToken?: string) {
    return this.orders.quotePublicOrder(slug, dto, customerToken);
  }

  @Get('orders/:code')
  track(@Param('code') code: string) {
    return this.orders.getTracking(code);
  }

  /**
   * Checkout transparente do cartão. Limite baixo por IP para ninguém testar cartões em massa.
   * O IP vai para o antifraude do gateway (com TRUST_PROXY, é o IP real do cliente).
   */
  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 6, ttl: 60_000 } })
  @Post('orders/:code/pay-card')
  @HttpCode(200)
  payCard(@Param('code') code: string, @Body() dto: PayCardDto, @ClientIp() ip: string) {
    return this.orders.payWithCard(code, dto, ip);
  }

  /** Só com PAYMENTS_FAKE_ENABLED=true (desenvolvimento e testes). */
  @Post('orders/:code/simulate-payment')
  @HttpCode(200)
  simulate(@Param('code') code: string) {
    return this.orders.simulatePayment(code);
  }

  /** Avaliação de 1 a 5 estrelas (restaurante e entrega), uma vez por pedido. */
  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 10, ttl: 60_000 } })
  @Post('orders/:code/rating')
  @HttpCode(200)
  rate(@Param('code') code: string, @Body() dto: RateOrderDto) {
    return this.orders.rate(code, dto);
  }

  /** Gera o PIX da gorjeta para o motoboy. */
  @Throttle({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : 10, ttl: 60_000 } })
  @Post('orders/:code/tip')
  @HttpCode(200)
  tip(@Param('code') code: string, @Body() dto: TipDto) {
    return this.orders.createTip(code, dto);
  }

  @Post('orders/:code/tip/simulate-payment')
  @HttpCode(200)
  simulateTip(@Param('code') code: string) {
    return this.orders.simulateTip(code);
  }

  /** Aviso de pagamento do Asaas (conta do restaurante). Autenticado pelo header asaas-access-token. */
  @SkipThrottle()
  @Post('webhooks/asaas/:tenantId')
  @HttpCode(200)
  asaasWebhook(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Headers('asaas-access-token') token: string | undefined,
    @Body() body: { event?: string; payment?: { id?: string; value?: number; netValue?: number } },
  ) {
    return this.orders.asaasWebhook(tenantId, token, body);
  }

  /** Aviso de pagamento do Mercado Pago (conta do restaurante). A situação é sempre consultada na conta da loja. */
  @SkipThrottle()
  @Post('webhooks/mercadopago/:tenantId')
  @HttpCode(200)
  async mercadoPagoWebhook(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Headers('x-signature') signature: string | undefined,
    @Headers('x-request-id') requestId: string | undefined,
    @Query() query: Record<string, string>,
    @Body() body: { type?: string; data?: { id?: string | number } },
  ) {
    const id = String(query['data.id'] ?? body?.data?.id ?? '');
    if ((body?.type ?? query.type) !== 'payment' || !/^\d{1,30}$/.test(id)) return { received: true };
    const key = process.env.MERCADOPAGO_WEBHOOK_SECRET?.trim();
    if (key && !validSignature(key, signature, requestId, id)) throw new UnauthorizedException('Assinatura do aviso inválida.');
    return this.orders.mercadoPagoWebhook(tenantId, id);
  }

  /**
   * Avisos da maquininha Point (evento Order). O Mercado Pago só aceita um endereço por aplicação, sem a loja:
   * a cobrança diz de quem é, e a situação é sempre consultada na conta dela.
   */
  @SkipThrottle()
  @Post('webhooks/mercadopago')
  @HttpCode(200)
  async mercadoPagoOrderWebhook(
    @Headers('x-signature') signature: string | undefined,
    @Headers('x-request-id') requestId: string | undefined,
    @Query() query: Record<string, string>,
    @Body() body: { type?: string; data?: { id?: string; external_reference?: string } },
  ) {
    const id = String(query['data.id'] ?? body?.data?.id ?? '');
    if ((body?.type ?? query.type) !== 'order' || !/^[A-Za-z0-9]{5,64}$/.test(id)) return { received: true };
    const key = process.env.MERCADOPAGO_WEBHOOK_SECRET?.trim();
    if (key && !validSignature(key, signature, requestId, id)) throw new UnauthorizedException('Assinatura do aviso inválida.');
    await this.point.webhook(id, body?.data?.external_reference);
    return { received: true };
  }

  /** Avisos da maquininha Stone (charge.paid e charge.refunded), com a senha da loja. A situação é consultada na conta dela. */
  @SkipThrottle()
  @Post('webhooks/stone/:tenantId')
  @HttpCode(200)
  async stoneWebhook(@Param('tenantId', ParseUUIDPipe) tenantId: string, @Headers('authorization') authorization: string | undefined, @Body() body: { type?: string; data?: { id?: string; code?: string; order?: { id?: string; code?: string } } }) {
    await this.stone.webhook(tenantId, authorization, body);
    return { received: true };
  }

  /** Volta do dono depois de autorizar a conexão no Mercado Pago: mostra o resultado numa página do site. */
  @Get('mercadopago/retorno')
  async mercadoPagoReturn(@Query('state') state: string | undefined, @Query('code') code: string | undefined, @Res() res: Response) {
    const web = (process.env.PUBLIC_WEB_URL || (process.env.PUBLIC_API_URL ?? '').replace(/\/api\/?$/, '')).replace(/\/$/, '');
    let q: Record<string, string>;
    try {
      q = { ok: '1', loja: await this.accounts.mercadoPagoReturn(state, code) };
    } catch (e) {
      if (!(e instanceof HttpException) || e.getStatus() >= 500) throw e;
      q = { erro: code ? e.message : 'A autorização não foi concluída no Mercado Pago.' };
    }
    res.redirect(`${web}/mercado-pago?${new URLSearchParams(q)}`);
  }

  /** Aviso de pagamento do Asaas da Restora360 (fatura da comissão). Header asaas-access-token = ASAAS_PLATFORM_WEBHOOK_TOKEN. */
  @SkipThrottle()
  @Post('webhooks/asaas-platform')
  @HttpCode(200)
  asaasPlatformWebhook(@Headers('asaas-access-token') token: string | undefined, @Body() body: { event?: string; payment?: { id?: string } }) {
    return this.billing.webhook(token, body);
  }
}
