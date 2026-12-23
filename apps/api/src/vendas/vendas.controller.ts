import { Body, Controller, Get, Header, HttpCode, Param, ParseEnumPipe, ParseUUIDPipe, Post, Put, Query, StreamableFile } from '@nestjs/common';
import { LeadStatus, VisitResult } from '@prisma/client';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, Public, StaffOnly } from '../access/access.decorators';
import { ClientIp } from '../core/client-ip';
import { assertDay, isDay } from '../core/day';
import type { AuthUser } from '../access/access.types';
import { VendasService } from './vendas.service';
import { CompanyLookupService } from './company-lookup.service';
import { VisitasService } from './visitas.service';
import { SellerCommissionService } from './seller-commission.service';
import { CarteiraService } from './carteira.service';
import { monthOf } from '@delivery360/shared';
import {
  ApproveEntriesDto, CommissionConfigDto, SellerDto, GoalDto, PayoutDto, RetroactiveDto, ReversalDto, ReviewRateDto, SellerRatesDto, SuggestGoalDto,
} from './vendas.dto';
import { CustomerDataDto, DirectProposalDto, FollowUpDto, InPersonSignatureDto, LeadDto, LeadRulesDto, TransferLeadDto, OwnerCheckDto, PayCardDto, ProposalDto, ResolvePaymentIssueDto, SalesPitchDto, SalesSettingsDto, UpdateLeadDto, VisitDto } from './vendas.dto';

/** Filtro vazio da tela (`?status=`) = sem filtro. */
const EMPTY_IS_NONE = { transform: (v: unknown) => (v === '' ? undefined : v) };
const OPTIONAL_UUID = new ParseUUIDPipe({ optional: true });
const few = (n: number) => ({ default: { limit: process.env.NODE_ENV === 'test' ? 1000 : n, ttl: 60_000 } });

/** Portal do vendedor (o super admin também usa). Vendedor só vê os próprios leads. */
@StaffOnly('SUPER_ADMIN', 'SELLER')
@Controller('sales')
export class SalesController {
  constructor(
    private readonly svc: VendasService,
    private readonly visits: VisitasService,
    private readonly commissions: SellerCommissionService,
    private readonly companies: CompanyLookupService,
  ) {}

  // ---------- Meu desempenho ----------

  /** Vendedor: só os próprios dados (o id vem do login, nunca da tela). Super admin pode escolher o vendedor. */
  @Get('performance')
  async performance(@CurrentUser() actor: AuthUser, @Query('month') month?: string, @Query('sellerId', EMPTY_IS_NONE, OPTIONAL_UUID) sellerId?: string) {
    const { timezone } = await this.commissions.commercial();
    const id = actor.staffRole === 'SUPER_ADMIN' && sellerId ? sellerId : actor.id;
    return this.commissions.performance(id, month || monthOf(new Date(), timezone));
  }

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

  /** Vendedores para filtro e atribuição (o vendedor só vê a si mesmo). */
  @Get('sellers')
  sellers(@CurrentUser() actor: AuthUser) {
    return this.svc.sellers(actor);
  }

  /** Ramos do restaurante para o cadastro. Também usado no painel admin (gestor de conta). */
  @StaffOnly('SUPER_ADMIN', 'ACCOUNT_MANAGER', 'SELLER')
  @Get('segments')
  segments() {
    return this.svc.segments();
  }

  @Get('leads')
  leads(@CurrentUser() actor: AuthUser, @Query('status', EMPTY_IS_NONE, new ParseEnumPipe(LeadStatus, { optional: true })) status?: LeadStatus, @Query('sellerId', EMPTY_IS_NONE, OPTIONAL_UUID) sellerId?: string, @Query('q') q?: string) {
    return this.svc.listLeads(actor, { status, sellerId, q });
  }

  @Post('leads')
  createLead(@CurrentUser() actor: AuthUser, @Body() dto: LeadDto) {
    return this.svc.createLead(actor, dto);
  }

  /** Clientes parecidos antes de cadastrar (mesmo WhatsApp ou nome). */
  @Get('leads/match')
  match(@CurrentUser() actor: AuthUser, @Query('phone') phone?: string, @Query('name') name?: string) {
    return this.svc.matchLeads(actor, phone, name);
  }

