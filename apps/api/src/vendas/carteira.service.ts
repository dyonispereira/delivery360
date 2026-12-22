import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, type Lead } from '@prisma/client';
import {
  CONVERSION_DAYS, contactStart, DAY_MS, DEFAULT_LEAD_RULES, endOfBrazilDay, followUpError, HOUR_MS, leadDeadline, pickSeller, rankSellers, samePhoneKey,
  sellerConversionBps, sellerQualifies, situationNeedsDate, type LeadRules, type SellerScore,
} from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { backgroundJobsEnabled } from '../config/background-jobs';
import type { AuthUser } from '../access/access.types';
import type { FollowUpDto, LeadRulesDto, TransferLeadDto } from './vendas.dto';

const EVERY_MS = 5 * 60_000;

/**
 * Carteira dos vendedores: o lead é de quem cadastrou, só o admin transfere, e o lead "Em contato" que passa do prazo
 * do admin vai sozinho para o vendedor de maior conversão (regra em shared/lead-rules.ts).
 */
@Injectable()
export class CarteiraService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(CarteiraService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  onModuleInit() {
    if (!backgroundJobsEnabled()) return;
    this.timer = setInterval(() => void this.releaseExpired().catch((e: Error) => this.log.error(`Repasse de leads falhou: ${e.message}`)), EVERY_MS);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // ---------- Carteira ----------

  /**
   * O restaurante já é de outro vendedor? Compara pelo WhatsApp (lead perdido fica livre). Só o admin passa por cima.
   * Chame dentro da transação que grava: a trava evita dois vendedores cadastrarem o mesmo número ao mesmo tempo.
   */
  async assertFree(tx: Prisma.TransactionClient, actor: AuthUser, phone: string, exceptLeadId?: string) {
    if (actor.staffRole === 'SUPER_ADMIN') return;
    const key = samePhoneKey(phone);
    if (!key) return;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`lead:${key}`}))`;
    const same = await tx.lead.findMany({
      where: { phone: { endsWith: key.slice(2) }, sellerId: { not: actor.id }, status: { not: 'LOST' }, ...(exceptLeadId ? { id: { not: exceptLeadId } } : {}) },
      select: { phone: true },
    });
    if (same.some((l) => samePhoneKey(l.phone) === key)) {
      throw new ConflictException('Este WhatsApp já está na carteira de outro vendedor. Só o admin pode transferir o cliente.');
    }
  }

  /** Transferência pelo admin. */
  async transfer(actor: AuthUser, id: string, dto: TransferLeadDto) {
    const [lead, to] = await Promise.all([
      this.prisma.lead.findUnique({ where: { id } }),
      this.prisma.user.findFirst({ where: { id: dto.sellerId, active: true, staffRole: { in: ['SELLER', 'SUPER_ADMIN'] } }, select: { id: true } }),
    ]);
    if (!lead) throw new NotFoundException('Lead não encontrado.');
    if (!to) throw new BadRequestException('Escolha um vendedor ativo.');
    if (lead.status === 'WON') throw new BadRequestException('Venda fechada não muda de vendedor.');
    if (lead.sellerId === to.id) throw new BadRequestException('O lead já está com este vendedor.');
    if (!(await this.move(lead, to.id, 'TRANSFER', actor.id, dto.note?.trim() || null))) {
      throw new ConflictException('Este lead acabou de mudar. Recarregue e confira antes de transferir.');
    }
    return { ok: true };
  }

  /** Troca o dono do lead, só se ele continuar como foi lido. A proposta ainda não assinada vai junto. */
  private move(lead: Lead, toId: string, kind: 'TRANSFER' | 'AUTO_TRANSFER', userId: string | null, note: string | null, now = new Date()) {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.lead.updateMany({
        where: { id: lead.id, sellerId: lead.sellerId, status: lead.status, contactSince: lead.contactSince, contactUntil: lead.contactUntil },
        data: {
          sellerId: toId, transferredAt: now, contactSituation: null, contactUntil: null,
          contactSince: lead.status === 'CONTACT' ? now : null,
          ...(lead.status === 'LOST' ? { status: 'NEW' as const, lostReason: null } : {}),
        },
      });
      if (!count) return false;
      await tx.proposal.updateMany({ where: { leadId: lead.id, status: { in: ['DRAFT', 'SENT', 'SIGNING'] } }, data: { sellerId: toId } });
      await tx.leadEvent.create({ data: { leadId: lead.id, kind, userId, note, fromSellerId: lead.sellerId, toSellerId: toId, createdAt: now } });
      await this.audit.log({
        userId, action: kind === 'TRANSFER' ? 'sales.lead_transfer' : 'sales.lead_auto_transfer', entity: 'lead', entityId: lead.id,
        before: { sellerId: lead.sellerId }, after: { sellerId: toId, note },
      }, tx);
      return true;
    });
  }

  // ---------- Acompanhamento ----------

  /** Registra o que aconteceu no contato. Lead novo ou perdido passa para "Em contato"; com proposta, continua como está. */
  async followUp(actor: AuthUser, lead: Lead, dto: FollowUpDto) {
    const error = followUpError(dto);
    if (error) throw new BadRequestException(error);
    if (lead.status === 'WON') throw new BadRequestException('Este lead já fechou.');
    const now = new Date();
    const until = situationNeedsDate(dto.situation) ? endOfBrazilDay(dto.until!) : null;
    const enters = lead.status === 'NEW' || lead.status === 'LOST';
    const since = enters ? contactStart(lead, await this.rules(), now) : lead.contactSince;
    await this.prisma.$transaction(async (tx) => {
      if (lead.status === 'LOST') await this.assertFree(tx, actor, lead.phone, lead.id);
      const { count } = await tx.lead.updateMany({
        where: { id: lead.id, sellerId: lead.sellerId, status: lead.status },
        data: { ...(enters ? { status: 'CONTACT', lostReason: null, contactSince: since } : {}), contactSituation: dto.situation, contactUntil: until, lastFollowUpAt: now },
      });
      if (!count) throw new ConflictException('Este lead acabou de mudar. Recarregue a página.');
      await tx.leadEvent.create({ data: { leadId: lead.id, kind: 'FOLLOW_UP', userId: actor.id, situation: dto.situation, until, note: dto.note?.trim() || null, createdAt: now } });
    });
  }

  /** Histórico do lead com os nomes. */
  async history(leadId: string) {
    const events = await this.prisma.leadEvent.findMany({ where: { leadId }, orderBy: { createdAt: 'desc' }, take: 100 });
    const name = await this.names(events);
    return events.map((e) => ({
      id: e.id, kind: e.kind, at: e.createdAt, situation: e.situation, until: e.until, note: e.note,
      by: name(e.userId), from: name(e.fromSellerId), to: name(e.toSellerId),
    }));
  }

  private async names(events: { userId: string | null; fromSellerId: string | null; toSellerId: string | null }[]) {
    const ids = [...new Set(events.flatMap((e) => [e.userId, e.fromSellerId, e.toSellerId]).filter((v): v is string => !!v))];
    const users = ids.length ? await this.prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
    return (id: string | null) => users.find((u) => u.id === id)?.name ?? null;
  }

  // ---------- Prazo e repasse ----------

  async rules(): Promise<LeadRules> {
    const s = await this.prisma.salesSettings.findUnique({ where: { id: 'default' } });
    if (!s) return DEFAULT_LEAD_RULES;
    return { contactHours: s.leadContactHours, waitMaxDays: s.leadWaitMaxDays, minDecided: s.leadMinDecided, maxOpen: s.leadMaxOpen, since: s.leadRuleSince };
  }

  /** O prazo dos leads parados conta do momento em que o repasse é ligado; mudar o prazo depois não recomeça. */
  private nextRules(before: LeadRules, dto: LeadRulesDto, now: Date): LeadRules {
    const contactHours = dto.contactHours ?? null;
    return {
      contactHours, waitMaxDays: dto.waitMaxDays, minDecided: dto.minDecided, maxOpen: dto.maxOpen,
      since: contactHours ? (before.contactHours && before.since ? before.since : now) : null,
    };
  }

  async setRules(actor: AuthUser, dto: LeadRulesDto) {
    const before = await this.rules();
    const after = this.nextRules(before, dto, new Date());
    const data = { leadContactHours: after.contactHours, leadWaitMaxDays: after.waitMaxDays, leadMinDecided: after.minDecided, leadMaxOpen: after.maxOpen, leadRuleSince: after.since };
    await this.prisma.salesSettings.upsert({ where: { id: 'default' }, update: data, create: { id: 'default', ...data } });
    await this.audit.log({ userId: actor.id, action: 'sales.lead_rules', entity: 'sales_settings', entityId: 'default', before, after });
    return this.panel();
  }

  /** Quantos leads já estariam vencidos com esta regra (a tela confirma antes de salvar). */
  async preview(dto: LeadRulesDto) {
    const now = new Date();
    return { expired: (await this.expired(this.nextRules(await this.rules(), dto, now), now)).length };
  }

  /** Leads "Em contato" de vendedores com o prazo vencido. Contrato assinado (falta pagar) não entra; lead do admin também não. */
  private async expired(rules: LeadRules, now: Date) {
    if (!rules.contactHours) return [];
    const leads = await this.prisma.lead.findMany({
      where: {
        status: 'CONTACT', contactSince: { lte: new Date(now.getTime() - rules.contactHours * HOUR_MS) }, seller: { staffRole: 'SELLER' },
        proposals: { none: { status: { in: ['SIGNED', 'PAID'] } } },
      },
      include: { events: { where: { kind: 'AUTO_TRANSFER' }, select: { fromSellerId: true } }, seller: { select: { name: true } } },
    });
    return leads
      .map((l) => ({ ...l, deadline: leadDeadline(l, rules)! }))
      .filter((l) => l.deadline <= now)
      .sort((a, b) => a.deadline.getTime() - b.deadline.getTime());
  }

  /** Vendedores ativos com a conversão dos últimos 90 dias. */
  private async scores(now: Date): Promise<SellerScore[]> {
    const from = new Date(now.getTime() - CONVERSION_DAYS * DAY_MS);
    const [sellers, done, expired, open] = await Promise.all([
      this.prisma.user.findMany({ where: { staffRole: 'SELLER', active: true }, select: { id: true, name: true } }),
      this.prisma.lead.groupBy({ by: ['sellerId', 'status'], where: { createdAt: { gte: from }, status: { in: ['WON', 'LOST'] } }, _count: true }),
      this.prisma.leadEvent.groupBy({ by: ['fromSellerId'], where: { kind: 'AUTO_TRANSFER', createdAt: { gte: from } }, _count: true }),
      this.prisma.lead.groupBy({ by: ['sellerId'], where: { status: 'CONTACT' }, _count: true }),
    ]);
    const count = (id: string, status: string) => done.find((d) => d.sellerId === id && d.status === status)?._count ?? 0;
    return sellers.map((s) => ({
      ...s, won: count(s.id, 'WON'), lost: count(s.id, 'LOST'),
      expired: expired.find((e) => e.fromSellerId === s.id)?._count ?? 0,
      open: open.find((o) => o.sellerId === s.id)?._count ?? 0,
    }));
  }

  /** Repassa os leads vencidos. Sem ninguém disponível, o lead fica onde está e aparece para o admin. */
  async releaseExpired(now = new Date()): Promise<{ moved: number; waiting: number }> {
    const result = { moved: 0, waiting: 0 };
    if (this.running) return result;
    this.running = true;
    try {
      const rules = await this.rules();
      const leads = await this.expired(rules, now);
      if (!leads.length) return result;
      const scores = await this.scores(now);
      for (const { events, seller: _seller, deadline: _deadline, ...lead } of leads) {
        const to = pickSeller(scores, new Set([lead.sellerId, ...events.map((e) => e.fromSellerId!)]), rules);
        if (!to) {
          result.waiting++;
          continue;
        }
        if (!(await this.move(lead, to.id, 'AUTO_TRANSFER', null, null, now))) continue;
        result.moved++;
        to.open++;
        const from = scores.find((s) => s.id === lead.sellerId);
        if (from) from.open--;
      }
      if (result.moved) this.log.log(`Leads repassados por prazo: ${result.moved}.`);
      return result;
    } finally {
      this.running = false;
    }
  }

  /** Tela do admin: regra, quem recebe primeiro, vencidos sem destino e últimas trocas. */
  async panel() {
    const now = new Date();
    const rules = await this.rules();
    const [scores, expired, events] = await Promise.all([
      this.scores(now),
      this.expired(rules, now),
      this.prisma.leadEvent.findMany({
        where: { kind: { in: ['TRANSFER', 'AUTO_TRANSFER'] } }, orderBy: { createdAt: 'desc' }, take: 20,
        include: { lead: { select: { id: true, restaurantName: true } } },
      }),
    ]);
    const name = await this.names(events);
    return {
      rules,
      ranking: rankSellers(scores, rules).map((s) => ({
        ...s, conversionBps: sellerConversionBps(s), qualifies: sellerQualifies(s, rules), full: !!rules.maxOpen && s.open >= rules.maxOpen,
      })),
      expired: expired.map((l) => ({ id: l.id, restaurantName: l.restaurantName, seller: l.seller.name, deadline: l.deadline })),
      transfers: events.map((e) => ({ id: e.id, at: e.createdAt, auto: e.kind === 'AUTO_TRANSFER', leadId: e.lead.id, restaurantName: e.lead.restaurantName, from: name(e.fromSellerId), to: name(e.toSellerId), note: e.note })),
    };
  }
}
