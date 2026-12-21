import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import {
  businessDays, commissionBase, commissionDelta, commissionRowStatus, COMMERCIAL_TIMEZONE, eligibleShare, goalProgress, isBrTimezone, isMonth,
  isValidBps, MIN_SAMPLE, monthOf, monthRange, monthsBetween, qualifiedVisits, rampPct, rateBps, resolveCommissionRate, shiftMonth, suggestGoal,
  DEFAULT_RAMP,
} from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import type { AuthUser } from '../access/access.types';

type Db = PrismaService | Prisma.TransactionClient;
type Tx = Prisma.TransactionClient;

export interface CommissionConfigInput {
  defaultBps: number | null;
  ruleApproved: boolean;
  timezone?: string;
  plans: { planId: string; bps: number | null }[];
}
export interface GoalInput {
  qualifiedVisits: number | null;
  contracts: number | null;
  revenueCents: number | null;
}
export interface SuggestInput {
  fullContracts?: number;
  conversionBps?: number | null;
  avgTicketCents?: number | null;
  ramp?: number[];
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/**
 * Comissão comercial e metas do vendedor da GestorPec.
 * Fechamento (contrato assinado) grava a previsão com a taxa congelada; o recebimento confirmado lança "a liberar";
 * o admin aprova (disponível) e dá baixa (paga) com data e referência. Estorno lança a diferença negativa.
 * Separado da comissão da plataforma (split do Asaas e fatura mensal dos restaurantes): nada aqui mexe nela.
 */
@Injectable()
export class SellerCommissionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ---------- Configuração ----------

  async commercial(db: Db = this.prisma) {
    const s = await db.salesSettings.findUnique({ where: { id: 'default' } });
    return {
      defaultBps: s?.commercialDefaultBps ?? null,
      ruleApproved: s?.commissionRuleApproved ?? false,
      timezone: s?.commercialTimezone && isBrTimezone(s.commercialTimezone) ? s.commercialTimezone : COMMERCIAL_TIMEZONE,
    };
  }

  /** Padrão comercial: geral e por plano (todos os planos do catálogo, inclusive inativos). */
  async config() {
    const [c, plans, rates] = await Promise.all([
      this.commercial(),
      this.prisma.plan.findMany({ select: { id: true, name: true, active: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] }),
      this.prisma.commercialPlanRate.findMany(),
    ]);
    return { ...c, plans: plans.map((p) => ({ ...p, bps: rates.find((r) => r.planId === p.id)?.bps ?? null })) };
  }

  async setConfig(actor: AuthUser, dto: CommissionConfigInput) {
    if (dto.defaultBps !== null && !isValidBps(dto.defaultBps)) throw new BadRequestException('Percentual inválido (0 a 100%).');
    if (dto.timezone && !isBrTimezone(dto.timezone)) throw new BadRequestException('Fuso inválido.');
    for (const p of dto.plans) if (p.bps !== null && !isValidBps(p.bps)) throw new BadRequestException('Percentual inválido (0 a 100%).');
    const before = await this.config();
    const planIds = new Set(before.plans.map((p) => p.id));
    if (dto.plans.some((p) => !planIds.has(p.planId))) throw new BadRequestException('Plano não encontrado.');
    await this.prisma.$transaction(async (tx) => {
      const data = { commercialDefaultBps: dto.defaultBps, commissionRuleApproved: dto.ruleApproved, commercialTimezone: dto.timezone ?? before.timezone };
      await tx.salesSettings.upsert({ where: { id: 'default' }, update: data, create: { id: 'default', ...data } });
      for (const p of dto.plans) {
        if (p.bps === null) await tx.commercialPlanRate.deleteMany({ where: { planId: p.planId } });
        else await tx.commercialPlanRate.upsert({ where: { planId: p.planId }, update: { bps: p.bps, updatedById: actor.id }, create: { planId: p.planId, bps: p.bps, updatedById: actor.id } });
      }
      await this.audit.log({ userId: actor.id, action: 'sales.commission_config', entity: 'sales_settings', entityId: 'default', before, after: dto }, tx);
    });
    return this.config();
  }

  private async seller(id: string, db: Db = this.prisma) {
    const u = await db.user.findUnique({ where: { id }, select: { id: true, name: true, email: true, active: true, staffRole: true, createdAt: true } });
    if (!u || (u.staffRole !== 'SELLER' && u.staffRole !== 'SUPER_ADMIN')) throw new NotFoundException('Vendedor não encontrado.');
    return u;
  }

