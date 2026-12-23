import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { WhatsappService } from './whatsapp.service';
import { applyConsent, PROMO_SOURCES } from '../cardapio/customer-consent';
import { promotionAllowed } from '@delivery360/shared';
import { publicWebUrl, whatsappNumber } from './order-messages';
import { SHARED_BLOCKED_NOTE, sharedBlocks } from './shared-connection';
import {
  AUTOMATIONS,
  DAILY_LIMIT,
  DEFAULT_DAYS,
  DEFAULT_MESSAGES,
  birthdayToday,
  brtParts,
  dedupeKey,
  inAudience,
  nextGapMs,
  optOutToken,
  readOptOutToken,
  renderMessage,
  winbackDue,
  withOptOut,
  withinSendingHours,
  type Audience,
  type AutomationKind,
} from './marketing-rules';
import { backgroundJobsEnabled } from '../config/background-jobs';

const DAY = 86_400_000;
/**
 * Mensagem automática que ficou na fila mais de 3 dias não sai mais. Campanha grande leva vários dias (250 por dia):
 * só perde a vez se a loja passou 3 dias sem mandar nada (WhatsApp fora do ar).
 */
const STALE_MS = 3 * DAY;
/** Automações conferidas a cada 10 minutos. */
const AUTOMATION_EVERY_MS = 10 * 60_000;

export interface CampaignInput {
  name: string;
  message: string;
  audience: Audience;
  days?: number;
  couponCode?: string | null;
}
export interface AutomationInput {
  enabled: boolean;
  message: string;
  couponCode?: string | null;
  days?: number;
  delayMinutes?: number;
}

/**
 * WhatsApp marketing pelo número da própria loja: campanhas para a base e mensagens automáticas
 * (cliente sumido, aniversário e pedido de avaliação). Tudo passa por uma fila que manda devagar.
 */
