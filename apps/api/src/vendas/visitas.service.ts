import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { commercialStatus, phoneKey, visitFormError } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import type { AuthUser } from '../access/access.types';
import { CarteiraService } from './carteira.service';
import type { VisitDto } from './vendas.dto';

type ProposalLite = { id: string; status: string; createdAt: Date; charges: { status: string }[] };

/**
 * Próximo passo comercial da visita (independe do resultado):
 * sem proposta → Gerar proposta; proposta aberta → Continuar; assinada sem cobrança → Ir para pagamento;
 * cobrança ativa → Acompanhar pagamento; paga → nada.
 */
export function visitNextStep(proposals: ProposalLite[]) {
  const open = proposals.find((p) => p.status !== 'CANCELLED');
  if (!open) return { action: 'GENERATE' as const, proposalId: null };
  const active = open.charges.find((c) => c.status !== 'CANCELLED');
  if (open.status === 'PAID' || active?.status === 'PAID') return { action: 'DONE' as const, proposalId: open.id };
  if (active) return { action: 'TRACK' as const, proposalId: open.id };
  if (open.status === 'SIGNED') return { action: 'PAY' as const, proposalId: open.id };
  return { action: 'CONTINUE' as const, proposalId: open.id };
}

/** Visitas comerciais: registro, histórico e o vínculo com proposta e cobrança. */
@Injectable()
export class VisitasService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly portfolio: CarteiraService,
  ) {}

  private scope(actor: AuthUser): Prisma.SalesVisitWhereInput {
    return actor.staffRole === 'SUPER_ADMIN' ? {} : { sellerId: actor.id };
  }

  private readonly listInclude = {
    seller: { select: { id: true, name: true } },
    lead: { select: { id: true, restaurantName: true, status: true } },
    proposals: { orderBy: { createdAt: 'desc' as const }, select: { id: true, status: true, createdAt: true, charges: { orderBy: { createdAt: 'desc' as const }, select: { status: true } } } },
  };

  private view<T extends { proposals: ProposalLite[] }>(v: T) {
    const open = v.proposals.find((p) => p.status !== 'CANCELLED') ?? null;
    return { ...v, commercial: open ? commercialStatus(open) : null, next: visitNextStep(v.proposals) };
  }

  async list(actor: AuthUser, f: { q?: string; from?: string; to?: string; result?: string; sellerId?: string; leadId?: string }) {
    const where: Prisma.SalesVisitWhereInput = { ...this.scope(actor) };
    if (f.result) where.result = f.result as never;
    if (f.sellerId && actor.staffRole === 'SUPER_ADMIN') where.sellerId = f.sellerId;
    if (f.leadId) {
      where.leadId = f.leadId;
      // Lead que veio de outro vendedor: o dono atual vê as visitas anteriores dele.
      if (actor.staffRole !== 'SUPER_ADMIN') {
        delete where.sellerId;
        where.AND = [{ OR: [{ sellerId: actor.id }, { lead: { sellerId: actor.id } }] }];
      }
    }
    const day = /^\d{4}-\d{2}-\d{2}$/;
    // Dias de Brasília (UTC−3).
    if (day.test(f.from ?? '') || day.test(f.to ?? '')) {
      where.visitedAt = {
        ...(day.test(f.from ?? '') ? { gte: new Date(`${f.from}T03:00:00Z`) } : {}),
        ...(day.test(f.to ?? '') ? { lt: new Date(new Date(`${f.to}T03:00:00Z`).getTime() + 86_400_000) } : {}),
      };
    }
    const q = f.q?.trim();
    if (q) {
      const digits = q.replace(/\D/g, '');
      where.OR = [
        { restaurantName: { contains: q, mode: 'insensitive' } },
        { contactName: { contains: q, mode: 'insensitive' } },
        ...(digits.length >= 4 ? [{ phone: { contains: digits } }] : []),
      ];
    }
    const rows = await this.prisma.salesVisit.findMany({ where, orderBy: { visitedAt: 'desc' }, take: 300, include: this.listInclude });
    return rows.map((v) => this.view(v));
  }

  async get(actor: AuthUser, id: string) {
    const v = await this.prisma.salesVisit.findFirst({
      where: { id, ...this.scope(actor) },
      include: {
        seller: { select: { id: true, name: true } },
        lead: { select: { id: true, restaurantName: true, contactName: true, phone: true, email: true, segment: true, city: true, status: true } },
        proposals: {
          orderBy: { createdAt: 'desc' },
          select: {
            id: true, status: true, origin: true, planName: true, billingMode: true, createdAt: true,
            charges: { orderBy: { createdAt: 'desc' }, select: { status: true, valueCents: true, paidAt: true } },
          },
        },
      },
    });
    if (!v) throw new NotFoundException('Visita não encontrada.');
    const key = phoneKey(v.phone).slice(-8);
    const [history, others] = await Promise.all([
      this.prisma.auditLog.findMany({
        where: { entity: 'sales_visit', entityId: id },
        orderBy: { createdAt: 'asc' },
        select: { action: true, createdAt: true, before: true, after: true, user: { select: { name: true } } },
      }),
      // Histórico do cliente: outras visitas ao mesmo lead ou ao mesmo WhatsApp.
      this.prisma.salesVisit.findMany({
        where: { ...this.scope(actor), id: { not: id }, OR: [...(v.leadId ? [{ leadId: v.leadId }] : []), ...(key.length === 8 ? [{ phone: { endsWith: key } }] : [])] },
        orderBy: { visitedAt: 'desc' },
        take: 20,
        select: { id: true, visitedAt: true, result: true, notes: true, seller: { select: { name: true } } },
      }),
    ]);
    return {
      ...this.view(v),
      history: history.map((h) => ({ action: h.action, at: h.createdAt, by: h.user?.name ?? null, before: h.before, after: h.after })),
      otherVisits: others,
    };
  }

  async create(actor: AuthUser, dto: VisitDto) {
    const data = await this.data(actor, dto, null);
    const v = await this.prisma.$transaction(async (tx) => {
      if (!data.leadId) await this.portfolio.assertFree(tx, actor, data.phone);
      const row = await tx.salesVisit.create({ data: { ...data, createdById: actor.id } });
      await this.audit.log({ userId: actor.id, action: 'sales.visit_create', entity: 'sales_visit', entityId: row.id, after: this.audited(row) }, tx);
      return row;
    });
    return this.get(actor, v.id);
  }

  async update(actor: AuthUser, id: string, dto: VisitDto) {
    const before = await this.prisma.salesVisit.findFirst({ where: { id, ...this.scope(actor) } });
    if (!before) throw new NotFoundException('Visita não encontrada.');
    const data = await this.data(actor, dto, before);
    await this.prisma.$transaction(async (tx) => {
      if (!data.leadId && data.phone !== before.phone) await this.portfolio.assertFree(tx, actor, data.phone);
      const after = await tx.salesVisit.update({ where: { id }, data: { ...data, updatedById: actor.id } });
      await this.audit.log({ userId: actor.id, action: 'sales.visit_update', entity: 'sales_visit', entityId: id, before: this.audited(before), after: this.audited(after) }, tx);
    });
    return this.get(actor, id);
  }

  private audited(v: { result: string; notes: string | null; returnAt: Date | null; visitedAt: Date; leadId: string | null; sellerId: string; acceptedAt: Date | null }) {
    return { result: v.result, notes: v.notes, returnAt: v.returnAt, visitedAt: v.visitedAt, leadId: v.leadId, sellerId: v.sellerId, acceptedAt: v.acceptedAt };
  }

  private async data(actor: AuthUser, dto: VisitDto, before: { sellerId: string; leadId: string | null; acceptedAt: Date | null; result: string } | null) {
    const error = visitFormError(dto);
    if (error) throw new BadRequestException(error);
    const isSuper = actor.staffRole === 'SUPER_ADMIN';
    let sellerId = before?.sellerId ?? actor.id;
    if (isSuper && dto.sellerId && dto.sellerId !== sellerId) {
      const seller = await this.prisma.user.findFirst({ where: { id: dto.sellerId, staffRole: { in: ['SELLER', 'SUPER_ADMIN'] } }, select: { id: true } });
      if (!seller) throw new BadRequestException('Vendedor não encontrado.');
      sellerId = seller.id;
    }
    let leadId = dto.leadId === undefined ? (before?.leadId ?? null) : dto.leadId;
    if (leadId) {
      // O lead tem que estar no escopo de quem registra e ser do mesmo vendedor da visita.
      const lead = await this.prisma.lead.findFirst({ where: { id: leadId, ...(isSuper ? {} : { sellerId: actor.id }) }, select: { sellerId: true } });
      if (!lead) throw new NotFoundException('Lead não encontrado ou fora da sua carteira.');
      if (lead.sellerId !== sellerId) throw new BadRequestException('Este lead é de outro vendedor.');
    } else if (before?.leadId) {
      leadId = before.leadId; // vínculo feito não se desfaz pela edição
    }
    const accepted = dto.result === 'ACCEPTED';
    return {
      sellerId,
      leadId,
      restaurantName: dto.restaurantName.trim(),
      contactName: dto.contactName.trim(),
      phone: dto.phone.replace(/\D/g, ''),
      city: dto.city?.trim() || null,
      visitedAt: new Date(dto.visitedAt),
      result: dto.result,
      notes: dto.notes?.trim() || null,
      returnAt: dto.returnAt ? new Date(dto.returnAt) : null,
      acceptedAt: accepted ? (before?.result === 'ACCEPTED' && before.acceptedAt ? before.acceptedAt : new Date()) : null,
    };
  }
}