  /** Dados do vendedor (nome e ativo). E-mail e senha seguem na Equipe. */
  async updateSeller(actor: AuthUser, id: string, dto: { name: string; active: boolean }) {
    const before = await this.seller(id);
    if (before.staffRole !== 'SELLER') throw new BadRequestException('Só vendedores são editados aqui.');
    const name = dto.name.trim();
    if (name.length < 2) throw new BadRequestException('Informe o nome do vendedor.');
    const after = await this.prisma.user.update({ where: { id }, data: { name, active: dto.active }, select: { id: true, name: true, email: true, active: true } });
    await this.audit.log({ userId: actor.id, action: 'sales.seller_update', entity: 'seller', entityId: id, before: { name: before.name, active: before.active }, after: { name, active: dto.active } });
    return after;
  }

  /** Comissão por plano do vendedor: padrão do plano, modo (padrão/personalizado) e taxa efetiva. */
  async sellerRates(sellerId: string) {
    await this.seller(sellerId);
    const [cfg, own] = await Promise.all([this.config(), this.prisma.sellerPlanRate.findMany({ where: { sellerId } })]);
    const noPlan = resolveCommissionRate({ defaultBps: cfg.defaultBps });
    return {
      defaultBps: cfg.defaultBps,
      ruleApproved: cfg.ruleApproved,
      noPlan: { effectiveBps: noPlan.bps, source: noPlan.source },
      plans: cfg.plans.map((p) => {
        const custom = own.find((r) => r.planId === p.id)?.bps ?? null;
        const planDefault = resolveCommissionRate({ planBps: p.bps, defaultBps: cfg.defaultBps });
        const eff = resolveCommissionRate({ sellerPlanBps: custom, planBps: p.bps, defaultBps: cfg.defaultBps });
        return { id: p.id, name: p.name, active: p.active, planDefaultBps: planDefault.bps, planDefaultSource: planDefault.source, customBps: custom, effectiveBps: eff.bps, source: eff.source };
      }),
    };
  }

  async setSellerRates(actor: AuthUser, sellerId: string, rates: { planId: string; bps: number | null }[]) {
    const before = await this.sellerRates(sellerId);
    const ids = new Set(before.plans.map((p) => p.id));
    for (const r of rates) {
      if (!ids.has(r.planId)) throw new BadRequestException('Plano não encontrado.');
      if (r.bps !== null && !isValidBps(r.bps)) throw new BadRequestException('Percentual inválido (0 a 100%).');
    }
    await this.prisma.$transaction(async (tx) => {
      for (const r of rates) {
        if (r.bps === null) await tx.sellerPlanRate.deleteMany({ where: { sellerId, planId: r.planId } });
        else await tx.sellerPlanRate.upsert({
          where: { sellerId_planId: { sellerId, planId: r.planId } },
          update: { bps: r.bps, updatedById: actor.id }, create: { sellerId, planId: r.planId, bps: r.bps, updatedById: actor.id },
        });
      }
      await this.audit.log({
        userId: actor.id, action: 'sales.seller_rates', entity: 'seller', entityId: sellerId,
        before: before.plans.map((p) => ({ planId: p.id, customBps: p.customBps })), after: rates,
      }, tx);
    });
    return this.sellerRates(sellerId);
  }

  /** Taxa efetiva do vendedor para o plano no momento (congelada no fechamento). */
  private async rateFor(db: Db, sellerId: string, planId: string | null) {
    const c = await this.commercial(db);
    if (!planId) return resolveCommissionRate({ defaultBps: c.defaultBps });
    const [own, plan] = await Promise.all([
      db.sellerPlanRate.findUnique({ where: { sellerId_planId: { sellerId, planId } } }),
      db.commercialPlanRate.findUnique({ where: { planId } }),
    ]);
    return resolveCommissionRate({ sellerPlanBps: own?.bps, planBps: plan?.bps, defaultBps: c.defaultBps });
  }

  // ---------- Fechamento e liquidação ----------

  /**
   * Fechamento (contrato assinado): grava vendedor, plano, modalidade, taxa efetiva, origem da regra, base prevista e data.
   * Idempotente: a mesma proposta não ganha outra previsão (mudança de taxa depois só vale para novos fechamentos).
   */
  async onContractSigned(tx: Tx, proposalId: string, closedAt: Date, retroactive = false) {
    const exists = await tx.sellerCommission.findUnique({ where: { proposalId } });
    if (exists) return exists;
    const p = await tx.proposal.findUniqueOrThrow({ where: { id: proposalId } });
    const rate = await this.rateFor(tx, p.sellerId, p.planId);
    const base = commissionBase(p);
    return tx.sellerCommission.create({
      data: {
        proposalId, sellerId: p.sellerId, planId: p.planId, planName: p.planName, billingMode: p.billingMode,
        rateBps: rate.bps, rateSource: rate.source, baseCents: base.baseCents, chargeTotalCents: base.chargeTotalCents, closedAt, retroactive,
      },
    });
  }

