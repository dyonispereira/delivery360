import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import { Prisma } from '@prisma/client';
import { annualQuote, BRAND_NAME, contactStart, formatBRL, leadDeadline, isModuleCode, phoneKey, MODULE_PITCH_DEFAULTS, PLAN_PITCH_DEFAULTS, planCommissionRate, resolvePitch, type LeadRules } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { listSegments, resolveSegment } from '../core/segments';
import type { AuthUser } from '../access/access.types';
import { AsaasClient, AsaasError, type FetchLike } from '../payments/asaas.client';
import { CommissionBillingService, platformAsaas } from '../comissao/commission-billing.service';
import { brazilDay, dueDay } from '../comissao/billing-rules';
import {
  billingStartsAt, buildProposal, checkAnnualDiscount, checkAnnualLimits, checkDiscount, closingFor, DEFAULT_CONTRACT_TEMPLATE, fillContract,
  freeRuleOf, paidMonths, SalesRuleError, type ProposalItem,
} from './sales-rules';
import { contractPdf, type SignatureStroke } from './contract-pdf';
import { sendContractEmail } from './contract-email';
import { CompanyLookupService } from './company-lookup.service';
import { SellerCommissionService } from './seller-commission.service';
import { CarteiraService } from './carteira.service';
import type { CustomerDataDto, DirectProposalDto, FollowUpDto, InPersonSignatureDto, LeadDto, PayCardDto, ProposalDto, SalesPitchDto, SalesSettingsDto, UpdateLeadDto } from './vendas.dto';

const PAID = ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'];
/** Pagamento devolvido ao cliente (estorno ou chargeback): ajusta a comissão do vendedor. */
const REVERSED = ['REFUNDED', 'CHARGEBACK_REQUESTED', 'CHARGEBACK_DISPUTE', 'AWAITING_CHARGEBACK_REVERSAL'];
/** Trava curta (criar a cobrança no Asaas ou pagar com cartão). */
const LOCK_MS = 45_000;

type PaymentIssue = 'CNPJ_EXISTS' | 'UNMATCHED' | 'REVERSED';

type ProposalMoney = {
  billingMode: 'MONTHLY' | 'ANNUAL';
  monthlyCents: number;
  setupCents: number;
  discountMonthlyCents: number;
  discountSetupCents: number;
  annualDiscountBps: number;
  annualListCents: number;
  annualTotalCents: number;
};
const webUrl = () => (process.env.PUBLIC_WEB_URL ?? 'http://localhost:3000').replace(/\/$/, '');
/** Cobrança simulada (sem Asaas) só fora de produção, junto com a assinatura simulada. */
const fakeAllowed = () => process.env.SALES_FAKE_SIGNATURE === 'true' && process.env.NODE_ENV !== 'production';

const rule = <T>(fn: () => T): T => {
  try {
    return fn();
  } catch (e) {
    if (e instanceof SalesRuleError) throw new BadRequestException(e.message);
    throw e;
  }
};

/**
 * Portal de vendas da GestorPec: lead → proposta → contrato presencial → pagamento (Asaas da GestorPec)
 * → restaurante criado "aguardando implantação" com os módulos contratados.
 */