@Injectable()
export class MarketingService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(MarketingService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private lastAutomation = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly whatsapp: WhatsappService,
  ) {}

  onModuleInit() {
    if (!backgroundJobsEnabled() || !this.whatsapp.provider) return;
    this.timer = setInterval(() => void this.tick().catch((e) => this.log.error(e)), 15_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private secret() {
    return process.env.JWT_SECRET ?? 'restora360';
  }

  /** Link "não quero mais receber" do cliente. */
  optOutUrl(customerId: string) {
    const web = publicWebUrl();
    return web ? `${web}/sair/${optOutToken(customerId, this.secret())}` : null;
  }

  // ---------- Cupom ----------

  private async checkCoupon(tenantId: string, code?: string | null) {
    const c = code?.trim().toUpperCase() || null;
    if (!c) return null;
    const coupon = await this.prisma.coupon.findFirst({ where: { tenantId, code: c, fundedBy: 'RESTAURANT', active: true } });
    if (!coupon) throw new BadRequestException(`O cupom ${c} não existe ou está desligado. Crie em Cardápio > Cupons.`);
    if (coupon.endsAt && coupon.endsAt < new Date()) throw new BadRequestException(`O cupom ${c} já venceu.`);
    if (coupon.maxUses != null) {
      const used = await this.prisma.order.count({ where: { tenantId, couponId: coupon.id, status: { not: 'CANCELLED' } } });
      if (used >= coupon.maxUses) throw new BadRequestException(`O cupom ${c} já foi todo usado. Aumente o limite ou escolha outro.`);
    }
    return c;
  }

  // ---------- Campanhas ----------

  private async storeInfo(tenantId: string) {
    const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { displayName: true, slug: true } });
    const web = publicWebUrl();
    return { name: store?.displayName ?? 'loja', link: web && store ? `${web}/loja/${store.slug}` : null };
  }

  /** Clientes que autorizaram ofertas (e não saíram da lista), com último pedido e quantos pedidos. */
  private async customerStats(tenantId: string) {
    const customers = await this.prisma.customer.findMany({
      where: { tenantId, marketingOptOut: false, marketingConsent: 'GRANTED' },
      select: { id: true, name: true, phone: true, birthDay: true, birthMonth: true, marketingConsentAt: true },
    });
    const stats = await this.prisma.order.groupBy({
      by: ['customerId'],
      where: { tenantId, status: { notIn: ['CANCELLED', 'AWAITING_PAYMENT'] } },
      _max: { createdAt: true },
      _count: { _all: true },
    });
    const byId = new Map(stats.map((s) => [s.customerId, { lastOrderAt: s._max.createdAt, orders: s._count._all }]));
    return customers.map((c) => ({ ...c, consentAt: c.marketingConsentAt, ...(byId.get(c.id) ?? { lastOrderAt: null, orders: 0 }) }));
  }

  private async audienceOf(tenantId: string, audience: Audience, days: number, now = new Date()) {
    return (await this.customerStats(tenantId)).filter((c) => whatsappNumber(c.phone) && inAudience(c, audience, days, now));
  }

  async listCampaigns(tenantId: string) {
    const [campaigns, counts] = await Promise.all([
      this.prisma.whatsappCampaign.findMany({ where: { tenantId }, orderBy: { createdAt: 'desc' }, take: 50 }),
      this.prisma.whatsappOutbox.groupBy({ by: ['campaignId', 'status'], where: { tenantId, campaignId: { not: null } }, _count: { _all: true } }),
    ]);
    const tally = (id: string, status: string) => counts.find((c) => c.campaignId === id && c.status === status)?._count._all ?? 0;
    return campaigns.map((c) => ({
      ...c,
      sent: tally(c.id, 'SENT'),
      failed: tally(c.id, 'FAILED'),
      pending: tally(c.id, 'PENDING') + tally(c.id, 'SENDING'),
      skipped: tally(c.id, 'SKIPPED'),
    }));
  }

  /** Resumo para o painel: quantos clientes autorizaram ofertas, recusaram ou ainda não escolheram. */
  async consentSummary(tenantId: string, now = new Date()) {
    // Sem os clientes internos (balcão, salão, totem e pedidos de app sem telefone).
    const real = { tenantId, NOT: [{ phone: { in: ['balcao', 'salao', 'totem'] } }, { phone: { contains: '-' } }] };
    const [granted, revoked, unknown, birthdays, invite] = await Promise.all([
      this.prisma.customer.count({ where: { ...real, marketingConsent: 'GRANTED', marketingOptOut: false } }),
      this.prisma.customer.count({ where: { ...real, OR: [{ marketingConsent: 'REVOKED' }, { marketingOptOut: true }] } }),
      this.prisma.customer.count({ where: { ...real, marketingConsent: null, marketingOptOut: false } }),
      this.prisma.customer.count({ where: { ...real, marketingConsent: 'GRANTED', marketingOptOut: false, birthMonth: brtParts(now).month } }),
      this.prisma.customer.count({ where: { ...real, marketingConsent: 'GRANTED', marketingConsentSource: 'CONVITE' } }),
    ]);
    return { granted, revoked, unknown, birthdaysThisMonth: birthdays, fromInvite: invite };
  }

  /** Quantos clientes recebem e como fica a mensagem para o primeiro. */
  async preview(tenantId: string, input: Pick<CampaignInput, 'message' | 'audience' | 'days' | 'couponCode'>) {
    const people = await this.audienceOf(tenantId, input.audience, input.days ?? 30);
    const store = await this.storeInfo(tenantId);
    const sample = renderMessage(input.message, { nome: people[0]?.name ?? 'Maria', loja: store.name, link: store.link, cupom: input.couponCode?.trim().toUpperCase() || null });
    return {
      count: people.length,
      sample: withOptOut(sample, publicWebUrl() ? `${publicWebUrl()}/sair/...` : null),
      /** Com o ritmo seguro (20 a 40 s cada), quanto tempo leva para sair tudo. */
      minutes: Math.ceil((people.length * 30) / 60),
      dailyLimit: DAILY_LIMIT,
    };
  }

  async createCampaign(tenantId: string, userId: string, input: CampaignInput) {
    const couponCode = await this.checkCoupon(tenantId, input.couponCode);
    const c = await this.prisma.whatsappCampaign.create({
      data: { tenantId, name: input.name.trim(), message: input.message.trim(), audience: input.audience, days: input.days ?? 30, couponCode, createdById: userId },
    });
    await this.audit.log({ tenantId, userId, action: 'whatsapp.campaign.create', entity: 'whatsapp_campaign', entityId: c.id });
    return c;
  }

  private async draft(tenantId: string, id: string) {
    const c = await this.prisma.whatsappCampaign.findFirst({ where: { id, tenantId } });
    if (!c) throw new NotFoundException('Campanha não encontrada.');
    return c;
  }

  async updateCampaign(tenantId: string, id: string, input: Partial<CampaignInput>) {
    const c = await this.draft(tenantId, id);
    if (c.status !== 'DRAFT') throw new BadRequestException('Esta campanha já foi enviada. Crie outra.');
    const couponCode = input.couponCode !== undefined ? await this.checkCoupon(tenantId, input.couponCode) : undefined;
    return this.prisma.whatsappCampaign.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.message !== undefined ? { message: input.message.trim() } : {}),
        ...(input.audience !== undefined ? { audience: input.audience } : {}),
        ...(input.days !== undefined ? { days: input.days } : {}),
        ...(couponCode !== undefined ? { couponCode } : {}),
      },
    });
  }

  async deleteCampaign(tenantId: string, id: string) {
    const c = await this.draft(tenantId, id);
    if (c.status === 'SENDING') throw new BadRequestException('Pare a campanha antes de apagar.');
    await this.prisma.whatsappCampaign.delete({ where: { id } });
    return { deleted: true };
  }

  /** Põe a campanha na fila: uma mensagem por cliente do público. */
  async sendCampaign(tenantId: string, userId: string, id: string) {
    const c = await this.draft(tenantId, id);
    if (c.status !== 'DRAFT') throw new BadRequestException('Esta campanha já foi enviada.');
    const account = await this.prisma.whatsappAccount.findUnique({ where: { tenantId } });
    if (account?.status !== 'CONNECTED') throw new BadRequestException('Conecte o WhatsApp da loja primeiro (Loja online > Dados da loja).');
    await this.checkCoupon(tenantId, c.couponCode);
    const people = await this.audienceOf(tenantId, c.audience as Audience, c.days);
    if (!people.length) throw new BadRequestException('Nenhum cliente neste público. Escolha outro público.');
    const store = await this.storeInfo(tenantId);
    const rows = people.map((p) => ({
      tenantId,
      customerId: p.id,
      phone: whatsappNumber(p.phone)!,
      text: withOptOut(renderMessage(c.message, { nome: p.name, loja: store.name, link: store.link, cupom: c.couponCode }), this.optOutUrl(p.id)),
      source: 'CAMPAIGN',
      campaignId: c.id,
      dedupeKey: dedupeKey.campaign(c.id, p.id),
    }));
    await this.prisma.$transaction([
      this.prisma.whatsappOutbox.createMany({ data: rows, skipDuplicates: true }),
      this.prisma.whatsappCampaign.update({ where: { id: c.id }, data: { status: 'SENDING', total: rows.length, queuedAt: new Date() } }),
    ]);
    await this.audit.log({ tenantId, userId, action: 'whatsapp.campaign.send', entity: 'whatsapp_campaign', entityId: c.id, after: { total: rows.length } });
    return (await this.listCampaigns(tenantId)).find((x) => x.id === c.id);
  }

  /** Para a campanha: o que ainda não saiu fica de fora. */
  async cancelCampaign(tenantId: string, id: string) {
    const c = await this.draft(tenantId, id);
    if (c.status !== 'SENDING') throw new BadRequestException('Esta campanha não está enviando.');
    await this.prisma.$transaction([
      this.prisma.whatsappOutbox.updateMany({ where: { campaignId: id, status: 'PENDING' }, data: { status: 'SKIPPED', error: 'Campanha parada' } }),
      this.prisma.whatsappCampaign.update({ where: { id }, data: { status: 'CANCELLED' } }),
    ]);
    return (await this.listCampaigns(tenantId)).find((x) => x.id === id);
  }

  // ---------- Automações ----------

  async automations(tenantId: string) {
    const saved = await this.prisma.whatsappAutomation.findMany({ where: { tenantId } });
    const since = new Date(Date.now() - 30 * DAY);
    const sent = await this.prisma.whatsappOutbox.groupBy({ by: ['source'], where: { tenantId, status: 'SENT', sentAt: { gte: since } }, _count: { _all: true } });
    return AUTOMATIONS.map((kind) => {
      const a = saved.find((s) => s.kind === kind);
      return {
        kind,
        enabled: a?.enabled ?? false,
        message: a?.message ?? DEFAULT_MESSAGES[kind],
        couponCode: a?.couponCode ?? null,
        days: a?.days ?? DEFAULT_DAYS[kind] ?? 30,
        delayMinutes: a?.delayMinutes ?? 60,
        sent30d: sent.find((s) => s.source === kind)?._count._all ?? 0,
      };
    });
  }

  async saveAutomation(tenantId: string, userId: string, kind: AutomationKind, input: AutomationInput) {
    const couponCode = await this.checkCoupon(tenantId, input.couponCode);
    if (input.enabled && (kind === 'WINBACK' || kind === 'BIRTHDAY') && /\{cupom\}/i.test(input.message) && !couponCode) {
      throw new BadRequestException('A mensagem usa {cupom}: escolha o cupom ou tire {cupom} do texto.');
    }
    const data = {
      enabled: input.enabled,
      message: input.message.trim(),
      couponCode,
      days: input.days ?? DEFAULT_DAYS[kind] ?? 30,
      delayMinutes: input.delayMinutes ?? 60,
    };
    await this.prisma.whatsappAutomation.upsert({ where: { tenantId_kind: { tenantId, kind } }, create: { tenantId, kind, ...data }, update: data });
    await this.audit.log({ tenantId, userId, action: 'whatsapp.automation.save', entity: 'whatsapp_automation', entityId: kind, after: data });
    return (await this.automations(tenantId)).find((a) => a.kind === kind);
  }

  /** A loja pergunta o aniversário no carrinho só com a mensagem de aniversário ligada. */
  async asksBirthday(tenantId: string) {
    const a = await this.prisma.whatsappAutomation.findUnique({ where: { tenantId_kind: { tenantId, kind: 'BIRTHDAY' } }, select: { enabled: true } });
    return !!a?.enabled;
  }

  /** Cria na fila as mensagens automáticas que venceram agora. */
  async enqueueAutomations(now = new Date()) {
    const autos = await this.prisma.whatsappAutomation.findMany({
      where: { enabled: true, tenant: { status: 'ACTIVE', whatsappAccount: { status: 'CONNECTED' } } },
    });
    let queued = 0;
    for (const a of autos) {
      // Cupom venceu, foi desligado ou acabou: a mensagem que promete o cupom não sai.
      if (a.kind !== 'FEEDBACK' && a.couponCode && /\{cupom\}/i.test(a.message)) {
        const ok = await this.checkCoupon(a.tenantId, a.couponCode).then(() => true, () => false);
        if (!ok) continue;
      }
      const store = await this.storeInfo(a.tenantId);
      const rows: Prisma.WhatsappOutboxCreateManyInput[] = [];
      const push = (customer: { id: string; name: string; phone: string }, key: string, link: string | null) => {
        const phone = whatsappNumber(customer.phone);
        if (!phone) return;
        const text = renderMessage(a.message, { nome: customer.name, loja: store.name, link, cupom: a.couponCode });
        rows.push({ tenantId: a.tenantId, customerId: customer.id, phone, text: withOptOut(text, this.optOutUrl(customer.id)), source: a.kind, dedupeKey: key });
      };
      if (a.kind === 'WINBACK' || a.kind === 'BIRTHDAY') {
        const people = await this.customerStats(a.tenantId);
        if (a.kind === 'WINBACK') {
          const due = people.filter((p) => winbackDue(p.lastOrderAt, a.days, now));
          const last = due.length
            ? await this.prisma.order.findMany({
                where: { tenantId: a.tenantId, customerId: { in: due.map((d) => d.id) }, status: { notIn: ['CANCELLED', 'AWAITING_PAYMENT'] } },
                orderBy: { createdAt: 'desc' },
                distinct: ['customerId'],
                select: { id: true, customerId: true },
              })
            : [];
          for (const p of due) {
            const lastId = last.find((l) => l.customerId === p.id)?.id;
            if (lastId) push(p, dedupeKey.winback(p.id, lastId), store.link);
          }
        } else {
          // Vale também para quem se cadastrou pelo convite e ainda não pediu (já autorizou ofertas).
          for (const p of people.filter((x) => birthdayToday(x.birthDay, x.birthMonth, now))) {
            push(p, dedupeKey.birthday(p.id, brtParts(now).year), store.link);
          }
        }
      } else {
        // Avaliação: pedido da loja própria entregue/retirado há mais de X minutos (até 24 h), ainda sem nota.
        const done = await this.prisma.orderStatusHistory.findMany({
          where: {
            status: 'COMPLETED',
            createdAt: { gte: new Date(now.getTime() - DAY), lte: new Date(now.getTime() - a.delayMinutes * 60_000) },
            order: { tenantId: a.tenantId, channel: 'LOJA', type: { in: ['DELIVERY', 'PICKUP'] }, ratedAt: null, customer: { marketingOptOut: false } },
          },
          select: { order: { select: { id: true, trackingCode: true, customer: { select: { id: true, name: true, phone: true } } } } },
        });
        const web = publicWebUrl();
        for (const d of done) push(d.order.customer, dedupeKey.feedback(d.order.id), web ? `${web}/pedido/${d.order.trackingCode}` : null);
      }
      if (rows.length) queued += (await this.prisma.whatsappOutbox.createMany({ data: rows, skipDuplicates: true })).count;
    }
    return queued;
  }

  // ---------- Envio ----------

  /** Uma rodada: confere as automações e manda no máximo uma mensagem por loja (no ritmo seguro). */
  async tick(now = new Date()) {
    if (this.running) return 0;
    this.running = true;
    try {
      if (now.getTime() - this.lastAutomation >= AUTOMATION_EVERY_MS) {
        this.lastAutomation = now.getTime();
        await this.enqueueAutomations(now);
      }
      return await this.sendDue(now);
    } finally {
      this.running = false;
    }
  }

  async sendDue(now = new Date(), random = Math.random) {
    const provider = this.whatsapp.provider;
    if (!provider || !withinSendingHours(now)) return 0;
    // Fila velha não sai mais (o cliente receberia fora de hora).
    const stale = new Date(now.getTime() - STALE_MS);
    await this.prisma.whatsappOutbox.updateMany({
      where: {
        status: 'PENDING',
        createdAt: { lt: stale },
        OR: [{ campaignId: null }, { tenant: { whatsappOutbox: { none: { status: 'SENT', sentAt: { gte: stale } } } } }],
      },
      data: { status: 'SKIPPED', error: 'Ficou na fila mais de 3 dias' },
    });
    // Campanha sem mais nada na fila (fila velha, cliente que saiu da lista pelo link) termina.
    await this.prisma.whatsappCampaign.updateMany({
      where: { status: 'SENDING', messages: { none: { status: { in: ['PENDING', 'SENDING'] } } } },
      data: { status: 'DONE' },
    });
    const accounts = await this.prisma.whatsappAccount.findMany({
      where: {
        status: 'CONNECTED',
        OR: [{ marketingNextAt: null }, { marketingNextAt: { lte: now } }],
        tenant: { status: 'ACTIVE', whatsappOutbox: { some: { status: 'PENDING' } } },
      },
      take: 50,
    });
    const { year, month, day } = brtParts(now);
    const startOfDay = new Date(Date.UTC(year, month - 1, day, 3));
    let sent = 0;
    for (const account of accounts) {
      const today = await this.prisma.whatsappOutbox.count({ where: { tenantId: account.tenantId, status: 'SENT', sentAt: { gte: startOfDay } } });
      if (today >= DAILY_LIMIT) continue;
      // Mensagem automática (aniversário, avaliação) tem dia certo: passa na frente da campanha, que pode levar dias.
      const pick = (campaignId: null | { not: null }) =>
        this.prisma.whatsappOutbox.findFirst({
          where: { tenantId: account.tenantId, status: 'PENDING', campaignId },
          orderBy: { createdAt: 'asc' },
          include: { customer: { select: { marketingOptOut: true, marketingConsent: true } }, campaign: { select: { couponCode: true, message: true } } },
        });
      const next = (await pick(null)) ?? (await pick({ not: null }));
      if (!next) continue;
      // O cupom da campanha venceu ou acabou no meio do envio: o resto não sai prometendo o que não vale mais.
      if (next.campaign?.couponCode && /\{cupom\}/i.test(next.campaign.message)) {
        const problem = await this.checkCoupon(account.tenantId, next.campaign.couponCode).then(() => null, (e) => (e instanceof BadRequestException ? e.message : null));
        if (problem) {
          await this.prisma.whatsappOutbox.updateMany({ where: { campaignId: next.campaignId, status: 'PENDING' }, data: { status: 'SKIPPED', error: problem } });
          await this.finishCampaign(next.campaignId!);
          continue;
        }
      }
      const claimed = await this.prisma.whatsappOutbox.updateMany({ where: { id: next.id, status: 'PENDING' }, data: { status: 'SENDING' } });
      if (!claimed.count) continue;
      if (next.customer.marketingOptOut) {
        await this.prisma.whatsappOutbox.update({ where: { id: next.id }, data: { status: 'SKIPPED', error: 'Cliente saiu da lista' } });
        if (next.campaignId) await this.finishCampaign(next.campaignId);
        continue;
      }
      // Oferta (campanha, aniversário, cliente sumido): confere a autorização de novo na hora de mandar.
      if ((PROMO_SOURCES as readonly string[]).includes(next.source) && !promotionAllowed(next.customer)) {
        await this.prisma.whatsappOutbox.update({ where: { id: next.id }, data: { status: 'SKIPPED', error: 'Cliente não autorizou ofertas' } });
        if (next.campaignId) await this.finishCampaign(next.campaignId);
        continue;
      }
      // WhatsApp emprestado de outra loja: oferta não sai para fora dos números de teste.
      if (await sharedBlocks(this.prisma, account, whatsappNumber(next.phone) ?? next.phone)) {
        await this.prisma.whatsappOutbox.update({ where: { id: next.id }, data: { status: 'SKIPPED', error: SHARED_BLOCKED_NOTE } });
        if (next.campaignId) await this.finishCampaign(next.campaignId);
        continue;
      }
      try {
        await provider.sendText(account.instanceName, next.phone, next.text);
        await this.prisma.whatsappOutbox.update({ where: { id: next.id }, data: { status: 'SENT', sentAt: now } });
        sent++;
      } catch (e) {
        await this.prisma.whatsappOutbox.update({ where: { id: next.id }, data: { status: 'FAILED', error: (e as Error).message.slice(0, 200) } });
        const state = await provider.state(account.instanceName).catch(() => 'open' as const);
        if (state !== 'open') await this.prisma.whatsappAccount.update({ where: { id: account.id }, data: { status: 'DISCONNECTED' } });
      }
      await this.prisma.whatsappAccount.update({ where: { id: account.id }, data: { marketingNextAt: new Date(now.getTime() + nextGapMs(random)) } });
      if (next.campaignId) await this.finishCampaign(next.campaignId);
    }
    return sent;
  }

  private async finishCampaign(id: string) {
    const left = await this.prisma.whatsappOutbox.count({ where: { campaignId: id, status: { in: ['PENDING', 'SENDING'] } } });
    if (!left) await this.prisma.whatsappCampaign.updateMany({ where: { id, status: 'SENDING' }, data: { status: 'DONE' } });
  }

  // ---------- Sair da lista ----------

  async optOutInfo(token: string) {
    const id = readOptOutToken(token, this.secret());
    const c = id ? await this.prisma.customer.findUnique({ where: { id }, select: { marketingOptOut: true, tenant: { select: { store: { select: { displayName: true } } } } } }) : null;
    if (!c) throw new NotFoundException('Link inválido.');
    return { store: c.tenant.store?.displayName ?? 'loja', optedOut: c.marketingOptOut };
  }

  async setOptOut(token: string, optOut: boolean) {
    const id = readOptOutToken(token, this.secret());
    if (!id) throw new NotFoundException('Link inválido.');
    await this.prisma.$transaction(async (tx) => {
      const c = await tx.customer.findUnique({ where: { id }, select: { id: true, tenantId: true, marketingConsent: true } });
      if (!c) throw new NotFoundException('Link inválido.');
      // Voltar a receber pelo link é a ação explícita do cliente: autoriza de novo.
      await applyConsent(tx, c, !optOut, 'LINK_SAIR');
      await tx.customer.update({ where: { id }, data: { marketingOptOut: optOut } });
      if (optOut) await tx.whatsappOutbox.updateMany({ where: { customerId: id, status: 'PENDING' }, data: { status: 'SKIPPED', error: 'Cliente saiu da lista' } });
    });
    return this.optOutInfo(token);
  }
}