  /** Recebimento confirmado da cobrança do fechamento (uma vez por evento). */
  onChargeReceived(tx: Tx, proposalId: string, paidCents: number, eventKey: string, at: Date) {
    return this.post(tx, proposalId, eventKey, at, (c) => ({ received: eligibleShare(paidCents, c.baseCents, c.chargeTotalCents), reversed: 0 }), 'Recebimento confirmado');
  }

  /** Cancelamento, devolução ou chargeback: tira a comissão proporcional ao principal elegível devolvido. */
  onChargeReversed(tx: Tx, proposalId: string, refundedCents: number, eventKey: string, at: Date, note: string) {
    return this.post(tx, proposalId, eventKey, at, (c) => ({ received: 0, reversed: eligibleShare(refundedCents, c.baseCents, c.chargeTotalCents) }), note);
  }

  /**
   * Lança um evento: trava a comissão (FOR UPDATE), soma o recebido/devolvido e grava a diferença do acumulado.
   * Evento repetido (mesma chave) não faz nada. Sem previsão (contrato anterior à ativação) também não.
   */
  private async post(
    tx: Tx, proposalId: string, eventKey: string, at: Date,
    amounts: (c: { baseCents: number; chargeTotalCents: number; receivedEligibleCents: number; reversedEligibleCents: number }) => { received: number; reversed: number },
    note: string,
  ) {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM seller_commissions WHERE proposal_id = ${proposalId}::uuid FOR UPDATE`;
    if (!rows.length) return null;
    const c = await tx.sellerCommission.findUniqueOrThrow({ where: { id: rows[0].id }, include: { entries: true } });
    const externalKey = `${c.id}:${eventKey}`;
    if (c.entries.some((e) => e.externalKey === externalKey)) return null;
    const a = amounts(c);
    const received = Math.min(c.baseCents, c.receivedEligibleCents + a.received);
    const reversed = Math.min(received, c.reversedEligibleCents + a.reversed);
    const eligibleDelta = received - c.receivedEligibleCents - (reversed - c.reversedEligibleCents);
    const delta = commissionDelta({ rateBps: c.rateBps, receivedEligibleCents: received, reversedEligibleCents: reversed, postedCents: sum(c.entries.map((e) => e.amountCents)), baseCents: c.baseCents });
    await tx.sellerCommission.update({ where: { id: c.id }, data: { receivedEligibleCents: received, reversedEligibleCents: reversed } });
    const paidEntry = delta < 0 ? c.entries.filter((e) => e.status === 'PAID' && e.amountCents > 0).sort((x, y) => +y.createdAt - +x.createdAt)[0] : undefined;
    return tx.sellerCommissionEntry.create({
      data: {
        commissionId: c.id, sellerId: c.sellerId, kind: delta < 0 || a.reversed > 0 ? 'REVERSAL' : 'ACCRUAL',
        // Sem valor (taxa 0% ou sem regra) não precisa de aprovação: só registra o recebido.
        status: delta === 0 ? 'AVAILABLE' : 'PENDING_RELEASE',
        amountCents: delta, eligibleDeltaCents: eligibleDelta, externalKey, occurredAt: at,
        note: paidEntry ? `${note} · ajuste após repasse` : note, refEntryId: paidEntry?.id ?? null,
      },
    });
  }

  // ---------- Operações do admin ----------

  private async requireApproved() {
    if (!(await this.commercial()).ruleApproved) {
      throw new BadRequestException('A regra de comissão ainda não foi aprovada pelo comercial. Aprove em Vendedores → Comissão comercial padrão.');
    }
  }

  /** Contrato sem regra: o admin define a taxa (auditado) e a diferença é lançada. */
  async reviewRate(actor: AuthUser, commissionId: string, bps: number) {
    if (!isValidBps(bps)) throw new BadRequestException('Percentual inválido (0 a 100%).');
    const c = await this.prisma.sellerCommission.findUnique({ where: { id: commissionId } });
    if (!c) throw new NotFoundException('Comissão não encontrada.');
    if (c.rateSource !== 'NONE') throw new BadRequestException('Este contrato já tem regra. A taxa fica congelada no fechamento.');
    await this.prisma.$transaction(async (tx) => {
      const n = await tx.sellerCommission.updateMany({ where: { id: c.id, rateSource: 'NONE' }, data: { rateBps: bps } });
      if (!n.count) throw new ConflictException('Outra pessoa revisou este contrato. Recarregue.');
      await this.post(tx, c.proposalId, `review:${randomUUID()}`, new Date(), () => ({ received: 0, reversed: 0 }), 'Taxa definida na revisão');
      // Só depois de lançar a diferença marca como revisado (o lançamento usa a taxa nova).
      await tx.sellerCommission.update({ where: { id: c.id }, data: { rateSource: 'ADMIN_REVIEW' } });
      await this.audit.log({ userId: actor.id, action: 'sales.commission_review', entity: 'seller_commission', entityId: c.id, before: { rateBps: null }, after: { rateBps: bps } }, tx);
    });
    return { ok: true };
  }

  /** Cancelamento/devolução registrado pelo admin (valor devolvido da cobrança). requestKey evita lançar duas vezes. */
  async registerReversal(actor: AuthUser, commissionId: string, dto: { refundedCents: number; reason: string; requestKey?: string }) {
    if (!Number.isInteger(dto.refundedCents) || dto.refundedCents <= 0) throw new BadRequestException('Informe o valor devolvido.');
    const c = await this.prisma.sellerCommission.findUnique({ where: { id: commissionId } });
    if (!c) throw new NotFoundException('Comissão não encontrada.');
    const key = `manual:${dto.requestKey || randomUUID()}`;
    await this.prisma.$transaction(async (tx) => {
      await this.onChargeReversed(tx, c.proposalId, dto.refundedCents, key, new Date(), `Estorno: ${dto.reason.trim()}`);
      await this.audit.log({ userId: actor.id, action: 'sales.commission_reversal', entity: 'seller_commission', entityId: c.id, after: dto }, tx);
    });
    return { ok: true };
  }

  /** Aprova lançamentos "a liberar" → "disponível". Contrato sem regra não libera. */
  async approve(actor: AuthUser, entryIds: string[]) {
    await this.requireApproved();
    const entries = await this.prisma.sellerCommissionEntry.findMany({ where: { id: { in: entryIds } }, include: { commission: { select: { rateSource: true } } } });
    if (entries.some((e) => e.commission.rateSource === 'NONE')) throw new BadRequestException('Há contrato sem regra de comissão. Defina a taxa antes de liberar.');
    const ok = entries.filter((e) => e.status === 'PENDING_RELEASE').map((e) => e.id);
    const approvedAt = new Date();
    const r = await this.prisma.$transaction(async (tx) => {
      const r = await tx.sellerCommissionEntry.updateMany({ where: { id: { in: ok }, status: 'PENDING_RELEASE' }, data: { status: 'AVAILABLE', approvedById: actor.id, approvedAt } });
      await this.audit.log({ userId: actor.id, action: 'sales.commission_approve', entity: 'seller_commission_entry', after: { entryIds: ok } }, tx);
      return r;
    });
    return { approved: r.count };
  }

  /** Baixa (repasse): paga os lançamentos disponíveis do vendedor, com data e referência. Saldo zero ou negativo não paga. */
  async payout(actor: AuthUser, sellerId: string, dto: { paidOn: string; reference: string; entryIds?: string[] }) {
    await this.requireApproved();
    await this.seller(sellerId);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dto.paidOn)) throw new BadRequestException('Informe a data do repasse.');
    const reference = dto.reference?.trim();
    if (!reference) throw new BadRequestException('Informe a referência do repasse (ex.: comprovante do Pix).');
    return this.prisma.$transaction(async (tx) => {
      const entries = await tx.sellerCommissionEntry.findMany({
        where: { sellerId, status: 'AVAILABLE', payoutId: null, ...(dto.entryIds?.length ? { id: { in: dto.entryIds } } : {}) },
      });
      const total = sum(entries.map((e) => e.amountCents));
      if (!entries.length || total <= 0) throw new BadRequestException('Não há saldo disponível para pagar.');
      const payout = await tx.sellerCommissionPayout.create({ data: { sellerId, paidOn: new Date(`${dto.paidOn}T12:00:00Z`), reference, totalCents: total, createdById: actor.id } });
      const n = await tx.sellerCommissionEntry.updateMany({ where: { id: { in: entries.map((e) => e.id) }, status: 'AVAILABLE', payoutId: null }, data: { status: 'PAID', payoutId: payout.id } });
      if (n.count !== entries.length) throw new ConflictException('Os lançamentos mudaram. Recarregue e tente de novo.');
      await this.audit.log({ userId: actor.id, action: 'sales.commission_payout', entity: 'seller_commission_payout', entityId: payout.id, after: { sellerId, paidOn: dto.paidOn, reference, totalCents: total, entryIds: entries.map((e) => e.id) } }, tx);
      return { id: payout.id, totalCents: total, entries: entries.length };
    });
  }

  /** Retroativo: contratos assinados antes da ativação, sem previsão. Prévia (sem gravar) ou aplicação (auditada). */
  async retroactive(actor: AuthUser | null, from: Date, to: Date, apply: string[] | null) {
    const contracts = await this.prisma.salesContract.findMany({
      where: { status: 'SIGNED', signedAt: { gte: from, lt: to }, proposal: { sellerCommission: null } },
      include: { proposal: { include: { lead: { select: { restaurantName: true } }, seller: { select: { name: true } }, charges: { where: { status: 'PAID' } } } } },
      orderBy: { signedAt: 'asc' },
    });
    const have = new Set((await this.prisma.sellerCommission.findMany({ where: { proposalId: { in: contracts.map((c) => c.proposalId) } }, select: { proposalId: true } })).map((c) => c.proposalId));
    const rows = [];
    for (const k of contracts.filter((c) => !have.has(c.proposalId))) {
      const p = k.proposal;
      const rate = await this.rateFor(this.prisma, p.sellerId, p.planId);
      const base = commissionBase(p);
      const paid = sum(p.charges.map((c) => c.valueCents));
      rows.push({
        proposalId: p.id, restaurantName: p.lead.restaurantName, seller: p.seller.name, planName: p.planName, billingMode: p.billingMode, signedAt: k.signedAt,
        baseCents: base.baseCents, rateBps: rate.bps, source: rate.source, paidCents: paid,
        commissionCents: rate.bps === null ? 0 : Math.round((eligibleShare(paid, base.baseCents, base.chargeTotalCents) * rate.bps) / 10_000),
      });
    }
    if (!apply || !actor) return { preview: rows };
    const chosen = rows.filter((r) => apply.includes(r.proposalId));
    await this.prisma.$transaction(async (tx) => {
      for (const r of chosen) {
        const k = contracts.find((c) => c.proposalId === r.proposalId)!;
        await this.onContractSigned(tx, r.proposalId, k.signedAt ?? new Date(), true);
        for (const ch of k.proposal.charges) await this.onChargeReceived(tx, r.proposalId, ch.valueCents, `charge:${ch.id}:paid`, ch.paidAt ?? new Date());
      }
      await this.audit.log({ userId: actor.id, action: 'sales.commission_retroactive', entity: 'seller_commission', after: chosen }, tx);
    });
    return { applied: chosen.length, preview: chosen };
  }

  // ---------- Metas ----------

  async goals(sellerId: string, month: string) {
    if (!isMonth(month)) throw new BadRequestException('Competência inválida (AAAA-MM).');
    const seller = await this.seller(sellerId);
    const prev = shiftMonth(month, -1);
    const [goal, previous, history] = await Promise.all([
      this.prisma.sellerGoal.findUnique({ where: { sellerId_month: { sellerId, month } } }),
      this.prisma.sellerGoal.findUnique({ where: { sellerId_month: { sellerId, month: prev } } }),
      this.prisma.auditLog.findMany({
        where: { entity: 'seller_goal', entityId: `${sellerId}:${month}` },
        include: { user: { select: { name: true } } }, orderBy: { createdAt: 'desc' }, take: 20,
      }),
    ]);
    const pick = (g: typeof goal) => (g ? { qualifiedVisits: g.qualifiedVisits, contracts: g.contracts, revenueCents: g.revenueCents, version: g.version, updatedAt: g.updatedAt } : null);
    return {
      seller: { id: seller.id, name: seller.name },
      month,
      goal: pick(goal),
      previous: previous ? { month: prev, ...pick(previous) } : null,
      history: history.map((h) => ({ at: h.createdAt, by: h.user?.name ?? null, before: h.before, after: h.after })),
    };
  }

  async setGoal(actor: AuthUser, sellerId: string, month: string, dto: GoalInput) {
    if (!isMonth(month)) throw new BadRequestException('Competência inválida (AAAA-MM).');
    await this.seller(sellerId);
    for (const v of [dto.qualifiedVisits, dto.contracts, dto.revenueCents]) {
      if (v !== null && (!Number.isInteger(v) || v < 0 || v > 100_000_000_00)) throw new BadRequestException('Use números inteiros a partir de 0.');
    }
    const data = { qualifiedVisits: dto.qualifiedVisits, contracts: dto.contracts, revenueCents: dto.revenueCents };
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.sellerGoal.findUnique({ where: { sellerId_month: { sellerId, month } } });
      const after = before
        ? await tx.sellerGoal.update({ where: { id: before.id }, data: { ...data, version: before.version + 1, updatedById: actor.id } })
        : await tx.sellerGoal.create({ data: { sellerId, month, ...data, updatedById: actor.id } });
      await this.audit.log({
        userId: actor.id, action: before ? 'sales.goal_update' : 'sales.goal_create', entity: 'seller_goal', entityId: `${sellerId}:${month}`,
        before: before ? { qualifiedVisits: before.qualifiedVisits, contracts: before.contracts, revenueCents: before.revenueCents, version: before.version } : null,
        after: { ...data, version: after.version },
      }, tx);
    });
    return this.goals(sellerId, month);
  }

  /**
   * Sugestão de meta para o gestor confirmar: histórico de 90 dias (contratos, conversão visita qualificada → contrato,
   * ticket médio) e rampa do vendedor novo. Sem amostra suficiente, usa as premissas informadas.
   */
  async suggest(sellerId: string, month: string, input: SuggestInput) {
    if (!isMonth(month)) throw new BadRequestException('Competência inválida (AAAA-MM).');
    const seller = await this.seller(sellerId);
    const { timezone } = await this.commercial();
    const to = monthRange(month, timezone).from;
    const from = new Date(to.getTime() - 90 * 86_400_000);
    const [visits, commissions] = await Promise.all([
      this.prisma.salesVisit.findMany({ where: { sellerId, visitedAt: { lt: to } }, select: { leadId: true, visitedAt: true, result: true } }),
      this.prisma.sellerCommission.findMany({ where: { sellerId, closedAt: { gte: from, lt: to } }, select: { baseCents: true, proposal: { select: { leadId: true } } } }),
    ]);
    const v = qualifiedVisits(visits, { from, to }, timezone);
    const qualifiedLeads = new Set(visits.filter((x) => x.leadId && x.visitedAt >= from && !['SCHEDULED', 'PLACE_CLOSED', 'OWNER_ABSENT'].includes(x.result)).map((x) => x.leadId!));
    const wonFromVisited = commissions.filter((c) => qualifiedLeads.has(c.proposal.leadId)).length;
    const observed = {
      days: 90,
      contracts: commissions.length,
      contractsPerMonth: Math.round((commissions.length / 3) * 10) / 10,
      visitedLeads: qualifiedLeads.size,
      qualifiedVisits: v.qualified,
      conversionBps: rateBps(wonFromVisited, qualifiedLeads.size),
      avgTicketCents: commissions.length ? Math.round(sum(commissions.map((c) => c.baseCents)) / commissions.length) : null,
      sufficient: qualifiedLeads.size >= MIN_SAMPLE && commissions.length > 0,
    };
    const ramp = input.ramp?.length ? input.ramp : DEFAULT_RAMP;
    const monthIndex = monthsBetween(monthOf(seller.createdAt, timezone), month);
    const pct = rampPct(monthIndex, ramp);
    const fullContracts = input.fullContracts ?? Math.max(1, Math.ceil(observed.contractsPerMonth));
    const conversionBps = input.conversionBps ?? (observed.sufficient ? observed.conversionBps : null);
    const avgTicketCents = input.avgTicketCents ?? (observed.sufficient ? observed.avgTicketCents : null);
    return {
      observed,
      premises: { fullContracts, conversionBps, avgTicketCents, ramp, monthIndex, rampPct: pct },
      suggestion: suggestGoal({ fullContracts, conversionBps, avgTicketCents, rampPct: pct }),
      note: observed.sufficient ? null : 'Pouco histórico: informe conversão e ticket médio e revise depois do primeiro ciclo.',
    };
  }

  // ---------- Desempenho (vendedor e admin) ----------

  /**
   * Meu desempenho na competência: metas x realizado, funil, faturamento e saldo de comissão, com extrato por contrato.
   * O vendedor só vê os próprios dados (a rota passa o próprio id); o admin escolhe o vendedor.
   */
  async performance(sellerId: string, month: string, now = new Date()) {
    if (!isMonth(month)) throw new BadRequestException('Competência inválida (AAAA-MM).');
    const seller = await this.seller(sellerId);
    const { timezone, ruleApproved } = await this.commercial();
    const range = monthRange(month, timezone);
    const inMonth = { gte: range.from, lt: range.to };
    const [goal, visits, proposalsSent, signed, cohort, commissions, monthEntries] = await Promise.all([
      this.prisma.sellerGoal.findUnique({ where: { sellerId_month: { sellerId, month } } }),
      this.prisma.salesVisit.findMany({ where: { sellerId, visitedAt: { lt: range.to } }, select: { leadId: true, visitedAt: true, result: true } }),
      this.prisma.proposal.count({ where: { sellerId, createdAt: inMonth, status: { not: 'DRAFT' } } }),
      // Contratos: atribuídos a quem fechou (previsão congelada); antes da ativação, ao dono da proposta.
      this.prisma.salesContract.findMany({
        where: { status: 'SIGNED', signedAt: inMonth, OR: [{ proposal: { sellerCommission: { sellerId } } }, { proposal: { sellerId, sellerCommission: null } }] },
        include: { proposal: true },
      }),
      this.prisma.lead.groupBy({ by: ['status'], where: { sellerId, createdAt: inMonth }, _count: true }),
      this.prisma.sellerCommission.findMany({
        where: { sellerId, OR: [{ closedAt: inMonth }, { entries: { some: { occurredAt: inMonth } } }] },
        include: { entries: { include: { payout: { select: { paidOn: true, reference: true } } }, orderBy: { createdAt: 'asc' } }, proposal: { select: { lead: { select: { restaurantName: true } } } } },
        orderBy: { closedAt: 'desc' },
      }),
      this.prisma.sellerCommissionEntry.findMany({ where: { sellerId, occurredAt: inMonth } }),
    ]);
    const days = businessDays(month, now, timezone);
    const v = qualifiedVisits(visits, range, timezone);
    const contracts = signed.map((k) => ({ ...commissionBase(k.proposal), billingMode: k.proposal.billingMode, status: k.proposal.status, monthlyNet: k.proposal.monthlyCents - k.proposal.discountMonthlyCents, annual: k.proposal.annualTotalCents }));
    const contractedCents = sum(contracts.map((c) => c.baseCents));
    const won = cohort.find((c) => c.status === 'WON')?._count ?? 0;
    const lost = cohort.find((c) => c.status === 'LOST')?._count ?? 0;
    const receivedCents = sum(monthEntries.map((e) => e.eligibleDeltaCents));
    // Saldo da competência: previsão dos fechamentos do mês e lançamentos com data no mês, por situação.
    const closedInMonth = commissions.filter((c) => c.closedAt >= range.from && c.closedAt < range.to);
    const forecastCents = sum(closedInMonth.map((c) => (c.rateBps === null ? 0 : Math.round((c.baseCents * c.rateBps) / 10_000))));
    const pos = monthEntries.filter((e) => e.amountCents > 0);
    // Saldo geral (todas as competências): o que ainda falta receber do vendedor.
    const open = await this.prisma.sellerCommissionEntry.groupBy({ by: ['status'], where: { sellerId, status: { not: 'PAID' } }, _sum: { amountCents: true } });
    return {
      seller: { id: seller.id, name: seller.name },
      month,
      timezone,
      ruleApproved,
      businessDays: days,
      goals: {
        defined: !!goal,
        version: goal?.version ?? null,
        qualifiedVisits: goalProgress(v.qualified, goal?.qualifiedVisits, days),
        contracts: goalProgress(contracts.length, goal?.contracts, days),
        revenueCents: goalProgress(contractedCents, goal?.revenueCents, days),
      },
      visits: v,
      funnel: { qualifiedVisits: v.qualified, proposalsSent, contracts: contracts.length },
      contracts: {
        total: contracts.length,
        paid: contracts.filter((c) => c.status === 'PAID').length,
        cancelled: contracts.filter((c) => c.status === 'CANCELLED').length,
        monthly: contracts.filter((c) => c.billingMode === 'MONTHLY').length,
        annual: contracts.filter((c) => c.billingMode === 'ANNUAL').length,
      },
      revenue: {
        contractedCents,
        contractedMonthlyCents: sum(contracts.filter((c) => c.billingMode === 'MONTHLY').map((c) => c.baseCents)),
        contractedAnnualCents: sum(contracts.filter((c) => c.billingMode === 'ANNUAL').map((c) => c.baseCents)),
        receivedCents,
        avgTicketCents: contracts.length ? Math.round(contractedCents / contracts.length) : null,
        // Anual entra como 1/12 para não inflar a recorrência.
        newMrrCents: sum(contracts.map((c) => (c.billingMode === 'ANNUAL' ? Math.round(c.annual / 12) : c.monthlyNet))),
      },
      conversion: { won, lost, observations: won + lost, rateBps: rateBps(won, won + lost), cohort: 'Leads criados na competência' },
      commission: {
        forecastCents,
        pendingReleaseCents: sum(pos.filter((e) => e.status === 'PENDING_RELEASE').map((e) => e.amountCents)),
        availableCents: sum(pos.filter((e) => e.status === 'AVAILABLE').map((e) => e.amountCents)),
        paidCents: sum(pos.filter((e) => e.status === 'PAID').map((e) => e.amountCents)),
        reversedCents: -sum(monthEntries.filter((e) => e.amountCents < 0).map((e) => e.amountCents)),
        confirmedCents: sum(monthEntries.map((e) => e.amountCents)),
        openBalance: {
          pendingReleaseCents: open.find((o) => o.status === 'PENDING_RELEASE')?._sum.amountCents ?? 0,
          availableCents: open.find((o) => o.status === 'AVAILABLE')?._sum.amountCents ?? 0,
        },
        needsReview: commissions.filter((c) => c.rateSource === 'NONE').length,
      },
      statement: commissions.map((c) => {
        const nonZero = c.entries.filter((e) => e.amountCents !== 0);
        const lastPayout = nonZero.filter((e) => e.payout).map((e) => e.payout!).sort((a, b) => +b.paidOn - +a.paidOn)[0];
        return {
          id: c.id,
          restaurantName: c.proposal.lead.restaurantName,
          planName: c.planName,
          closedAt: c.closedAt,
          billingMode: c.billingMode,
          baseCents: c.baseCents,
          rateBps: c.rateBps,
          rateSource: c.rateSource,
          retroactive: c.retroactive,
          forecastCents: c.rateBps === null ? null : Math.round((c.baseCents * c.rateBps) / 10_000),
          confirmedCents: sum(c.entries.map((e) => e.amountCents)),
          receivedEligibleCents: c.receivedEligibleCents,
          reversedEligibleCents: c.reversedEligibleCents,
          status: commissionRowStatus({ rateSource: c.rateSource, receivedEligibleCents: c.receivedEligibleCents, reversedEligibleCents: c.reversedEligibleCents, entries: nonZero }),
          paidOn: lastPayout?.paidOn ?? null,
          entries: nonZero.map((e) => ({ id: e.id, kind: e.kind, status: e.status, amountCents: e.amountCents, occurredAt: e.occurredAt, note: e.note, paidOn: e.payout?.paidOn ?? null, reference: e.payout?.reference ?? null })),
        };
      }),
    };
  }

  /** Lista de vendedores para o admin: saldo em aberto e meta do mês. */
  async sellersSummary(month: string) {
    const { timezone } = await this.commercial();
    const range = monthRange(month, timezone);
    const [sellers, open, goals, closed] = await Promise.all([
      this.prisma.user.findMany({ where: { staffRole: 'SELLER' }, select: { id: true, name: true, email: true, active: true, createdAt: true }, orderBy: { name: 'asc' } }),
      this.prisma.sellerCommissionEntry.groupBy({ by: ['sellerId', 'status'], where: { status: { not: 'PAID' } }, _sum: { amountCents: true } }),
      this.prisma.sellerGoal.findMany({ where: { month } }),
      this.prisma.sellerCommission.groupBy({ by: ['sellerId'], where: { closedAt: { gte: range.from, lt: range.to } }, _count: true, _sum: { baseCents: true } }),
    ]);
    const review = await this.prisma.sellerCommission.groupBy({ by: ['sellerId'], where: { rateSource: 'NONE' }, _count: true });
    return sellers.map((s) => ({
      ...s,
      goal: goals.find((g) => g.sellerId === s.id) ?? null,
      contracts: closed.find((c) => c.sellerId === s.id)?._count ?? 0,
      contractedCents: closed.find((c) => c.sellerId === s.id)?._sum.baseCents ?? 0,
      pendingReleaseCents: open.find((o) => o.sellerId === s.id && o.status === 'PENDING_RELEASE')?._sum.amountCents ?? 0,
      availableCents: open.find((o) => o.sellerId === s.id && o.status === 'AVAILABLE')?._sum.amountCents ?? 0,
      needsReview: review.find((r) => r.sellerId === s.id)?._count ?? 0,
    }));
  }
}