@Injectable()
export class VendasService implements OnModuleInit {
  private readonly log = new Logger(VendasService.name);
  /** Troca nos testes. */
  fetchImpl: FetchLike | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly billing: CommissionBillingService,
    private readonly commissions: SellerCommissionService,
    private readonly companies: CompanyLookupService,
    private readonly portfolio: CarteiraService,
  ) {}

  /** O Asaas da GestorPec manda um webhook só: o que não for fatura mensal pode ser cobrança de venda. */
  onModuleInit() {
    this.billing.onOtherPayment = (paymentId) => this.onAsaasPayment(paymentId);
  }

  private asaas() {
    const cfg = platformAsaas();
    return cfg ? new AsaasClient(cfg.apiKey, cfg.sandbox, this.fetchImpl) : null;
  }

  // ---------- Regras (admin) ----------

  async settings() {
    const s = await this.prisma.salesSettings.findUnique({ where: { id: 'default' } });
    return {
      maxDiscountBps: s?.maxDiscountBps ?? 0,
      sellerCommissionBps: s?.sellerCommissionBps ?? 0,
      proposalValidDays: s?.proposalValidDays ?? 7,
      contractTemplate: s?.contractTemplate || DEFAULT_CONTRACT_TEMPLATE,
      customTemplate: !!s?.contractTemplate,
      annualDefaultBps: s?.annualDefaultBps ?? 3500,
      annualSellerMaxBps: s?.annualSellerMaxBps ?? 4000,
      annualAdminMaxBps: s?.annualAdminMaxBps ?? 4500,
      signature: 'in_person' as const,
      asaasConfigured: !!platformAsaas(),
    };
  }

  async setSettings(actor: AuthUser, dto: SalesSettingsDto) {
    const before = await this.settings();
    const template = dto.contractTemplate?.trim();
    const data = {
      maxDiscountBps: dto.maxDiscountBps,
      sellerCommissionBps: dto.sellerCommissionBps ?? before.sellerCommissionBps,
      proposalValidDays: dto.proposalValidDays,
      contractTemplate: template && template !== DEFAULT_CONTRACT_TEMPLATE ? template : null,
      annualDefaultBps: dto.annualDefaultBps ?? before.annualDefaultBps,
      annualSellerMaxBps: dto.annualSellerMaxBps ?? before.annualSellerMaxBps,
      annualAdminMaxBps: dto.annualAdminMaxBps ?? before.annualAdminMaxBps,
    };
    rule(() => checkAnnualLimits(data));
    await this.prisma.salesSettings.upsert({ where: { id: 'default' }, update: data, create: { id: 'default', ...data } });
    await this.audit.log({ userId: actor.id, action: 'sales.settings', entity: 'sales_settings', entityId: 'default', before, after: data });
    return this.settings();
  }

  /** Comissão padrão da rede (só nas vendas pagas online). */
  private async defaultCommission() {
    const s = await this.prisma.platformSettings.findUnique({ where: { id: 'default' }, select: { commissionBps: true, commissionFixedCents: true } });
    return { bps: s?.commissionBps ?? 0, fixedCents: s?.commissionFixedCents ?? 0 };
  }

  /** Planos e módulos à venda, com preço (do cadastro de planos). */
  async catalog() {
    const [plans, modules, defaultCommission] = await Promise.all([
      this.prisma.plan.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], include: { modules: { select: { moduleCode: true } } } }),
      this.prisma.module.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      this.defaultCommission(),
    ]);
    return {
      defaultCommission,
      plans: plans.map((p) => ({
        id: p.id, name: p.name, description: p.description, monthlyCents: p.monthlyCents, setupCents: p.setupCents,
        highlight: p.highlight, active: p.active, modules: p.modules.map((m) => m.moduleCode),
        freeOrdersPerMonth: p.freeOrdersPerMonth, overLimitCents: p.overLimitCents,
        commission: planCommissionRate(p, defaultCommission),
        pitch: resolvePitch(p, PLAN_PITCH_DEFAULTS[p.name]),
      })),
      modules: modules.map((m) => ({
        code: m.code, name: m.name, description: m.description, monthlyCents: m.monthlyCents, setupCents: m.setupCents, service: m.service, active: m.active,
        pitch: resolvePitch(m, isModuleCode(m.code) ? MODULE_PITCH_DEFAULTS[m.code] : undefined),
      })),
    };
  }

  /** Para o admin editar: o texto em uso, o salvo e o padrão de cada plano e módulo. */
  async pitches() {
    const [plans, modules] = await Promise.all([
      this.prisma.plan.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      this.prisma.module.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
    ]);
    const row = (kind: 'plan' | 'module', key: string, name: string, active: boolean, saved: { salesPitch: string | null; salesResults: string[]; salesHook: string | null }, def?: { pitch: string; results: string[]; hook?: string }) => ({
      kind, key, name, active, ...resolvePitch(saved, def), defaults: def ?? null,
    });
    return {
      plans: plans.map((p) => row('plan', p.id, p.name, p.active, p, PLAN_PITCH_DEFAULTS[p.name])),
      modules: modules.map((m) => row('module', m.code, m.name, m.active, m, isModuleCode(m.code) ? MODULE_PITCH_DEFAULTS[m.code] : undefined)),
    };
  }

  /** Salva o argumento de um plano ou módulo. Tudo vazio volta para o padrão. */
  async setPitch(actor: AuthUser, kind: 'plan' | 'module', key: string, dto: SalesPitchDto) {
    const data = {
      salesPitch: dto.pitch?.trim() || null,
      salesResults: dto.results.map((r) => r.trim()).filter(Boolean),
      salesHook: dto.hook?.trim() || null,
    };
    const found = kind === 'plan' ? await this.prisma.plan.findUnique({ where: { id: key } }) : await this.prisma.module.findUnique({ where: { code: key } });
    if (!found) throw new NotFoundException(kind === 'plan' ? 'Plano não encontrado.' : 'Módulo não encontrado.');
    if (kind === 'plan') await this.prisma.plan.update({ where: { id: key }, data });
    else await this.prisma.module.update({ where: { code: key }, data });
    await this.audit.log({
      userId: actor.id, action: 'sales.pitch', entity: kind, entityId: key,
      before: { salesPitch: found.salesPitch, salesResults: found.salesResults, salesHook: found.salesHook }, after: data,
    });
    return (await this.pitches())[kind === 'plan' ? 'plans' : 'modules'].find((r) => r.key === key);
  }

  // ---------- Leads ----------

  /** Vendedor só vê os próprios; super admin vê todos. */
  private scope(actor: AuthUser): Prisma.LeadWhereInput {
    return actor.staffRole === 'SUPER_ADMIN' ? {} : { sellerId: actor.id };
  }

  /** Proposta própria ou de um lead que veio para a carteira do vendedor (ex.: assinada antes da transferência). */
  private proposalScope(actor: AuthUser): Prisma.ProposalWhereInput {
    return actor.staffRole === 'SUPER_ADMIN' ? {} : { OR: [{ sellerId: actor.id }, { lead: { sellerId: actor.id } }] };
  }

  private async lead(actor: AuthUser, id: string) {
    const lead = await this.prisma.lead.findFirst({ where: { id, ...this.scope(actor) } });
    if (!lead) throw new NotFoundException('Lead não encontrado ou fora da sua carteira.');
    return lead;
  }

  /** Ramos para o cadastro (lista padrão + os já cadastrados). */
  segments() {
    return listSegments(this.prisma);
  }

  async listLeads(actor: AuthUser, filter: { status?: string; sellerId?: string; q?: string }) {
    const where: Prisma.LeadWhereInput = { ...this.scope(actor) };
    if (filter.status) where.status = filter.status as never;
    if (filter.sellerId && actor.staffRole === 'SUPER_ADMIN') where.sellerId = filter.sellerId;
    if (filter.q?.trim()) {
      const q = filter.q.trim();
      where.OR = [{ restaurantName: { contains: q, mode: 'insensitive' } }, { contactName: { contains: q, mode: 'insensitive' } }, { phone: { contains: q } }];
    }
    const leads = await this.prisma.lead.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      take: 300,
      include: {
        seller: { select: { id: true, name: true, staffRole: true } },
        proposals: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, status: true, monthlyCents: true, setupCents: true, discountMonthlyCents: true, discountSetupCents: true } },
      },
    });
    const rules = await this.portfolio.rules();
    return leads.map(({ proposals, ...l }) => ({ ...l, lastProposal: proposals[0] ?? null, deadline: this.deadline(l, rules) }));
  }

  /** Prazo do vendedor com o lead (só "Em contato" de vendedor; lead do admin não tem prazo). */
  private deadline(l: { status: string; contactSince: Date | null; contactSituation: string | null; contactUntil: Date | null; seller: { staffRole: string | null } }, rules: LeadRules) {
    return l.status === 'CONTACT' && l.seller.staffRole === 'SELLER' ? leadDeadline(l, rules) : null;
  }

  async followUp(actor: AuthUser, id: string, dto: FollowUpDto) {
    await this.portfolio.followUp(actor, await this.lead(actor, id), dto);
    return this.getLead(actor, id);
  }

  async getLead(actor: AuthUser, id: string) {
    await this.lead(actor, id);
    const lead = await this.prisma.lead.findUniqueOrThrow({
      where: { id },
      include: {
        seller: { select: { id: true, name: true, staffRole: true } },
        tenant: { select: { id: true, name: true, status: true } },
        proposals: { orderBy: { createdAt: 'desc' }, include: { contract: { select: { status: true, signedAt: true, provider: true, emailSentAt: true } }, charges: { orderBy: { createdAt: 'desc' } } } },
      },
    });
    const [rules, history] = await Promise.all([this.portfolio.rules(), this.portfolio.history(id)]);
    return { ...lead, deadline: this.deadline(lead, rules), history, proposals: lead.proposals.map((p) => this.proposalView(p)) };
  }

  async createLead(actor: AuthUser, dto: LeadDto) {
    const data = await this.leadData(dto);
    const lead = await this.prisma.$transaction(async (tx) => {
      await this.portfolio.assertFree(tx, actor, dto.phone);
      return tx.lead.create({ data: { ...data, sellerId: actor.id } });
    });
    await this.audit.log({ userId: actor.id, action: 'sales.lead_create', entity: 'lead', entityId: lead.id, after: lead });
    return lead;
  }

  async updateLead(actor: AuthUser, id: string, dto: UpdateLeadDto) {
    const before = await this.lead(actor, id);
    if (dto.status === 'WON' && before.status !== 'WON') throw new BadRequestException('O lead vira "Ganho" sozinho quando o pagamento entra.');
    if (before.status === 'WON' && dto.status !== 'WON') throw new BadRequestException('Venda fechada não volta para o funil.');
    if (dto.status === 'NEW' && ['CONTACT', 'PROPOSAL'].includes(before.status)) throw new BadRequestException('Lead em andamento não volta para "Novo".');
    const enters = dto.status === 'CONTACT' && before.status !== 'CONTACT';
    const contactSince = enters ? contactStart(before, await this.portfolio.rules()) : before.contactSince;
    const data = await this.leadData(dto);
    const after = await this.prisma.$transaction(async (tx) => {
      const reopens = before.status === 'LOST' && dto.status !== 'LOST';
      if (reopens || data.phone !== before.phone) await this.portfolio.assertFree(tx, actor, data.phone, id);
      const { count } = await tx.lead.updateMany({
        where: { id, sellerId: before.sellerId },
        data: { ...data, status: dto.status, contactSince, lostReason: dto.status === 'LOST' ? dto.lostReason?.trim() || null : null },
      });
      if (!count) throw new ConflictException('Este lead acabou de mudar de vendedor. Recarregue a página.');
      return tx.lead.findUniqueOrThrow({ where: { id } });
    });
    await this.audit.log({ userId: actor.id, action: 'sales.lead_update', entity: 'lead', entityId: id, before, after });
    return after;
  }

  private async leadData(dto: LeadDto) {
    return {
      restaurantName: dto.restaurantName.trim(),
      segment: await resolveSegment(this.prisma, dto.segment),
      contactName: dto.contactName.trim(),
      phone: dto.phone.replace(/\D/g, ''),
      email: dto.email?.trim().toLowerCase() || null,
      city: dto.city?.trim() || null,
      source: dto.source?.trim() || null,
      notes: dto.notes?.trim() || null,
    };
  }

  // ---------- Propostas ----------

  async createProposal(actor: AuthUser, leadId: string, dto: ProposalDto) {
    return this.newProposal(actor, { leadId, origin: 'LEAD' }, dto);
  }

  /** Montador central: cliente escolhido ou cadastrado agora, numa operação só (sem lead duplicado em clique repetido). */
  async directProposal(actor: AuthUser, dto: DirectProposalDto) {
    if (!dto.leadId && !dto.lead) throw new BadRequestException('Escolha ou cadastre o cliente.');
    return this.newProposal(actor, { leadId: dto.leadId, newLead: dto.leadId ? undefined : dto.lead, origin: 'DIRECT' }, dto);
  }

  /** Visita no escopo do usuário (vendedor só as próprias). */
  async visitInScope(actor: AuthUser, id: string) {
    const visit = await this.prisma.salesVisit.findFirst({ where: { id, ...(actor.staffRole === 'SUPER_ADMIN' ? {} : { sellerId: actor.id }) } });
    if (!visit) throw new NotFoundException('Visita não encontrada.');
    return visit;
  }

  /**
   * Cria a proposta com os preços do servidor (congelados).
   * - `requestKey`: repetir o mesmo pedido (duplo clique, nova tentativa) devolve a proposta já criada.
   * - `expectedClosingCents`: se o total mudou desde que a tela calculou, recusa e pede nova confirmação.
   * - `visitId`: liga a proposta à visita (origem Visita) e, se a visita não tinha cliente, ao lead escolhido/criado.
   */
  private async newProposal(actor: AuthUser, who: { leadId?: string; newLead?: LeadDto; origin: 'LEAD' | 'DIRECT' }, dto: ProposalDto) {
    const isSuper = actor.staffRole === 'SUPER_ADMIN';
    const repeated = async () => {
      const done = dto.requestKey ? await this.prisma.proposal.findUnique({ where: { requestKey: dto.requestKey } }) : null;
      if (done && !isSuper && done.sellerId !== actor.id) throw new NotFoundException('Proposta não encontrada.');
      return done ? this.proposalView(done) : null;
    };
    const again = await repeated();
    if (again) return again;

    const lead = who.leadId ? await this.lead(actor, who.leadId) : null;
    if (lead?.status === 'WON') throw new BadRequestException('Este lead já fechou.');
    const visit = dto.visitId ? await this.visitInScope(actor, dto.visitId) : null;
    if (visit && lead && visit.leadId && visit.leadId !== lead.id) throw new BadRequestException('Esta visita está ligada a outro cliente.');
    if (visit) {
      const signed = await this.prisma.proposal.findFirst({ where: { visitId: visit.id, status: { in: ['SIGNING', 'SIGNED'] } }, select: { id: true } });
      if (signed) throw new ConflictException('Esta visita já tem proposta assinada. Continue por ela.');
    }

    const [catalog, settings] = await Promise.all([this.catalog(), this.settings()]);
    const built = rule(() => buildProposal(catalog, { planId: dto.planId, moduleCodes: dto.moduleCodes }, settings.annualDefaultBps));
    const billingMode = dto.billingMode ?? 'MONTHLY';
    const free = !!freeRuleOf(built.items);
    if (free && billingMode === 'ANNUAL') throw new BadRequestException('O plano grátis não tem anual à vista na assinatura. Para vender 12 meses, escolha o plano Cardápio Digital.');
    const discount = { monthlyCents: dto.discountMonthlyCents, setupCents: dto.discountSetupCents };
    // Anual: o desconto é só o percentual anual sobre 12 × mensalidade (não soma com desconto mensal na mesma base).
    if (billingMode === 'ANNUAL' && discount.monthlyCents > 0) {
      throw new BadRequestException('No anual à vista o desconto é o percentual anual; deixe o desconto na mensalidade em zero.');
    }
    rule(() => checkDiscount(built, discount, settings.maxDiscountBps, isSuper));
    const annualDiscountBps = billingMode === 'ANNUAL' ? (dto.annualDiscountBps ?? settings.annualDefaultBps) : 0;
    if (billingMode === 'ANNUAL') rule(() => checkAnnualDiscount(annualDiscountBps, settings, isSuper));
    const quote = billingMode === 'ANNUAL' ? annualQuote(built.monthlyCents, annualDiscountBps) : null;
    const frozen = {
      billingMode,
      annualDiscountBps,
      annualListCents: quote?.listCents ?? 0,
      annualTotalCents: quote?.totalCents ?? 0,
    };
    const closing = closingFor({ ...built, ...frozen, discountMonthlyCents: discount.monthlyCents, discountSetupCents: discount.setupCents });
    // Plano grátis sem avulsos: nada a pagar, o restaurante é criado na assinatura.
    if (closing < 500 && !(free && closing === 0)) throw new BadRequestException('O fechamento precisa ser de pelo menos R$ 5,00 (mínimo do Asaas).');
    if (dto.expectedClosingCents !== undefined && dto.expectedClosingCents !== closing) {
      throw new ConflictException({
        statusCode: 409, code: 'PRICE_CHANGED', closingCents: closing,
        message: `Os preços foram atualizados: o total agora é ${formatBRL(closing)}. Confira os valores e confirme de novo.`,
      });
    }
    const plan = catalog.plans.find((p) => p.id === dto.planId);
    const validUntil = new Date(`${dueDay(settings.proposalValidDays)}T00:00:00Z`);
    const origin = visit ? 'VISIT' : who.origin;

    try {
      const proposal = await this.prisma.$transaction(async (tx) => {
        if (!lead || lead.status === 'LOST') await this.portfolio.assertFree(tx, actor, lead?.phone ?? who.newLead!.phone, lead?.id);
        const target = lead ?? (await tx.lead.create({
          data: { ...await this.leadData(who.newLead!), source: who.newLead!.source?.trim() || (visit ? 'Visita' : null), sellerId: visit?.sellerId ?? actor.id },
        }));
        if (!lead) await this.audit.log({ userId: actor.id, action: 'sales.lead_create', entity: 'lead', entityId: target.id, after: target }, tx);
        // Proposta nova substitui as abertas do mesmo lead (só vale a última).
        await tx.proposal.updateMany({ where: { leadId: target.id, status: { in: ['DRAFT', 'SENT'] } }, data: { status: 'CANCELLED' } });
        const p = await tx.proposal.create({
          data: {
            leadId: target.id,
            sellerId: target.sellerId,
            planId: plan?.id ?? null,
            planName: plan?.name ?? null,
            items: built.items as unknown as Prisma.InputJsonValue,
            moduleCodes: built.moduleCodes,
            monthlyCents: built.monthlyCents,
            setupCents: built.setupCents,
            discountMonthlyCents: discount.monthlyCents,
            discountSetupCents: discount.setupCents,
            ...frozen,
            status: 'SENT',
            origin,
            visitId: visit?.id ?? null,
            requestKey: dto.requestKey ?? null,
            publicToken: randomBytes(18).toString('base64url'),
            validUntil,
            paymentProvider: dto.paymentProvider ?? null,
            responsibleName: target.contactName,
            responsibleEmail: target.email,
            responsiblePhone: target.phone,
          },
        });
        if (visit && !visit.leadId) await tx.salesVisit.update({ where: { id: visit.id }, data: { leadId: target.id } });
        if (['NEW', 'CONTACT', 'LOST'].includes(target.status)) await tx.lead.update({ where: { id: target.id }, data: { status: 'PROPOSAL', lostReason: null } });
        await this.audit.log({ userId: actor.id, action: 'sales.proposal_create', entity: 'proposal', entityId: p.id, after: { ...built, discount, ...frozen, origin, visitId: visit?.id ?? null } }, tx);
        return p;
      });
      return this.proposalView(proposal);
    } catch (e) {
      // Dois pedidos iguais ao mesmo tempo: o segundo bate na chave única e devolve o primeiro.
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const done = await repeated();
        if (done) return done;
      }
      throw e;
    }
  }

  /** Proposta para retomar no montador (seleção, cliente, contrato e cobrança). */
  async getProposal(actor: AuthUser, id: string) {
    const p = await this.prisma.proposal.findFirst({
      where: { id, ...this.proposalScope(actor) },
      include: {
        lead: { select: { id: true, restaurantName: true, contactName: true, phone: true, email: true, segment: true, city: true, status: true } },
        contract: { select: { status: true, signedAt: true, provider: true, emailSentAt: true } },
        charges: { orderBy: { createdAt: 'desc' } },
      },
    });
    if (!p) throw new NotFoundException('Proposta não encontrada.');
    return { ...this.proposalView(p), charges: p.charges.map((c) => this.chargeView(c)) };
  }

  private chargeView(c: { id: string; status: string; valueCents: number; invoiceUrl: string | null; paidAt: Date | null; asaasPaymentId: string | null; createdAt: Date }) {
    return { id: c.id, status: c.status, valueCents: c.valueCents, invoiceUrl: c.invoiceUrl, paidAt: c.paidAt, simulated: !c.asaasPaymentId, createdAt: c.createdAt };
  }

  /**
   * Vendedor gera (ou recupera) a cobrança da proposta assinada. Idempotente: a mesma proposta tem uma cobrança ativa só;
   * se a criação no Asaas ficou incerta, a referência `venda:<id>` é consultada antes de criar outra.
   */
  async sellerCharge(actor: AuthUser, id: string) {
    const p = await this.sellerProposal(actor, id);
    if (p.status === 'CANCELLED') throw new BadRequestException('Proposta cancelada.');
    if (!['SIGNED', 'PAID'].includes(p.status)) throw new BadRequestException('Assine o contrato com o cliente antes de gerar a cobrança.');
    const charge = await this.createCharge(p.id);
    // Confere no Asaas se já caiu (webhook atrasado).
    if (charge.asaasPaymentId && charge.status !== 'PAID') await this.onAsaasPayment(charge.asaasPaymentId).catch(() => undefined);
    return this.getProposal(actor, id);
  }

  sellers(actor: AuthUser) {
    return this.prisma.user.findMany({
      where: actor.staffRole === 'SUPER_ADMIN' ? { staffRole: { in: ['SELLER', 'SUPER_ADMIN'] }, active: true } : { id: actor.id },
      select: { id: true, name: true }, orderBy: { name: 'asc' },
    });
  }

  /** Clientes parecidos (mesmo WhatsApp ou nome) no escopo do vendedor, para não cadastrar duas vezes. */
  async matchLeads(actor: AuthUser, phone?: string, name?: string) {
    const digits = phoneKey(phone ?? '').slice(-8);
    const n = name?.trim() ?? '';
    const or: Prisma.LeadWhereInput[] = [];
    if (digits.length === 8) or.push({ phone: { endsWith: digits } });
    if (n.length >= 3) or.push({ restaurantName: { contains: n, mode: 'insensitive' } });
    if (!or.length) return [];
    return this.prisma.lead.findMany({
      where: { ...this.scope(actor), OR: or },
      select: { id: true, restaurantName: true, contactName: true, phone: true, email: true, segment: true, city: true, status: true, seller: { select: { name: true } } },
      orderBy: { updatedAt: 'desc' },
      take: 8,
    });
  }

  async cancelProposal(actor: AuthUser, id: string) {
    const p = await this.prisma.proposal.findFirst({ where: { id, ...this.proposalScope(actor) }, include: { contract: true, charges: true } });
    if (!p) throw new NotFoundException('Proposta não encontrada.');
    if (p.status === 'PAID') throw new BadRequestException('Proposta paga não pode ser cancelada aqui. Fale com o admin.');
    // Primeiro no Asaas: se a cobrança já foi paga ou não puder ser apagada, a proposta continua como está.
    for (const c of p.charges) {
      if (c.status !== 'PENDING' && c.status !== 'OVERDUE') continue;
      const result = await this.dropCharge(c);
      if (result === 'PAID') {
        await this.chargePaid(c.id);
        throw new ConflictException('O cliente já pagou esta proposta. Ela não foi cancelada: recarregue a página.');
      }
      if (result === 'FAILED') throw new BadRequestException('Não consegui apagar a cobrança no Asaas, então a proposta não foi cancelada. Tente de novo em alguns minutos.');
    }
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.proposal.updateMany({ where: { id, status: { not: 'PAID' } }, data: { status: 'CANCELLED' } });
      if (!count) throw new ConflictException('O cliente já pagou esta proposta. Ela não foi cancelada: recarregue a página.');
      await tx.salesContract.updateMany({ where: { proposalId: id, status: 'PENDING' }, data: { status: 'CANCELLED' } });
      await tx.salesCharge.updateMany({ where: { proposalId: id, status: { in: ['PENDING', 'OVERDUE'] } }, data: { status: 'CANCELLED', activeKey: null } });
      await this.audit.log({ userId: actor.id, action: 'sales.proposal_cancel', entity: 'proposal', entityId: id }, tx);
    });
    return { ok: true };
  }

  /** Apaga no Asaas a cobrança ainda não paga (vencida também: o Pix e o boleto dela continuam pagáveis). */
  private async dropCharge(c: { id: string; asaasPaymentId: string | null; lockUntil: Date | null }): Promise<'DROPPED' | 'PAID' | 'FAILED'> {
    // Cobrança sendo criada no Asaas agora: ainda não dá para saber qual é.
    if (!c.asaasPaymentId) return c.lockUntil && c.lockUntil > new Date() ? 'FAILED' : 'DROPPED';
    const client = this.asaas();
    if (!client) return 'FAILED';
    try {
      const pay = await client.getPayment(c.asaasPaymentId);
      if (pay.deleted) return 'DROPPED';
      if (PAID.includes(pay.status)) return 'PAID';
      await client.deletePayment(c.asaasPaymentId);
      return 'DROPPED';
    } catch (e) {
      if (e instanceof AsaasError && e.status === 404) return 'DROPPED';
      this.log.warn(`Cobrança ${c.id} não apagada no Asaas: ${(e as Error).message}`);
      return 'FAILED';
    }
  }

  /** O restaurante já nasceu por uma proposta: as cobranças das outras propostas do mesmo cliente não podem mais ser pagas. */
  private async closeOtherCharges(proposalId: string) {
    const { leadId } = await this.prisma.proposal.findUniqueOrThrow({ where: { id: proposalId }, select: { leadId: true } });
    const others = await this.prisma.salesCharge.findMany({ where: { status: { in: ['PENDING', 'OVERDUE'] }, proposalId: { not: proposalId }, proposal: { leadId } } });
    for (const c of others) {
      const result = await this.dropCharge(c);
      if (result === 'PAID') await this.chargePaid(c.id);
      if (result === 'DROPPED') await this.prisma.salesCharge.updateMany({ where: { id: c.id, status: { in: ['PENDING', 'OVERDUE'] } }, data: { status: 'CANCELLED', activeKey: null } });
    }
  }

  /**
   * Pagamento que a equipe precisa resolver (aparece em Vendas e na página inicial do admin):
   * CNPJ_EXISTS = já há restaurante com o CNPJ; UNMATCHED = pagou uma cobrança cancelada ou a segunda; REVERSED = devolvido ou contestado.
   */
  private async raiseIssue(charge: { id: string; proposalId: string; valueCents: number }, issue: PaymentIssue, note: string, db: Prisma.TransactionClient | PrismaService = this.prisma) {
    // O aviso do Asaas se repete: o mesmo problema entra uma vez só.
    const { count } = await db.salesCharge.updateMany({
      where: { id: charge.id, OR: [{ issue: null }, { issue: { not: issue } }] },
      data: { issue, issueNote: note, issueAt: new Date(), issueResolvedAt: null },
    });
    if (!count) return;
    this.log.error(`Pagamento de venda para resolver (cobrança ${charge.id}): ${note}`);
    await this.audit.log({
      action: issue === 'REVERSED' ? 'sales.payment_reversed' : 'sales.payment_unmatched', entity: 'sales_charge', entityId: charge.id,
      after: { proposalId: charge.proposalId, valueCents: charge.valueCents, reason: note },
    }, db as Prisma.TransactionClient);
  }

  private proposalView<T extends ProposalMoney & { publicToken: string; items: Prisma.JsonValue; ownerPasswordHash?: string | null }>(p: T) {
    const { publicToken, ownerPasswordHash: _passwordHash, ...rest } = p;
    return {
      ...rest,
      ...this.annualView(p),
      items: p.items as unknown as ProposalItem[],
      closingCents: closingFor(p),
      monthlyNetCents: Math.max(0, p.monthlyCents - p.discountMonthlyCents),
      link: `${webUrl()}/proposta/${publicToken}`,
    };
  }

  /** Números do anual congelados na proposta (economia e equivalente mensal só para mostrar). */
  private annualView(p: ProposalMoney) {
    if (p.billingMode !== 'ANNUAL') return { annual: null };
    return {
      annual: {
        discountBps: p.annualDiscountBps,
        listCents: p.annualListCents,
        totalCents: p.annualTotalCents,
        savingsCents: p.annualListCents - p.annualTotalCents,
        perMonthCents: Math.round(p.annualTotalCents / 12),
        months: 12,
      },
    };
  }

  private async sellerProposal(actor: AuthUser, id: string) {
    const proposal = await this.prisma.proposal.findFirst({
      where: { id, ...this.proposalScope(actor) },
      include: { seller: { select: { name: true } }, contract: true },
    });
    if (!proposal) throw new NotFoundException('Proposta não encontrada.');
    return proposal;
  }

  async reviewInPerson(actor: AuthUser, id: string, dto: CustomerDataDto) {
    const p = await this.sellerProposal(actor, id);
    if (!['SENT', 'SIGNING'].includes(p.status) || p.contract?.status === 'SIGNED' ||
        (p.validUntil && brazilDay() > p.validUntil.toISOString().slice(0, 10))) {
      throw new BadRequestException('Esta proposta não aceita uma nova assinatura.');
    }
    const data = {
      legalName: dto.legalName.trim(), cnpj: dto.cnpj, responsibleName: dto.responsibleName.trim(),
      responsibleCpf: dto.responsibleCpf, responsibleEmail: dto.responsibleEmail.trim().toLowerCase(),
      responsiblePhone: dto.responsiblePhone, address: dto.address.trim(),
    };
    const [owner, existingTenant, settings] = await Promise.all([
      this.prisma.user.findUnique({ where: { email: data.responsibleEmail }, select: { staffRole: true } }),
      this.prisma.tenant.findUnique({ where: { cnpj: data.cnpj }, select: { id: true } }),
      this.settings(),
    ]);
    if (owner?.staffRole) throw new ConflictException('Este e-mail pertence à nossa equipe.');
    if (existingTenant) throw new ConflictException('Já existe um restaurante com este CNPJ.');
    const ownerCheck = await this.companies.checkOwner(data.cnpj, data.responsibleCpf, data.responsibleName);
    if (ownerCheck.status === 'MISMATCH') throw new BadRequestException(ownerCheck.message);
    const body = fillContract(settings.contractTemplate, {
      ...data, items: p.items as unknown as ProposalItem[], monthlyCents: p.monthlyCents, setupCents: p.setupCents,
      discountMonthlyCents: p.discountMonthlyCents, discountSetupCents: p.discountSetupCents,
      seller: p.seller.name, date: brazilDay().split('-').reverse().join('/'),
      billingMode: p.billingMode, annualDiscountBps: p.annualDiscountBps, annualListCents: p.annualListCents, annualTotalCents: p.annualTotalCents,
    });
    const reviewHash = createHash('sha256').update(JSON.stringify({ id, data, body })).digest('hex');
    return { body, reviewHash, data, lastUpdatedAt: p.updatedAt, ownerCheck: ownerCheck.status };
  }

  async signInPerson(actor: AuthUser, id: string, dto: InPersonSignatureDto) {
    const existing = await this.sellerProposal(actor, id);
    if (existing.contract?.provider === 'in_person' && existing.contract.status === 'SIGNED') {
      return { emailSent: !!existing.contract.emailSentAt };
    }
    const { body, reviewHash, data, lastUpdatedAt, ownerCheck } = await this.reviewInPerson(actor, id, dto);
    if (reviewHash !== dto.reviewHash) throw new ConflictException('O contrato mudou. Revise o documento novamente.');
    if (Buffer.byteLength(dto.password, 'utf8') > 72) throw new BadRequestException('A senha deve ter no máximo 72 bytes.');
    const strokes: SignatureStroke[] = [];
    let totalPoints = 0;
    for (const stroke of dto.signature) {
      if (!Array.isArray(stroke) || stroke.length < 2) throw new BadRequestException('Assinatura inválida.');
      for (const point of stroke) {
        if (!Array.isArray(point) || point.length !== 2 || point.some((n: unknown) =>
          typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1)) {
          throw new BadRequestException('Assinatura inválida.');
        }
      }
      totalPoints += stroke.length;
      strokes.push(stroke as SignatureStroke);
    }
    if (totalPoints < 3 || totalPoints > 6000 || !strokes.some(([first, ...points]) =>
      points.some(([x, y]) => Math.hypot(x - first[0], y - first[1]) > 0.015))) {
      throw new BadRequestException('Desenhe a assinatura do responsável no campo indicado.');
    }
    const signedAt = new Date();
    const [signedPdf, passwordHash] = await Promise.all([
      contractPdf(body, `${BRAND_NAME} · proposta ${id}`, {
        strokes, signer: data.responsibleName,
        date: signedAt.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }),
      }),
      bcrypt.hash(dto.password, 10),
    ]);
    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.proposal.updateMany({
        where: { id, status: { in: ['SENT', 'SIGNING'] }, updatedAt: lastUpdatedAt },
        data: { ...data, ownerPasswordHash: passwordHash, status: 'SIGNED' },
      });
      if (!claimed.count) throw new ConflictException('A proposta foi atualizada. Recarregue a página.');
      const contract = { provider: 'in_person', body, status: 'SIGNED' as const, signedAt, signedPdf: new Uint8Array(signedPdf), signedByStaffId: actor.id };
      await tx.salesContract.upsert({
        where: { proposalId: id },
        create: { ...contract, proposalId: id },
        update: { ...contract, externalId: null, signerRef: null, signUrl: null },
      });
      await this.audit.log({ userId: actor.id, action: 'sales.contract_signed_in_person', entity: 'proposal', entityId: id, after: { ownerCheck } }, tx);
      // Fechamento: congela vendedor, plano, taxa e base da comissão comercial (previsão).
      await this.commissions.onContractSigned(tx, id, signedAt);
      // Plano grátis: sem cobrança no fechamento, o restaurante nasce na assinatura.
      const signed = await tx.proposal.findUniqueOrThrow({ where: { id }, include: { lead: true } });
      if (closingFor(signed) === 0 && !signed.lead.tenantId) await this.openRestaurant(tx, signed, signedAt, 0);
    });
    return this.emailContract(actor, id);
  }

  async emailContract(actor: AuthUser, id: string) {
    const p = await this.sellerProposal(actor, id);
    const c = p.contract;
    if (!c?.signedPdf || !p.responsibleEmail) throw new NotFoundException('PDF assinado não encontrado.');
    if (c.emailSentAt) return { emailSent: true };
    try {
      const result = await sendContractEmail(p.responsibleEmail, c.signedPdf, c.id);
      if (!result.ok) {
        if (result.reason === 'not_configured') {
          this.log.warn('Envio de contrato indisponível: RESEND_API_KEY não configurada.');
          return { emailSent: false, emailError: 'Envio pendente. Configure RESEND_API_KEY no serviço delivery360 no Render.' };
        }
        this.log.warn(`Resend recusou o envio do contrato ${c.id}: HTTP ${result.status}.`);
        return {
          emailSent: false,
          emailError: result.status === 401 || result.status === 403
            ? `Resend recusou a autorização (HTTP ${result.status}). Confira a chave de envio e a permissão do domínio restora360.com.br.`
            : `Resend não aceitou o envio (HTTP ${result.status}). Confira os logs do Resend antes de tentar novamente.`,
        };
      }
      await this.prisma.salesContract.update({ where: { id: c.id }, data: { emailSentAt: new Date() } });
      return { emailSent: true };
    } catch {
      this.log.warn(`Não foi possível concluir o envio ou registrar o resultado do contrato ${c.id}.`);
      return { emailSent: false, emailError: 'Não foi possível confirmar o envio. Confira o histórico do Resend e tente novamente.' };
    }
  }

  async signedPdf(actor: AuthUser, id: string) {
    const p = await this.sellerProposal(actor, id);
    if (!p.contract?.signedPdf) throw new NotFoundException('PDF assinado não encontrado.');
    return Buffer.from(p.contract.signedPdf);
  }

  // ---------- Página pública da proposta (cliente) ----------

  private async byToken(token: string) {
    const p = await this.prisma.proposal.findUnique({
      where: { publicToken: token },
      include: { lead: { select: { restaurantName: true } }, seller: { select: { name: true } }, contract: true, charges: { orderBy: { createdAt: 'desc' }, take: 1 } },
    });
    if (!p || p.status === 'CANCELLED') throw new NotFoundException('Proposta não encontrada ou cancelada. Peça um link novo ao vendedor.');
    return p;
  }

  private expired(p: { validUntil: Date | null; status: string }) {
    return ['DRAFT', 'SENT'].includes(p.status) && !!p.validUntil && brazilDay() > p.validUntil.toISOString().slice(0, 10);
  }

  async publicView(token: string) {
    const p = await this.byToken(token);
    const charge = p.charges[0] ?? null;
    const [plan, defaultCommission] = await Promise.all([
      p.planId ? this.prisma.plan.findUnique({ where: { id: p.planId }, select: { commissionBps: true, commissionFixedCents: true } }) : null,
      this.defaultCommission(),
    ]);
    return {
      commission: planCommissionRate(plan, defaultCommission),
      brand: BRAND_NAME,
      restaurantName: p.lead.restaurantName,
      seller: p.seller.name,
      status: p.status,
      expired: this.expired(p),
      validUntil: p.validUntil,
      items: p.items as unknown as ProposalItem[],
      monthlyCents: p.monthlyCents,
      setupCents: p.setupCents,
      discountMonthlyCents: p.discountMonthlyCents,
      discountSetupCents: p.discountSetupCents,
      billingMode: p.billingMode,
      ...this.annualView(p),
      closingCents: closingFor(p),
      charge: charge ? { status: charge.status, valueCents: charge.valueCents, simulated: !charge.asaasPaymentId } : null,
    };
  }

  // ---------- Cobrança do fechamento ----------

  /**
   * Cobrança do fechamento no Asaas da GestorPec, com os valores congelados na proposta:
   * mensal = implantação + 1ª mensalidade; anual = 12 meses à vista + implantação, numa cobrança só.
   * A linha é gravada antes de falar com o Asaas e `activeKey` (único) impede duas cobranças para a mesma proposta,
   * mesmo com cliques repetidos ou pedidos ao mesmo tempo.
   */
  async createCharge(proposalId: string) {
    const p = await this.prisma.proposal.findUniqueOrThrow({ where: { id: proposalId }, include: { lead: { select: { tenantId: true } } } });
    if (!['SIGNED', 'PAID'].includes(p.status)) throw new BadRequestException('Assine o contrato antes de pagar.');
    if (p.status !== 'PAID' && p.lead.tenantId) throw new ConflictException('Este restaurante já foi contratado por outra proposta. Não pague esta: fale com o vendedor.');
    if (closingFor(p) === 0) throw new BadRequestException('Plano grátis: não há nada a pagar no fechamento.');
    let charge = await this.prisma.salesCharge.findUnique({ where: { activeKey: proposalId } });
    if (!charge) {
      const client = this.asaas();
      if (!client && !fakeAllowed()) throw new BadRequestException('Asaas da GestorPec não configurado (ASAAS_PLATFORM_API_KEY).');
      try {
        charge = await this.prisma.salesCharge.create({ data: { proposalId, valueCents: closingFor(p), activeKey: proposalId } });
      } catch (e) {
        if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
        charge = await this.prisma.salesCharge.findUniqueOrThrow({ where: { activeKey: proposalId } });
      }
    }
    return this.ensureAsaasPayment(charge.id);
  }

  /** Liga a cobrança ao pagamento no Asaas (cria uma vez só; se a resposta se perdeu, reaproveita pela referência). */
  private async ensureAsaasPayment(chargeId: string) {
    const charge = await this.prisma.salesCharge.findUniqueOrThrow({ where: { id: chargeId }, include: { proposal: true } });
    const client = this.asaas();
    if (charge.asaasPaymentId || charge.status !== 'PENDING' || !client) return charge;
    const now = new Date();
    const { count } = await this.prisma.salesCharge.updateMany({
      where: { id: chargeId, asaasPaymentId: null, OR: [{ lockUntil: null }, { lockUntil: { lt: now } }] },
      data: { lockUntil: new Date(now.getTime() + LOCK_MS) },
    });
    if (!count) throw new ConflictException('Estamos gerando a cobrança. Tente de novo em alguns segundos.');
    const p = charge.proposal;
    const reference = `venda:${p.id}`;
    try {
      let customer = charge.asaasCustomerId ?? (await client.findCustomerByDocument(p.cnpj!));
      customer ??= await client.createCustomer({
        name: p.legalName!, cpfCnpj: p.cnpj!, email: p.responsibleEmail ?? undefined, mobilePhone: p.responsiblePhone ?? undefined, externalReference: reference,
      });
      const reused = (await client.findPaymentsByReference(reference)).find((x) => !x.deleted && Math.round(x.value * 100) === charge.valueCents && !['REFUNDED', 'CHARGEBACK_REQUESTED'].includes(x.status));
      const payment = reused ?? (await client.createPayment({
        customer,
        billingType: 'UNDEFINED',
        value: charge.valueCents / 100,
        dueDate: dueDay(3),
        description: p.billingMode === 'ANNUAL'
          ? `${BRAND_NAME}: plano anual à vista (12 meses)${p.planName ? ` ${p.planName}` : ''}${p.setupCents - p.discountSetupCents > 0 ? ' + implantação' : ''}`
          : `${BRAND_NAME}: implantação e 1ª mensalidade${p.planName ? ` (${p.planName})` : ''}`,
        externalReference: reference,
      }));
      return await this.prisma.salesCharge.update({
        where: { id: chargeId },
        data: { asaasCustomerId: customer, asaasPaymentId: payment.id, invoiceUrl: payment.invoiceUrl ?? null, lockUntil: null },
        include: { proposal: true },
      });
    } catch (e) {
      await this.prisma.salesCharge.update({ where: { id: chargeId }, data: { lockUntil: null } });
      if (e instanceof AsaasError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  private async openCharge(token: string) {
    const p = await this.byToken(token);
    if (!['SIGNED', 'PAID'].includes(p.status)) throw new BadRequestException('Assine o contrato antes de pagar.');
    const charge = await this.createCharge(p.id);
    return { p, charge };
  }

  async pix(token: string) {
    const { charge } = await this.openCharge(token);
    if (charge.status === 'PAID') return { paid: true };
    const client = this.asaas();
    if (!client || !charge.asaasPaymentId) return { paid: false, simulated: true };
    try {
      const qr = await client.pixQrCode(charge.asaasPaymentId);
      return { paid: false, qrCode: qr.encodedImage, copyPaste: qr.payload, valueCents: charge.valueCents };
    } catch (e) {
      if (e instanceof AsaasError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  /** Cartão em uma vez (sem parcelas), no valor congelado. A trava evita duas tentativas ao mesmo tempo. */
  async payCard(token: string, dto: PayCardDto, remoteIp: string) {
    const { p, charge } = await this.openCharge(token);
    if (charge.status === 'PAID') return this.publicView(token);
    const client = this.asaas();
    if (!client || !charge.asaasPaymentId) throw new BadRequestException('Pagamento simulado: use o botão "Pagar (simulado)".');
    const now = new Date();
    const { count } = await this.prisma.salesCharge.updateMany({
      where: { id: charge.id, status: 'PENDING', OR: [{ lockUntil: null }, { lockUntil: { lt: now } }] },
      data: { lockUntil: new Date(now.getTime() + LOCK_MS) },
    });
    if (!count) throw new ConflictException('Já tem um pagamento em andamento. Aguarde a confirmação.');
    try {
      // Antes de cobrar, confere se já não caiu (ex.: clique repetido depois de um timeout).
      const current = await client.getPayment(charge.asaasPaymentId);
      if (PAID.includes(current.status)) {
        await this.chargePaid(charge.id);
        return this.publicView(token);
      }
      const r = await client.payWithCreditCard(charge.asaasPaymentId, {
        creditCard: dto.card,
        creditCardHolderInfo: {
          name: p.legalName!, email: p.responsibleEmail!, cpfCnpj: p.cnpj!, postalCode: dto.postalCode, addressNumber: dto.addressNumber, mobilePhone: p.responsiblePhone!,
        },
        remoteIp,
      });
      if (PAID.includes(r.status)) await this.chargePaid(charge.id);
    } catch (e) {
      if (e instanceof AsaasError) throw new BadRequestException(e.message);
      throw e;
    } finally {
      await this.prisma.salesCharge.updateMany({ where: { id: charge.id }, data: { lockUntil: null } });
    }
    return this.publicView(token);
  }

  /** A página do cliente confere sozinha: o pagamento foi confirmado no Asaas? */
  async checkPayment(token: string) {
    const p = await this.byToken(token);
    const charge = p.charges[0];
    if (charge?.status === 'PENDING' && charge.asaasPaymentId) await this.onAsaasPayment(charge.asaasPaymentId);
    return this.publicView(token);
  }

  async fakePay(token: string) {
    const { charge } = await this.openCharge(token);
    if (charge.asaasPaymentId || !fakeAllowed()) throw new ForbiddenException('Pagamento simulado desligado.');
    await this.chargePaid(charge.id);
    return this.publicView(token);
  }

  /** Chamado pelo webhook do Asaas da GestorPec e pelas conferências. Sempre consulta o Asaas. */
  async onAsaasPayment(paymentId: string) {
    const charge = await this.prisma.salesCharge.findUnique({ where: { asaasPaymentId: paymentId } });
    if (!charge) return;
    const client = this.asaas();
    if (!client) return;
    const pay = await client.getPayment(paymentId);
    if (charge.status === 'CANCELLED') {
      if (PAID.includes(pay.status)) await this.raiseIssue(charge, 'UNMATCHED', 'O cliente pagou uma cobrança já cancelada. Devolva o valor.');
      return;
    }
    if (charge.status === 'PAID') {
      // Estorno ou chargeback do fechamento: tira a comissão do vendedor e avisa a equipe (uma vez por cobrança).
      if (REVERSED.includes(pay.status)) {
        const refunded = pay.status === 'REFUNDED';
        await this.prisma.$transaction(async (tx) => {
          const p = await tx.proposal.findUniqueOrThrow({ where: { id: charge.proposalId }, select: { status: true } });
          if (p.status === 'PAID') {
            await this.raiseIssue(charge, 'REVERSED', refunded ? 'O pagamento do fechamento foi estornado.' : 'O cliente contestou o pagamento no cartão (chargeback).', tx);
          } else {
            // Pagamento que não abriu restaurante (repetido ou CNPJ já cadastrado) e foi devolvido: nada mais a resolver.
            await tx.salesCharge.updateMany({ where: { id: charge.id, issue: { not: null }, issueResolvedAt: null }, data: { issueResolvedAt: new Date() } });
          }
          await this.commissions.onChargeReversed(tx, charge.proposalId, charge.valueCents, `charge:${charge.id}:refund`, new Date(), refunded ? 'Estorno do pagamento' : 'Chargeback');
        });
      }
      return;
    }
    if (PAID.includes(pay.status)) await this.chargePaid(charge.id);
    else if (pay.status === 'OVERDUE') await this.prisma.salesCharge.updateMany({ where: { id: charge.id, status: 'PENDING' }, data: { status: 'OVERDUE' } });
  }

  /**
   * Pagou: cria o restaurante "aguardando implantação" com os módulos contratados e o acesso do dono.
   * Idempotente (webhook repetido, conferência e clique podem chegar juntos): só quem vira a cobrança para PAID cria o restaurante.
   * Anual: registra os 12 meses pagos (prepaidUntil) e a próxima mensalidade só depois deles (billingStartsAt).
   */
  async chargePaid(chargeId: string) {
    const paidAt = new Date();
    let opened: string | null = null;
    const tenantId = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.salesCharge.updateMany({ where: { id: chargeId, status: { in: ['PENDING', 'OVERDUE'] } }, data: { status: 'PAID', paidAt, lockUntil: null } });
      if (!count) return null;
      // Trava o cliente: duas propostas dele pagas juntas não abrem dois restaurantes.
      await tx.$queryRaw`SELECT l.id FROM leads l JOIN proposals p ON p.lead_id = l.id JOIN sales_charges c ON c.proposal_id = p.id WHERE c.id = ${chargeId}::uuid FOR UPDATE OF l`;
      const charge = await tx.salesCharge.findUniqueOrThrow({ where: { id: chargeId }, include: { proposal: { include: { lead: true } } } });
      const p = charge.proposal;
      if (p.status === 'PAID' || p.lead.tenantId) {
        await this.raiseIssue(charge, 'UNMATCHED', 'O restaurante deste cliente já tinha sido aberto por outro pagamento. Devolva o valor.', tx);
        return null;
      }
      opened = p.id;
      // O CNPJ já é de um restaurante (cadastrado no admin depois da assinatura): o pagamento fica registrado e a equipe decide.
      const same = await tx.tenant.findUnique({ where: { cnpj: p.cnpj! }, select: { name: true } });
      if (same) {
        await this.raiseIssue(charge, 'CNPJ_EXISTS', `Pagou o contrato, mas já existe o restaurante "${same.name}" com o mesmo CNPJ.`, tx);
        await this.commissions.onChargeReceived(tx, p.id, charge.valueCents, `charge:${charge.id}:paid`, paidAt);
        return null;
      }
      const id = await this.openRestaurant(tx, p, paidAt, charge.valueCents);
      // Recebimento confirmado: comissão do vendedor vai para "a liberar" (só se o contrato tem previsão).
      await this.commissions.onChargeReceived(tx, p.id, charge.valueCents, `charge:${charge.id}:paid`, paidAt);
      return id;
    });
    if (tenantId) this.log.log(`Venda fechada: restaurante ${tenantId} criado aguardando implantação.`);
    if (opened) await this.closeOtherCharges(opened);
    return tenantId;
  }

  /** Cria o restaurante "aguardando implantação" com os módulos contratados e o acesso do dono, e marca a venda como ganha. */
  private async openRestaurant(tx: Prisma.TransactionClient, p: Prisma.ProposalGetPayload<{ include: { lead: true } }>, at: Date, valueCents: number) {
    // Plano grátis: nada foi pago, não há mês coberto (módulo ligado depois já entra na fatura mensal).
    const { nextFee, terms } = this.contractTerms(p, at, valueCents);
    const tenant = await tx.tenant.create({
      data: {
        name: p.lead.restaurantName,
        legalName: p.legalName,
        segment: p.lead.segment,
        cnpj: p.cnpj,
        phone: p.responsiblePhone,
        email: p.responsibleEmail,
        status: 'ONBOARDING',
        preferredPaymentProvider: p.paymentProvider,
        ...terms,
        modules: { create: p.moduleCodes.map((moduleCode) => ({ moduleCode, active: true, startsAt: at })) },
      },
    });
    await this.finishSale(tx, p, tenant.id, at, valueCents, nextFee);
    return tenant.id;
  }

  /** O que o contrato pago define na mensalidade do restaurante. */
  private contractTerms(p: Prisma.ProposalGetPayload<object>, at: Date, valueCents: number) {
    const nextFee = valueCents > 0 ? billingStartsAt(at, paidMonths(p.billingMode)) : at;
    const annual = p.billingMode === 'ANNUAL';
    return {
      nextFee,
      terms: {
        planId: p.planId,
        billingStartsAt: nextFee,
        prepaidUntil: annual ? nextFee : null,
        prepaidModuleCodes: annual ? p.moduleCodes : [],
        prepaidPlanId: annual ? p.planId : null,
        // Anual: o desconto já está no valor pago à vista. Mensal: vale em toda fatura, como está no contrato.
        monthlyDiscountCents: annual ? 0 : p.discountMonthlyCents,
      },
    };
  }

  /** Acesso do dono, proposta paga e venda ganha. */
  private async finishSale(tx: Prisma.TransactionClient, p: Prisma.ProposalGetPayload<object>, tenantId: string, at: Date, valueCents: number, nextFee: Date) {
    const email = p.responsibleEmail!;
    const existing = await tx.user.findUnique({ where: { email } });
    const user = existing ?? (await tx.user.create({ data: { name: p.responsibleName!, email, passwordHash: p.ownerPasswordHash ?? (await bcrypt.hash(randomBytes(16).toString('hex'), 10)) } }));
    if (!user.staffRole) {
      const key = { userId: user.id, tenantId };
      await tx.membership.upsert({ where: { userId_tenantId: key }, update: { role: 'OWNER' }, create: { ...key, role: 'OWNER' } });
    }
    await tx.proposal.update({ where: { id: p.id }, data: { status: 'PAID', ownerPasswordHash: null } });
    await tx.lead.update({ where: { id: p.leadId }, data: { status: 'WON', tenantId } });
    await this.audit.log({
      tenantId, action: 'sales.closed', entity: 'proposal', entityId: p.id,
      after: { tenantId, modules: p.moduleCodes, valueCents, billingMode: p.billingMode, paidMonths: valueCents > 0 ? paidMonths(p.billingMode) : 0, billingStartsAt: nextFee },
    }, tx);
  }

  // ---------- Painel do admin ----------

  /** Pagamentos do fechamento que esperam uma decisão da equipe. */
  async paymentIssues() {
    const rows = await this.prisma.salesCharge.findMany({
      where: { issue: { not: null }, issueResolvedAt: null },
      include: { proposal: { select: { status: true, cnpj: true, billingMode: true, planName: true, lead: { select: { restaurantName: true, tenantId: true } }, seller: { select: { name: true } } } } },
      orderBy: { issueAt: 'desc' }, take: 50,
    });
    const cnpjs = rows.filter((r) => r.issue === 'CNPJ_EXISTS').map((r) => r.proposal.cnpj!);
    const tenants = await this.prisma.tenant.findMany({ where: { cnpj: { in: cnpjs } }, select: { id: true, name: true, cnpj: true } });
    return rows.map((r) => {
      const same = tenants.find((t) => t.cnpj === r.proposal.cnpj);
      return {
        id: r.id, issue: r.issue as PaymentIssue, note: r.issueNote, at: r.issueAt, paidAt: r.paidAt, valueCents: r.valueCents, asaasPaymentId: r.asaasPaymentId,
        restaurantName: r.proposal.lead.restaurantName, seller: r.proposal.seller.name, planName: r.proposal.planName, billingMode: r.proposal.billingMode,
        tenant: r.issue === 'CNPJ_EXISTS' && same ? { id: same.id, name: same.name } : null,
        openedTenantId: r.proposal.lead.tenantId,
      };
    });
  }

  async resolvePaymentIssue(actor: AuthUser, chargeId: string, action: 'LINK' | 'END_COVERAGE' | 'DONE') {
    const found = await this.prisma.salesCharge.findUnique({ where: { id: chargeId }, include: { proposal: { include: { lead: true } } } });
    if (!found?.issue || found.issueResolvedAt) throw new NotFoundException('Este aviso já foi resolvido.');
    const p = found.proposal;
    const target = action === 'LINK'
      ? found.issue === 'CNPJ_EXISTS' ? await this.prisma.tenant.findUnique({ where: { cnpj: p.cnpj! }, select: { id: true } }) : null
      : action === 'END_COVERAGE' && found.issue === 'REVERSED' && p.lead.tenantId ? { id: p.lead.tenantId } : null;
    if (action !== 'DONE' && !target) throw new BadRequestException('Esta opção não vale para este aviso.');
    if (target) await this.billing.freezeClosedMonths({ id: target.id });
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.salesCharge.updateMany({ where: { id: chargeId, issue: found.issue, issueResolvedAt: null }, data: { issueResolvedAt: new Date() } });
      if (!count) throw new ConflictException('Este aviso acabou de ser resolvido. Atualize a página.');
      if (action === 'LINK') await this.applyContract(tx, p, target!.id, found.paidAt ?? new Date(), found.valueCents);
      // Devolveu o dinheiro: acaba o período pago e a mensalidade volta a contar de hoje.
      if (action === 'END_COVERAGE') await tx.tenant.update({ where: { id: target!.id }, data: { billingStartsAt: new Date(), prepaidUntil: null, prepaidModuleCodes: [], prepaidPlanId: null } });
      await this.audit.log({ tenantId: target?.id, userId: actor.id, action: 'sales.payment_issue_resolved', entity: 'sales_charge', entityId: chargeId, before: { issue: found.issue }, after: { action } }, tx);
    });
    return this.paymentIssues();
  }

  /** Aplica o contrato pago num restaurante que já existe: plano, módulos, mensalidade e acesso do dono. */
  private async applyContract(tx: Prisma.TransactionClient, p: Prisma.ProposalGetPayload<{ include: { lead: true } }>, tenantId: string, at: Date, valueCents: number) {
    if (p.status === 'PAID' || p.lead.tenantId) throw new ConflictException('Esta venda já está ligada a um restaurante.');
    if (await tx.lead.findFirst({ where: { tenantId }, select: { id: true } })) throw new ConflictException('Este restaurante já está ligado a outra venda. Resolva por fora e marque como resolvido.');
    const { nextFee, terms } = this.contractTerms(p, at, valueCents);
    const before = await tx.tenant.findUniqueOrThrow({ where: { id: tenantId }, include: { modules: true } });
    await tx.tenant.update({ where: { id: tenantId }, data: { ...terms, ...(before.planId !== p.planId ? { planChangedAt: new Date() } : {}) } });
    await tx.tenantModule.updateMany({ where: { tenantId, moduleCode: { notIn: p.moduleCodes } }, data: { active: false, endsAt: null } });
    for (const moduleCode of p.moduleCodes) {
      const wasActive = before.modules.some((m) => m.moduleCode === moduleCode && m.active);
      await tx.tenantModule.upsert({
        where: { tenantId_moduleCode: { tenantId, moduleCode } },
        update: { active: true, endsAt: null, ...(wasActive ? {} : { startsAt: at }) },
        create: { tenantId, moduleCode, active: true, startsAt: at },
      });
    }
    await this.finishSale(tx, p, tenantId, at, valueCents, nextFee);
  }

  /** Confere contratos e cobranças pendentes (se o webhook falhou). */
  async refreshAll() {
    const charges = await this.prisma.salesCharge.findMany({
      where: { status: { in: ['PENDING', 'OVERDUE'] }, asaasPaymentId: { not: null } },
      select: { asaasPaymentId: true }, take: 50,
    });
    let errors = 0;
    for (const c of charges) await this.onAsaasPayment(c.asaasPaymentId!).catch(() => errors++);
    return { charges: charges.length, errors };
  }

  /** Resumo para o admin: funil, vendas fechadas, comissão de cada vendedor e fila de implantação. */
  async overview(from: Date, to: Date) {
    const [settings, sellers, leads, paid, onboarding, proposals, ledger] = await Promise.all([
      this.settings(),
      this.prisma.user.findMany({ where: { staffRole: { in: ['SELLER', 'SUPER_ADMIN'] } }, select: { id: true, name: true, email: true, active: true, staffRole: true }, orderBy: { name: 'asc' } }),
      this.prisma.lead.groupBy({ by: ['sellerId', 'status'], _count: true }),
      this.prisma.salesCharge.findMany({
        where: { status: 'PAID', paidAt: { gte: from, lt: to } },
        include: { proposal: { select: { id: true, sellerId: true, origin: true, planName: true, monthlyCents: true, discountMonthlyCents: true, billingMode: true, annualTotalCents: true, lead: { select: { restaurantName: true, tenantId: true } } } } },
        orderBy: { paidAt: 'desc' },
      }),
      this.prisma.tenant.findMany({ where: { status: 'ONBOARDING' }, select: { id: true, name: true, createdAt: true, salesLead: { select: { seller: { select: { name: true } } } } }, orderBy: { createdAt: 'asc' } }),
      this.prisma.proposal.findMany({
        where: { status: { in: ['SENT', 'SIGNING', 'SIGNED'] } },
        include: { lead: { select: { restaurantName: true } }, seller: { select: { name: true } }, contract: { select: { status: true } }, charges: { orderBy: { createdAt: 'desc' }, take: 1, select: { status: true } } },
        orderBy: { updatedAt: 'desc' },
        take: 100,
      }),
      // Comissão comercial lançada no período (recebimentos menos estornos).
      this.prisma.sellerCommissionEntry.groupBy({ by: ['sellerId'], where: { occurredAt: { gte: from, lt: to } }, _sum: { amountCents: true } }),
    ]);
    const bySeller = sellers
      .map((s) => {
        const mine = paid.filter((c) => c.proposal.sellerId === s.id);
        const salesCents = mine.reduce((sum, c) => sum + c.valueCents, 0);
        const funnel = Object.fromEntries(leads.filter((l) => l.sellerId === s.id).map((l) => [l.status, l._count]));
        return { ...s, funnel, closed: mine.length, salesCents, commissionCents: ledger.find((l) => l.sellerId === s.id)?._sum.amountCents ?? 0 };
      })
      .filter((s) => s.staffRole === 'SELLER' || s.closed > 0 || Object.keys(s.funnel).length > 0);
    return {
      settings: { maxDiscountBps: settings.maxDiscountBps, annualDefaultBps: settings.annualDefaultBps, sellerCommissionBps: settings.sellerCommissionBps, signature: settings.signature, asaasConfigured: settings.asaasConfigured },
      sellers: bySeller,
      closed: paid.map((c) => ({
        id: c.id, paidAt: c.paidAt, valueCents: c.valueCents, restaurantName: c.proposal.lead.restaurantName, tenantId: c.proposal.lead.tenantId,
        planName: c.proposal.planName, billingMode: c.proposal.billingMode, origin: c.proposal.origin,
        // Anual: equivalente mensal do que foi pago (total ÷ 12), para o MRR não inflar.
        monthlyNetCents: c.proposal.billingMode === 'ANNUAL' ? Math.round(c.proposal.annualTotalCents / 12) : c.proposal.monthlyCents - c.proposal.discountMonthlyCents,
        seller: sellers.find((s) => s.id === c.proposal.sellerId)?.name ?? '',
      })),
      open: proposals.map((p) => ({
        id: p.id, leadId: p.leadId, restaurantName: p.lead.restaurantName, seller: p.seller.name, status: p.status,
        contract: p.contract?.status ?? null, charge: p.charges[0]?.status ?? null, closingCents: closingFor(p), billingMode: p.billingMode, updatedAt: p.updatedAt,
      })),
      onboarding: onboarding.map((t) => ({ id: t.id, name: t.name, since: t.createdAt, seller: t.salesLead?.seller.name ?? null })),
    };
  }
}