  @Get('leads/:id')
  lead(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.getLead(actor, id);
  }

  @Put('leads/:id')
  updateLead(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateLeadDto) {
    return this.svc.updateLead(actor, id, dto);
  }

  /** Registra o acompanhamento (não responde, pediu tempo até tal dia...). */
  @Post('leads/:id/follow-ups')
  followUp(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: FollowUpDto) {
    return this.svc.followUp(actor, id, dto);
  }

  @Post('leads/:id/proposals')
  createProposal(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ProposalDto) {
    return this.svc.createProposal(actor, id, dto);
  }

  /** Montador central: escolhe o pacote, cadastra/seleciona o cliente e confirma (origem Direta ou Visita). */
  @Throttle(few(20))
  @Post('proposals')
  directProposal(@CurrentUser() actor: AuthUser, @Body() dto: DirectProposalDto) {
    return this.svc.directProposal(actor, dto);
  }

  @Get('proposals/:id')
  proposal(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.getProposal(actor, id);
  }

  /** Gera ou recupera a cobrança da proposta assinada (uma só por proposta). */
  @Throttle(few(10))
  @Post('proposals/:id/charge')
  @HttpCode(200)
  charge(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.svc.sellerCharge(actor, id);
  }

  // ---------- Visitas ----------

  @Get('visits')
  listVisits(
    @CurrentUser() actor: AuthUser,
    @Query('q') q?: string, @Query('from') from?: string, @Query('to') to?: string,
    @Query('result', EMPTY_IS_NONE, new ParseEnumPipe(VisitResult, { optional: true })) result?: VisitResult,
    @Query('sellerId', EMPTY_IS_NONE, OPTIONAL_UUID) sellerId?: string, @Query('leadId', EMPTY_IS_NONE, OPTIONAL_UUID) leadId?: string,
  ) {
    return this.visits.list(actor, { q, from, to, result, sellerId, leadId });
  }

  @Post('visits')
  createVisit(@CurrentUser() actor: AuthUser, @Body() dto: VisitDto) {
    return this.visits.create(actor, dto);
  }

  @Get('visits/:id')
  visit(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.visits.get(actor, id);
  }

  @Put('visits/:id')
  updateVisit(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: VisitDto) {
    return this.visits.update(actor, id, dto);
  }

