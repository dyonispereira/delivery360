import { Body, Controller, Get, Header, HttpCode, Ip, Param, ParseUUIDPipe, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, Public, StaffOnly } from '../access/access.decorators';
import type { AuthUser } from '../access/access.types';
import { VendasService } from './vendas.service';
import { CustomerDataDto, InPersonSignatureDto, LeadDto, LeadVisitDto, LeadWithPlanDto, PayCardDto, ProposalDto, SalesPitchDto, SalesSettingsDto, UpdateLeadDto } from './vendas.dto';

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
  async rules(@CurrentUser() actor: AuthUser) {
    const s = await this.svc.settings();
    return {
      maxDiscountBps: s.maxDiscountBps,
      proposalValidDays: s.proposalValidDays,
      annualDefaultBps: s.annualDefaultBps,
      // Até onde ESTE usuário pode ir no anual (vendedor: limite dele; super admin: condição excepcional).
      annualMaxBps: actor.staffRole === 'SUPER_ADMIN' ? s.annualAdminMaxBps : s.annualSellerMaxBps,
      annualSellerMaxBps: s.annualSellerMaxBps,
    };
  }

  @Get('leads')
  leads(@CurrentUser() actor: AuthUser, @Query('status') status?: string, @Query('sellerId') sellerId?: string, @Query('q') q?: string) {
    return this.svc.listLeads(actor, { status, sellerId, q });
  }

  @Post('leads')
  createLead(@CurrentUser() actor: AuthUser, @Body() dto: LeadDto) {
    return this.svc.createLead(actor, dto);
  }

  @Post('leads/with-plan')
  createLeadWithPlan(@CurrentUser() actor: AuthUser, @Body() dto: LeadWithPlanDto) {
    return this.svc.createLeadWithPlan(actor, dto);
  }

  @Get('leads/:id')
  lead(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.getLead(actor, id);
  }

  @Post('leads/:id/visits')
  recordVisit(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: LeadVisitDto) {
    return this.svc.recordVisit(actor, id, dto);
  }

  @Put('leads/:id')
  updateLead(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateLeadDto) {
    return this.svc.updateLead(actor, id, dto);
  }

  @Post('leads/:id/proposals')
  createProposal(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProposalDto) {
    return this.svc.createProposal(actor, id, dto);
  }

  @Post('proposals/:id/contract/review')
  async reviewContract(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CustomerDataDto) {
    const { body, reviewHash } = await this.svc.reviewInPerson(actor, id, dto);
    return { body, reviewHash };
  }

  @Throttle(few(8))
  @Post('proposals/:id/contract/sign')
  signContract(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: InPersonSignatureDto) {
    return this.svc.signInPerson(actor, id, dto);
  }

  @Throttle(few(5))
  @Post('proposals/:id/contract/email')
  emailContract(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.emailContract(actor, id);
  }

  @Header('Cache-Control', 'private, no-store')
  @Get('proposals/:id/contract.pdf')
  async contractPdf(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return new StreamableFile(await this.svc.signedPdf(actor, id), {
      type: 'application/pdf', disposition: 'attachment; filename="contrato-restora360.pdf"',
    });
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

  /** Argumentos de venda de cada plano e módulo (padrão ou o texto do admin). */
  @Get('pitches')
  pitches() {
    return this.svc.pitches();
  }

  @Put('pitches/plan/:id')
  setPlanPitch(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SalesPitchDto) {
    return this.svc.setPitch(actor, 'plan', id, dto);
  }

  @Put('pitches/module/:code')
  setModulePitch(@CurrentUser() actor: AuthUser, @Param('code') code: string, @Body() dto: SalesPitchDto) {
    return this.svc.setPitch(actor, 'module', code, dto);
  }

  @Post('refresh')
  @HttpCode(200)
  refresh() {
    return this.svc.refreshAll();
  }
}

/** Página da proposta para o cliente (sem login): consulta e pagamento. */
@Public()
@Controller('public/sales')
export class SalesPublicController {
  constructor(private readonly svc: VendasService) {}

  @Get('proposals/:token')
  view(@Param('token') token: string) {
    return this.svc.publicView(token);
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

}
