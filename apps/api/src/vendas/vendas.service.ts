import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleInit, UnauthorizedException } from '@nestjs/common';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import type { Prisma } from '@prisma/client';
import { BRAND_NAME } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import type { AuthUser } from '../access/access.types';
import { AsaasClient, AsaasError, type FetchLike } from '../payments/asaas.client';
import { CommissionBillingService, platformAsaas } from '../comissao/commission-billing.service';
import { brazilDay, dueDay } from '../comissao/billing-rules';
import {
  billingStartsAt, buildProposal, checkDiscount, closingChargeCents, DEFAULT_CONTRACT_TEMPLATE, fillContract, SalesRuleError, type ProposalItem,
} from './sales-rules';
import { AutentiqueSigner, FakeSigner, SignatureError, signatureConfig, type SignatureProvider } from './signature';
import { contractPdf } from './contract-pdf';
import type { CustomerDataDto, LeadDto, PayCardDto, ProposalDto, SalesSettingsDto, UpdateLeadDto } from './vendas.dto';

const PAID = ['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH'];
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
 * Portal de vendas da GestorPec: lead → proposta → contrato (Autentique) → pagamento (Asaas da GestorPec)
 * → restaurante criado "aguardando implantação" com os módulos contratados.
 */
@Injectable()
export class VendasService implements OnModuleInit {
  private readonly log = new Logger(VendasService.name);
  /** Troca nos testes. */
  fetchImpl: FetchLike | undefined;
  signerOverride: SignatureProvider | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly billing: CommissionBillingService,
  ) {}

  /** O Asaas da GestorPec manda um webhook só: o que não for fatura mensal pode ser cobrança de venda. */
  onModuleInit() {
    this.billing.onOtherPayment = (paymentId) => this.onAsaasPayment(paymentId);
  }

  private signer(): SignatureProvider {
    if (this.signerOverride) return this.signerOverride;
    const cfg = signatureConfig();
    if (!cfg) throw new BadRequestException('Assinatura digital não configurada (AUTENTIQUE_API_TOKEN).');
    return cfg.provider === 'autentique' ? new AutentiqueSigner(cfg.token, cfg.sandbox) : new FakeSigner();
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
      signature: signatureConfig()?.provider ?? null,
      asaasConfigured: !!platformAsaas(),
    };
  }

  async setSettings(actor: AuthUser, dto: SalesSettingsDto) {
    const before = await this.settings();
    const template = dto.contractTemplate?.trim();
    const data = {
      maxDiscountBps: dto.maxDiscountBps,
      sellerCommissionBps: dto.sellerCommissionBps,
      proposalValidDays: dto.proposalValidDays,
      contractTemplate: template && template !== DEFAULT_CONTRACT_TEMPLATE ? template : null,
    };
    await this.prisma.salesSettings.upsert({ where: { id: 'default' }, update: data, create: { id: 'default', ...data } });
    await this.audit.log({ userId: actor.id, action: 'sales.settings', entity: 'sales_settings', entityId: 'default', before, after: data });
    return this.settings();
  }

  /** Planos e módulos à venda, com preço (do cadastro de planos). */
  async catalog() {
    const [plans, modules] = await Promise.all([
      this.prisma.plan.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], include: { modules: { select: { moduleCode: true } } } }),
      this.prisma.module.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
    ]);
    return {
      plans: plans.map((p) => ({
        id: p.id, name: p.name, description: p.description, monthlyCents: p.monthlyCents, setupCents: p.setupCents,
        highlight: p.highlight, active: p.active, modules: p.modules.map((m) => m.moduleCode),
      })),
      modules: modules.map((m) => ({
        code: m.code, name: m.name, description: m.description, monthlyCents: m.monthlyCents, setupCents: m.setupCents, service: m.service, active: m.active,
      })),
    };
  }

  // ---------- Leads ----------

  /** Vendedor só vê os próprios; super admin vê todos. */
  private scope(actor: AuthUser): Prisma.LeadWhereInput {
    return actor.staffRole === 'SUPER_ADMIN' ? {} : { sellerId: actor.id };
  }

  private async lead(actor: AuthUser, id: string) {
    const lead = await this.prisma.lead.findFirst({ where: { id, ...this.scope(actor) } });
    if (!lead) throw new NotFoundException('Lead não encontrado.');
    return lead;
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
        seller: { select: { id: true, name: true } },
        proposals: { orderBy: { createdAt: 'desc' }, take: 1, select: { id: true, status: true, monthlyCents: true, setupCents: true, discountMonthlyCents: true, discountSetupCents: true } },
      },
    });
    return leads.map(({ proposals, ...l }) => ({ ...l, lastProposal: proposals[0] ?? null }));
  }

  async getLead(actor: AuthUser, id: string) {
    await this.lead(actor, id);
    const lead = await this.prisma.lead.findUniqueOrThrow({
      where: { id },
      include: {
        seller: { select: { id: true, name: true } },
        tenant: { select: { id: true, name: true, status: true } },
        proposals: { orderBy: { createdAt: 'desc' }, include: { contract: { select: { status: true, signUrl: true, signedAt: true } }, charges: { orderBy: { createdAt: 'desc' } } } },
      },
    });
    return { ...lead, proposals: lead.proposals.map((p) => this.proposalView(p)) };
  }

  async createLead(actor: AuthUser, dto: LeadDto) {
    const lead = await this.prisma.lead.create({ data: { ...this.leadData(dto), sellerId: actor.id } });
    await this.audit.log({ userId: actor.id, action: 'sales.lead_create', entity: 'lead', entityId: lead.id, after: lead });
    return lead;
  }

  async updateLead(actor: AuthUser, id: string, dto: UpdateLeadDto) {
    const before = await this.lead(actor, id);
    if (dto.status === 'WON' && before.status !== 'WON') throw new BadRequestException('O lead vira "Ganho" sozinho quando o pagamento entra.');
    if (before.status === 'WON' && dto.status !== 'WON') throw new BadRequestException('Venda fechada não volta para o funil.');
    const after = await this.prisma.lead.update({
      where: { id },
      data: { ...this.leadData(dto), status: dto.status, lostReason: dto.status === 'LOST' ? dto.lostReason?.trim() || null : null },
    });
    await this.audit.log({ userId: actor.id, action: 'sales.lead_update', entity: 'lead', entityId: id, before, after });
    return after;
  }

  private leadData(dto: LeadDto) {
    return {
      restaurantName: dto.restaurantName.trim(),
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
    const lead = await this.lead(actor, leadId);
    if (lead.status === 'WON') throw new BadRequestException('Este lead já fechou.');
    const [catalog, settings] = await Promise.all([this.catalog(), this.settings()]);
    const built = rule(() => buildProposal(catalog, { planId: dto.planId, moduleCodes: dto.moduleCodes }));
    const discount = { monthlyCents: dto.discountMonthlyCents, setupCents: dto.discountSetupCents };
    rule(() => checkDiscount(built, discount, settings.maxDiscountBps, actor.staffRole === 'SUPER_ADMIN'));
    if (closingChargeCents({ ...built, discountMonthlyCents: discount.monthlyCents, discountSetupCents: discount.setupCents }) < 500) {
      throw new BadRequestException('O fechamento precisa ser de pelo menos R$ 5,00 (mínimo do Asaas).');
    }
    const plan = catalog.plans.find((p) => p.id === dto.planId);
    const validUntil = new Date(`${dueDay(settings.proposalValidDays)}T00:00:00Z`);

    const proposal = await this.prisma.$transaction(async (tx) => {
      // Proposta nova substitui as abertas do mesmo lead (só vale a última).
      await tx.proposal.updateMany({ where: { leadId, status: { in: ['DRAFT', 'SENT'] } }, data: { status: 'CANCELLED' } });
      const p = await tx.proposal.create({
        data: {
          leadId,
          sellerId: lead.sellerId,
          planId: plan?.id ?? null,
          planName: plan?.name ?? null,
          items: built.items as unknown as Prisma.InputJsonValue,
          moduleCodes: built.moduleCodes,
          monthlyCents: built.monthlyCents,
          setupCents: built.setupCents,
          discountMonthlyCents: discount.monthlyCents,
          discountSetupCents: discount.setupCents,
          status: 'SENT',
          publicToken: randomBytes(18).toString('base64url'),
          validUntil,
          responsibleName: lead.contactName,
          responsibleEmail: lead.email,
          responsiblePhone: lead.phone,
        },
      });
      if (['NEW', 'CONTACT', 'LOST'].includes(lead.status)) await tx.lead.update({ where: { id: leadId }, data: { status: 'PROPOSAL', lostReason: null } });
      await this.audit.log({ userId: actor.id, action: 'sales.proposal_create', entity: 'proposal', entityId: p.id, after: { ...built, discount } }, tx);
      return p;
    });
    return this.proposalView(proposal);
  }

  async cancelProposal(actor: AuthUser, id: string) {
    const p = await this.prisma.proposal.findFirst({ where: { id, ...(actor.staffRole === 'SUPER_ADMIN' ? {} : { sellerId: actor.id }) }, include: { contract: true, charges: true } });
    if (!p) throw new NotFoundException('Proposta não encontrada.');
    if (p.status === 'PAID') throw new BadRequestException('Proposta paga não pode ser cancelada aqui. Fale com o admin.');
    await this.prisma.$transaction(async (tx) => {
      await tx.proposal.update({ where: { id }, data: { status: 'CANCELLED' } });
      await tx.salesContract.updateMany({ where: { proposalId: id, status: 'PENDING' }, data: { status: 'CANCELLED' } });
      await tx.salesCharge.updateMany({ where: { proposalId: id, status: { in: ['PENDING', 'OVERDUE'] } }, data: { status: 'CANCELLED' } });
      await this.audit.log({ userId: actor.id, action: 'sales.proposal_cancel', entity: 'proposal', entityId: id }, tx);
    });
    const client = this.asaas();
    for (const c of p.charges) {
      if (client && c.asaasPaymentId && c.status === 'PENDING') await client.deletePayment(c.asaasPaymentId).catch(() => undefined);
    }
    return { ok: true };
  }

  private proposalView<T extends { publicToken: string; items: Prisma.JsonValue; monthlyCents: number; setupCents: number; discountMonthlyCents: number; discountSetupCents: number }>(p: T) {
    const { publicToken, ...rest } = p;
    return {
      ...rest,
      items: p.items as unknown as ProposalItem[],
      closingCents: closingChargeCents(p),
      monthlyNetCents: Math.max(0, p.monthlyCents - p.discountMonthlyCents),
      link: `${webUrl()}/proposta/${publicToken}`,
    };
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
    return {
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
      closingCents: closingChargeCents(p),
      customer: {
        legalName: p.legalName, cnpj: p.cnpj, responsibleName: p.responsibleName, responsibleCpf: p.responsibleCpf,
        responsibleEmail: p.responsibleEmail, responsiblePhone: p.responsiblePhone, address: p.address,
      },
      contract: p.contract ? { status: p.contract.status, signUrl: p.contract.signUrl, simulated: p.contract.provider === 'fake' } : null,
      charge: charge ? { status: charge.status, valueCents: charge.valueCents, simulated: !charge.asaasPaymentId } : null,
    };
  }

  /** Cliente preenche os dados e a senha; o sistema gera o contrato e manda para assinatura. */
  async sign(token: string, dto: CustomerDataDto) {
    const p = await this.byToken(token);
    if (this.expired(p)) throw new BadRequestException('Esta proposta venceu. Peça uma nova ao vendedor.');
    if (p.status !== 'SENT' && !(p.status === 'SIGNING' && p.contract?.status !== 'SIGNED')) {
      throw new BadRequestException('O contrato desta proposta já foi assinado.');
    }
    const owner = await this.prisma.user.findUnique({ where: { email: dto.responsibleEmail.toLowerCase() }, select: { staffRole: true } });
    if (owner?.staffRole) throw new ConflictException('Este e-mail pertence à nossa equipe. Use outro.');
    const clash = await this.prisma.tenant.findUnique({ where: { cnpj: dto.cnpj }, select: { id: true } });
    if (clash) throw new ConflictException('Já existe um restaurante com este CNPJ no sistema. Fale com o vendedor.');

    const settings = await this.settings();
    const data = {
      legalName: dto.legalName.trim(), cnpj: dto.cnpj, responsibleName: dto.responsibleName.trim(), responsibleCpf: dto.responsibleCpf,
      responsibleEmail: dto.responsibleEmail.trim().toLowerCase(), responsiblePhone: dto.responsiblePhone, address: dto.address.trim(),
    };
    const body = fillContract(settings.contractTemplate, {
      ...data, items: p.items as unknown as ProposalItem[], monthlyCents: p.monthlyCents, setupCents: p.setupCents,
      discountMonthlyCents: p.discountMonthlyCents, discountSetupCents: p.discountSetupCents, seller: p.seller.name,
      date: brazilDay().split('-').reverse().join('/'),
    });

    // Reenvio (cliente corrigiu os dados): cancela o contrato pendente e manda outro.
    const signer = this.signer();
    let sent;
    try {
      const pdf = await contractPdf(body, `${BRAND_NAME} · proposta ${p.id.slice(0, 8)}`);
      sent = await signer.send({ title: `Contrato ${BRAND_NAME} - ${data.legalName}`, pdf, signer: { name: data.responsibleName, email: data.responsibleEmail, phone: data.responsiblePhone } });
    } catch (e) {
      if (e instanceof SignatureError) throw new BadRequestException(e.message);
      throw e;
    }
    const signUrl = sent.signUrl;
    const passwordHash = await bcrypt.hash(dto.password, 10);
    await this.prisma.$transaction(async (tx) => {
      await tx.proposal.update({ where: { id: p.id }, data: { ...data, ownerPasswordHash: passwordHash, status: 'SIGNING' } });
      await tx.salesContract.upsert({
        where: { proposalId: p.id },
        update: { provider: signer.name, externalId: sent.externalId, signerRef: sent.signerRef, signUrl, body, status: 'PENDING', signedAt: null },
        create: { proposalId: p.id, provider: signer.name, externalId: sent.externalId, signerRef: sent.signerRef, signUrl, body },
      });
    });
    return this.publicView(token);
  }

  /** Modo simulado: o próprio cliente "assina" na página (só fora de produção). */
  async fakeSign(token: string) {
    const p = await this.byToken(token);
    if (p.contract?.provider !== 'fake') throw new ForbiddenException('Assinatura simulada desligada.');
    if (p.contract.status === 'PENDING') await this.contractSigned(p.contract.id);
    return this.publicView(token);
  }

  /** Consulta a Autentique e, se assinou, gera a cobrança. Usado pelo webhook e pelo botão "Atualizar". */
  async refreshContract(contractId: string) {
    const c = await this.prisma.salesContract.findUnique({ where: { id: contractId } });
    if (!c || c.status !== 'PENDING' || c.provider === 'fake' || !c.externalId) return c?.status ?? null;
    const status = await this.signer().status(c.externalId, c.signerRef);
    if (status === 'SIGNED') await this.contractSigned(c.id);
    if (status === 'REFUSED') {
      await this.prisma.salesContract.update({ where: { id: c.id }, data: { status: 'REFUSED' } });
      await this.prisma.proposal.update({ where: { id: c.proposalId }, data: { status: 'SENT' } });
    }
    return status;
  }

  private async contractSigned(contractId: string) {
    const { count } = await this.prisma.salesContract.updateMany({ where: { id: contractId, status: 'PENDING' }, data: { status: 'SIGNED', signedAt: new Date() } });
    if (!count) return;
    const c = await this.prisma.salesContract.findUniqueOrThrow({ where: { id: contractId } });
    await this.prisma.proposal.update({ where: { id: c.proposalId }, data: { status: 'SIGNED' } });
    await this.audit.log({ action: 'sales.contract_signed', entity: 'proposal', entityId: c.proposalId });
    await this.createCharge(c.proposalId).catch((e) => this.log.warn(`Cobrança da proposta ${c.proposalId} não saiu: ${(e as Error).message}`));
  }

  /** Webhook da Autentique: o corpo só diz qual documento mudou; a situação vem sempre da API (não confiamos no corpo). */
  async autentiqueWebhook(token: string | undefined, body: unknown) {
    const expected = process.env.AUTENTIQUE_WEBHOOK_TOKEN ?? '';
    const a = Buffer.from(token ?? '');
    const b = Buffer.from(expected);
    if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException('Token do webhook inválido.');
    const ids = new Set<string>();
    const walk = (v: unknown, depth = 0) => {
      if (!v || typeof v !== 'object' || depth > 4) return;
      for (const [k, val] of Object.entries(v)) {
        if (typeof val === 'string' && ['id', 'document', 'document_id', 'uuid'].includes(k)) ids.add(val);
        else walk(val, depth + 1);
      }
    };
    walk(body);
    const contracts = await this.prisma.salesContract.findMany({ where: { externalId: { in: [...ids].slice(0, 20) }, status: 'PENDING' }, select: { id: true } });
    for (const c of contracts) await this.refreshContract(c.id);
    return { received: true };
  }

  // ---------- Cobrança do fechamento ----------

  /** Implantação + 1ª mensalidade no Asaas da GestorPec. O cliente paga na página da proposta (Pix ou cartão). */
  async createCharge(proposalId: string) {
    const p = await this.prisma.proposal.findUniqueOrThrow({ where: { id: proposalId }, include: { charges: true } });
    const open = p.charges.find((c) => c.status === 'PENDING' || c.status === 'PAID');
    if (open) return open;
    const valueCents = closingChargeCents(p);
    const client = this.asaas();
    if (!client) {
      if (!fakeAllowed()) throw new BadRequestException('Asaas da GestorPec não configurado (ASAAS_PLATFORM_API_KEY).');
      return this.prisma.salesCharge.create({ data: { proposalId, valueCents } });
    }
    let customer = await client.findCustomerByDocument(p.cnpj!);
    customer ??= await client.createCustomer({
      name: p.legalName!, cpfCnpj: p.cnpj!, email: p.responsibleEmail ?? undefined, mobilePhone: p.responsiblePhone ?? undefined, externalReference: `venda:${p.id}`,
    });
    const payment = await client.createPayment({
      customer,
      billingType: 'UNDEFINED',
      value: valueCents / 100,
      dueDate: dueDay(3),
      description: `${BRAND_NAME}: implantação e 1ª mensalidade${p.planName ? ` (${p.planName})` : ''}`,
      externalReference: `venda:${p.id}`,
    });
    return this.prisma.salesCharge.create({
      data: { proposalId, valueCents, asaasCustomerId: customer, asaasPaymentId: payment.id, invoiceUrl: payment.invoiceUrl ?? null },
    });
  }

  private async openCharge(token: string) {
    const p = await this.byToken(token);
    if (!['SIGNED', 'PAID'].includes(p.status)) throw new BadRequestException('Assine o contrato antes de pagar.');
    const charge = p.charges[0] ?? (await this.createCharge(p.id));
    return { p, charge };
  }

  async pix(token: string) {
    const { charge } = await this.openCharge(token);
    if (charge.status === 'PAID') return { paid: true };
    const client = this.asaas();
    if (!client || !charge.asaasPaymentId) return { paid: false, simulated: true };
    try {
      const qr = await client.pixQrCode(charge.asaasPaymentId);
      return { paid: false, qrCode: qr.encodedImage, copyPaste: qr.payload };
    } catch (e) {
      if (e instanceof AsaasError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  async payCard(token: string, dto: PayCardDto, remoteIp: string) {
    const { p, charge } = await this.openCharge(token);
    if (charge.status === 'PAID') return this.publicView(token);
    const client = this.asaas();
    if (!client || !charge.asaasPaymentId) throw new BadRequestException('Pagamento simulado: use o botão "Pagar (simulado)".');
    try {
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
    }
    return this.publicView(token);
  }

  /** A página do cliente confere sozinha: assinou na Autentique? O Pix caiu no Asaas? */
  async checkPayment(token: string) {
    const p = await this.byToken(token);
    if (p.contract?.status === 'PENDING' && p.contract.provider !== 'fake') {
      await this.refreshContract(p.contract.id).catch((e) => this.log.warn(`Autentique: ${(e as Error).message}`));
      return this.publicView(token);
    }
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
    if (!charge || charge.status === 'PAID') return;
    const client = this.asaas();
    if (!client) return;
    const pay = await client.getPayment(paymentId);
    if (PAID.includes(pay.status)) await this.chargePaid(charge.id);
    else if (pay.status === 'OVERDUE') await this.prisma.salesCharge.update({ where: { id: charge.id }, data: { status: 'OVERDUE' } });
  }

  /**
   * Pagou: cria o restaurante "aguardando implantação" com os módulos contratados e o acesso do dono.
   * Idempotente (webhook e conferência podem chegar juntos).
   */
  async chargePaid(chargeId: string) {
    const paidAt = new Date();
    const tenantId = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.salesCharge.updateMany({ where: { id: chargeId, status: { in: ['PENDING', 'OVERDUE'] } }, data: { status: 'PAID', paidAt } });
      if (!count) return null;
      const charge = await tx.salesCharge.findUniqueOrThrow({ where: { id: chargeId }, include: { proposal: { include: { lead: true } } } });
      const p = charge.proposal;
      const tenant = await tx.tenant.create({
        data: {
          name: p.lead.restaurantName,
          legalName: p.legalName,
          cnpj: p.cnpj,
          phone: p.responsiblePhone,
          email: p.responsibleEmail,
          status: 'ONBOARDING',
          planId: p.planId,
          billingStartsAt: billingStartsAt(paidAt),
          modules: { create: p.moduleCodes.map((moduleCode) => ({ moduleCode, active: true, startsAt: paidAt })) },
        },
      });
      const email = p.responsibleEmail!;
      const existing = await tx.user.findUnique({ where: { email } });
      const user = existing ?? (await tx.user.create({ data: { name: p.responsibleName!, email, passwordHash: p.ownerPasswordHash ?? (await bcrypt.hash(randomBytes(16).toString('hex'), 10)) } }));
      await tx.membership.create({ data: { userId: user.id, tenantId: tenant.id, role: 'OWNER' } });
      await tx.proposal.update({ where: { id: p.id }, data: { status: 'PAID', ownerPasswordHash: null } });
      await tx.lead.update({ where: { id: p.leadId }, data: { status: 'WON', tenantId: tenant.id } });
      await this.audit.log({ tenantId: tenant.id, action: 'sales.closed', entity: 'proposal', entityId: p.id, after: { tenantId: tenant.id, modules: p.moduleCodes, valueCents: charge.valueCents } }, tx);
      return tenant.id;
    });
    if (tenantId) this.log.log(`Venda fechada: restaurante ${tenantId} criado aguardando implantação.`);
    return tenantId;
  }

  // ---------- Painel do admin ----------

  /** Confere contratos e cobranças pendentes (se o webhook falhou). */
  async refreshAll() {
    const [contracts, charges] = await Promise.all([
      this.prisma.salesContract.findMany({ where: { status: 'PENDING', provider: { not: 'fake' } }, select: { id: true }, take: 50 }),
      this.prisma.salesCharge.findMany({ where: { status: { in: ['PENDING', 'OVERDUE'] }, asaasPaymentId: { not: null } }, select: { asaasPaymentId: true }, take: 50 }),
    ]);
    let errors = 0;
    for (const c of contracts) await this.refreshContract(c.id).catch(() => errors++);
    for (const c of charges) await this.onAsaasPayment(c.asaasPaymentId!).catch(() => errors++);
    return { contracts: contracts.length, charges: charges.length, errors };
  }

  /** Resumo para o admin: funil, vendas fechadas, comissão de cada vendedor e fila de implantação. */
  async overview(from: Date, to: Date) {
    const [settings, sellers, leads, paid, onboarding, proposals] = await Promise.all([
      this.settings(),
      this.prisma.user.findMany({ where: { staffRole: { in: ['SELLER', 'SUPER_ADMIN'] } }, select: { id: true, name: true, email: true, active: true, staffRole: true }, orderBy: { name: 'asc' } }),
      this.prisma.lead.groupBy({ by: ['sellerId', 'status'], _count: true }),
      this.prisma.salesCharge.findMany({
        where: { status: 'PAID', paidAt: { gte: from, lt: to } },
        include: { proposal: { select: { id: true, sellerId: true, planName: true, monthlyCents: true, discountMonthlyCents: true, lead: { select: { restaurantName: true, tenantId: true } } } } },
        orderBy: { paidAt: 'desc' },
      }),
      this.prisma.tenant.findMany({ where: { status: 'ONBOARDING' }, select: { id: true, name: true, createdAt: true, salesLead: { select: { seller: { select: { name: true } } } } }, orderBy: { createdAt: 'asc' } }),
      this.prisma.proposal.findMany({
        where: { status: { in: ['SENT', 'SIGNING', 'SIGNED'] } },
        include: { lead: { select: { restaurantName: true } }, seller: { select: { name: true } }, contract: { select: { status: true } }, charges: { orderBy: { createdAt: 'desc' }, take: 1, select: { status: true } } },
        orderBy: { updatedAt: 'desc' },
        take: 100,
      }),
    ]);
    const bySeller = sellers
      .map((s) => {
        const mine = paid.filter((c) => c.proposal.sellerId === s.id);
        const salesCents = mine.reduce((sum, c) => sum + c.valueCents, 0);
        const funnel = Object.fromEntries(leads.filter((l) => l.sellerId === s.id).map((l) => [l.status, l._count]));
        return { ...s, funnel, closed: mine.length, salesCents, commissionCents: Math.floor((salesCents * settings.sellerCommissionBps) / 10_000) };
      })
      .filter((s) => s.staffRole === 'SELLER' || s.closed > 0 || Object.keys(s.funnel).length > 0);
    return {
      settings: { maxDiscountBps: settings.maxDiscountBps, sellerCommissionBps: settings.sellerCommissionBps, signature: settings.signature, asaasConfigured: settings.asaasConfigured },
      sellers: bySeller,
      closed: paid.map((c) => ({
        id: c.id, paidAt: c.paidAt, valueCents: c.valueCents, restaurantName: c.proposal.lead.restaurantName, tenantId: c.proposal.lead.tenantId,
        planName: c.proposal.planName, monthlyNetCents: c.proposal.monthlyCents - c.proposal.discountMonthlyCents,
        seller: sellers.find((s) => s.id === c.proposal.sellerId)?.name ?? '',
      })),
      open: proposals.map((p) => ({
        id: p.id, leadId: p.leadId, restaurantName: p.lead.restaurantName, seller: p.seller.name, status: p.status,
        contract: p.contract?.status ?? null, charge: p.charges[0]?.status ?? null, closingCents: closingChargeCents(p), updatedAt: p.updatedAt,
      })),
      onboarding: onboarding.map((t) => ({ id: t.id, name: t.name, since: t.createdAt, seller: t.salesLead?.seller.name ?? null })),
    };
  }
}
