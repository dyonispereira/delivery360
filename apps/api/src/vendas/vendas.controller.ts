import { Body, Controller, Get, HttpCode, Ip, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { CurrentUser, Public, StaffOnly } from '../access/access.decorators';
import type { AuthUser } from '../access/access.types';
import { VendasService } from './vendas.service';
import { CustomerDataDto, LeadDto, PayCardDto, ProposalDto, SalesSettingsDto, UpdateLeadDto } from './vendas.dto';

const few = (n: number) => ({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : n, ttl: 60_000 } });

/** Portal do vendedor (o super admin também usa). Vendedor só vê os próprios leads. */
@StaffOnly('SUPER_ADMIN', 'SELLER')
@Controller('sales')
export class SalesController {
  constructor(private readonly svc: VendasService) {}

  @Get('catalog')
  catalog() {
    return this.svc.catalog();
  }

  @Get('settings')
  async rules() {
    const s = await this.svc.settings();
    return { maxDiscountBps: s.maxDiscountBps, proposalValidDays: s.proposalValidDays };
  }

  @Get('leads')
  leads(@CurrentUser() actor: AuthUser, @Query('status') status?: string, @Query('sellerId') sellerId?: string, @Query('q') q?: string) {
    return this.svc.listLeads(actor, { status, sellerId, q });
  }

  @Post('leads')
  createLead(@CurrentUser() actor: AuthUser, @Body() dto: LeadDto) {
    return this.svc.createLead(actor, dto);
  }

  @Get('leads/:id')
  lead(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.getLead(actor, id);
  }

  @Put('leads/:id')
  updateLead(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateLeadDto) {
    return this.svc.updateLead(actor, id, dto);
  }

  @Post('leads/:id/proposals')
  createProposal(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProposalDto) {
    return this.svc.createProposal(actor, id, dto);
  }

  @Post('proposals/:id/cancel')
  @HttpCode(200)
  cancelProposal(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.cancelProposal(actor, id);
  }
}

/** Gestão das vendas pela GestorPec. */
@StaffOnly('SUPER_ADMIN')
@Controller('admin/sales')
export class SalesAdminController {
  constructor(private readonly svc: VendasService) {}

  @Get('overview')
  overview(@Query('from') from?: string, @Query('to') to?: string) {
    const start = /^\d{4}-\d{2}-\d{2}$/.test(from ?? '') ? new Date(`${from}T03:00:00Z`) : new Date(Date.now() - 30 * 86_400_000);
    const end = /^\d{4}-\d{2}-\d{2}$/.test(to ?? '') ? new Date(new Date(`${to}T03:00:00Z`).getTime() + 86_400_000) : new Date(Date.now() + 86_400_000);
    return this.svc.overview(start, end);
  }

  @Get('settings')
  settings() {
    return this.svc.settings();
  }

  @Put('settings')
  setSettings(@CurrentUser() actor: AuthUser, @Body() dto: SalesSettingsDto) {
    return this.svc.setSettings(actor, dto);
  }

  @Post('refresh')
  @HttpCode(200)
  refresh() {
    return this.svc.refreshAll();
  }
}

/** Página da proposta para o cliente (sem login): dados, assinatura e pagamento. */
@Public()
@Controller('public/sales')
export class SalesPublicController {
  constructor(private readonly svc: VendasService) {}

  @Get('proposals/:token')
  view(@Param('token') token: string) {
    return this.svc.publicView(token);
  }

  @Throttle(few(6))
  @Post('proposals/:token/sign')
  @HttpCode(200)
  sign(@Param('token') token: string, @Body() dto: CustomerDataDto) {
    return this.svc.sign(token, dto);
  }

  @Post('proposals/:token/fake-sign')
  @HttpCode(200)
  fakeSign(@Param('token') token: string) {
    return this.svc.fakeSign(token);
  }

  @Get('proposals/:token/pix')
  pix(@Param('token') token: string) {
    return this.svc.pix(token);
  }

  @Throttle(few(6))
  @Post('proposals/:token/pay-card')
  @HttpCode(200)
  payCard(@Param('token') token: string, @Body() dto: PayCardDto, @Ip() ip: string) {
    return this.svc.payCard(token, dto, (ip ?? '').replace(/^::ffff:/, '') || '127.0.0.1');
  }

  @Throttle(few(20))
  @Post('proposals/:token/check')
  @HttpCode(200)
  check(@Param('token') token: string) {
    return this.svc.checkPayment(token);
  }

  @Post('proposals/:token/fake-pay')
  @HttpCode(200)
  fakePay(@Param('token') token: string) {
    return this.svc.fakePay(token);
  }

  /** Webhook da Autentique: cadastre a URL com ?token=AUTENTIQUE_WEBHOOK_TOKEN no painel deles. */
  @SkipThrottle()
  @Post('webhooks/autentique')
  @HttpCode(200)
  autentique(@Query('token') token: string | undefined, @Body() body: unknown) {
    return this.svc.autentiqueWebhook(token, body);
  }
}