  /** Enquanto digita: o CPF do responsável é de sócio, administrador ou titular do CNPJ? */
  @Throttle(few(30))
  @Post('owner-check')
  @HttpCode(200)
  ownerCheck(@Body() dto: OwnerCheckDto) {
    return this.companies.checkOwner(dto.cnpj, dto.cpf, dto.name);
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
  constructor(
    private readonly svc: VendasService,
    private readonly commissions: SellerCommissionService,
    private readonly portfolio: CarteiraService,
  ) {}

  // ---------- Carteira: transferência, prazo e repasse automático ----------

  @Post('leads/:id/transfer')
  @HttpCode(200)
  transfer(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: TransferLeadDto) {
    return this.portfolio.transfer(actor, id, dto);
  }

  @Get('lead-rules')
  leadRules() {
    return this.portfolio.panel();
  }

  @Put('lead-rules')
  setLeadRules(@CurrentUser() actor: AuthUser, @Body() dto: LeadRulesDto) {
    return this.portfolio.setRules(actor, dto);
  }

  /** Quantos leads já venceriam com esta regra, antes de salvar. */
  @Post('lead-rules/preview')
  @HttpCode(200)
  previewLeadRules(@Body() dto: LeadRulesDto) {
    return this.portfolio.preview(dto);
  }

  // ---------- Vendedores: comissão comercial, metas, aprovação e baixa ----------

  @Get('commission-config')
  commissionConfig() {
    return this.commissions.config();
  }

  @Put('commission-config')
  setCommissionConfig(@CurrentUser() actor: AuthUser, @Body() dto: CommissionConfigDto) {
    return this.commissions.setConfig(actor, { ...dto, defaultBps: dto.defaultBps ?? null });
  }

  @Get('sellers')
  async sellersSummary(@Query('month') month?: string) {
    const { timezone } = await this.commissions.commercial();
    return this.commissions.sellersSummary(month || monthOf(new Date(), timezone));
  }

  @Put('sellers/:id')
  updateSeller(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SellerDto) {
    return this.commissions.updateSeller(actor, id, dto);
  }

  @Get('sellers/:id/rates')
  sellerRates(@Param('id', ParseUUIDPipe) id: string) {
    return this.commissions.sellerRates(id);
  }

  @Put('sellers/:id/rates')
  setSellerRates(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SellerRatesDto) {
    return this.commissions.setSellerRates(actor, id, dto.rates.map((r) => ({ planId: r.planId, bps: r.bps ?? null })));
  }

  @Get('sellers/:id/goals/:month')
  goals(@Param('id', ParseUUIDPipe) id: string, @Param('month') month: string) {
    return this.commissions.goals(id, month);
  }

  @Put('sellers/:id/goals/:month')
  setGoal(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('month') month: string, @Body() dto: GoalDto) {
    return this.commissions.setGoal(actor, id, month, { qualifiedVisits: dto.qualifiedVisits ?? null, contracts: dto.contracts ?? null, revenueCents: dto.revenueCents ?? null });
  }

  @Post('sellers/:id/goals/:month/suggest')
  @HttpCode(200)
  suggest(@Param('id', ParseUUIDPipe) id: string, @Param('month') month: string, @Body() dto: SuggestGoalDto) {
    return this.commissions.suggest(id, month, dto);
  }

  @Get('sellers/:id/performance')
  async sellerPerformance(@Param('id', ParseUUIDPipe) id: string, @Query('month') month?: string) {
    const { timezone } = await this.commissions.commercial();
    return this.commissions.performance(id, month || monthOf(new Date(), timezone));
  }

  @Post('commission-entries/approve')
  @HttpCode(200)
  approve(@CurrentUser() actor: AuthUser, @Body() dto: ApproveEntriesDto) {
    return this.commissions.approve(actor, dto.entryIds);
  }

  @Post('sellers/:id/payouts')
  payout(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PayoutDto) {
    return this.commissions.payout(actor, id, dto);
  }

  @Post('commissions/:id/rate')
  @HttpCode(200)
  reviewRate(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewRateDto) {
    return this.commissions.reviewRate(actor, id, dto.bps);
  }

  @Post('commissions/:id/reversal')
  @HttpCode(200)
  reversal(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReversalDto) {
    return this.commissions.registerReversal(actor, id, dto);
  }

  /** Retroativo (contratos antes da ativação): sem proposalIds = só prévia; com = aplica (auditado). */
  @Post('commissions/retroactive')
  @HttpCode(200)
  retroactive(@CurrentUser() actor: AuthUser, @Body() dto: RetroactiveDto) {
    assertDay(dto.from);
    assertDay(dto.to);
    const from = new Date(`${dto.from}T03:00:00Z`);
    const to = new Date(new Date(`${dto.to}T03:00:00Z`).getTime() + 86_400_000);
    return this.commissions.retroactive(actor, from, to, dto.proposalIds?.length ? dto.proposalIds : null);
  }

  @Get('overview')
  overview(@Query('from') from?: string, @Query('to') to?: string) {
    const start = isDay(from) ? new Date(`${from}T03:00:00Z`) : new Date(Date.now() - 30 * 86_400_000);
    const end = isDay(to) ? new Date(new Date(`${to}T03:00:00Z`).getTime() + 86_400_000) : new Date(Date.now() + 86_400_000);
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

  /** Pagamentos que não seguiram o caminho normal (CNPJ repetido, sem destino, estornado) e esperam a equipe. */
  @Get('payment-issues')
  paymentIssues() {
    return this.svc.paymentIssues();
  }

  @Post('payment-issues/:id/resolve')
  @HttpCode(200)
  resolvePaymentIssue(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ResolvePaymentIssueDto) {
    return this.svc.resolvePaymentIssue(actor, id, dto.action);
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
  payCard(@Param('token') token: string, @Body() dto: PayCardDto, @ClientIp() ip: string) {
    return this.svc.payCard(token, dto, ip);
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
