import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type AdCampaign } from '@prisma/client';
import { AuditService } from '../core/audit.service';
import { brtParts, brtRange, daysBetween } from '../gestao/indicators';
import { PrismaService } from '../prisma/prisma.service';
import type { AuthUser } from '../access/access.types';
import { whatsappNumber } from '../whatsapp/order-messages';
import { parseCsv, report, slugUtm } from './attribution';
import { MetaAdsClient, META_API_VERSION_DEFAULT, MetaAdsError, normalizeAdAccountId } from './meta-ads';
import type { AdCampaignDto, AdMetricRowDto } from './trafego.dto';

/** Pedidos que não contam como venda (igual aos indicadores). */
const NOT_SALE = ['CANCELLED', 'AWAITING_PAYMENT'] as const;

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const dbDate = (s: string | null | undefined) => (s ? new Date(`${s}T00:00:00Z`) : null);

/** Cliente da Meta (null sem META_ADS_ACCESS_TOKEN). */
export function metaClient() {
  const token = process.env.META_ADS_ACCESS_TOKEN;
  return token ? new MetaAdsClient(token, process.env.META_API_VERSION || META_API_VERSION_DEFAULT) : null;
}

/** Primeiro e último dia do mês (AAAA-MM). */
export function monthRange(month: string) {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
}

/**
 * Tráfego pago: a equipe Restora360 cadastra as campanhas e lança os números do anúncio;
 * o restaurante vê o resultado cruzado com os pedidos reais (link com utm_campaign ou cupom).
 */
@Injectable()
export class TrafegoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Super admin vê todos; gestor de conta só a carteira dele. */
  async assertCanManage(actor: AuthUser, tenantId: string) {
    const where: Prisma.TenantWhereInput = actor.staffRole === 'SUPER_ADMIN' ? { id: tenantId } : { id: tenantId, accountManagers: { some: { userId: actor.id } } };
    const t = await this.prisma.tenant.findFirst({ where, select: { id: true, name: true, store: { select: { slug: true } }, whatsappAccount: { select: { phone: true, status: true } } } });
    if (!t) throw new NotFoundException('Restaurante não encontrado.');
    return t;
  }

  private async campaignFor(actor: AuthUser, id: string) {
    const c = await this.prisma.adCampaign.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Campanha não encontrada.');
    await this.assertCanManage(actor, c.tenantId);
    return c;
  }

  // ---------- Equipe Restora360 ----------

  async list(actor: AuthUser, tenantId: string) {
    const t = await this.assertCanManage(actor, tenantId);
    const campaigns = await this.prisma.adCampaign.findMany({
      where: { tenantId },
      orderBy: [{ active: 'desc' }, { createdAt: 'desc' }],
      include: { metrics: { orderBy: { date: 'desc' } } },
    });
    const [products, banners, meta] = await Promise.all([
      this.prisma.product.findMany({ where: { tenantId, active: true }, select: { id: true, name: true, imageUrl: true, priceCents: true, promoPriceCents: true }, orderBy: { name: 'asc' } }),
      this.prisma.campaign.findMany({
        where: { active: true, AND: [{ OR: [{ tenantIds: { isEmpty: true } }, { tenantIds: { has: tenantId } }] }, { NOT: { optedOutTenantIds: { has: tenantId } } }] },
        select: { id: true, title: true, imageUrl: true }, orderBy: { title: 'asc' },
      }),
      this.prisma.metaAdAccount.findUnique({ where: { tenantId } }),
    ]);
    return {
      meta: { configured: !!process.env.META_ADS_ACCESS_TOKEN, adAccountId: meta?.adAccountId ?? null, syncedAt: meta?.syncedAt ?? null, lastError: meta?.lastError ?? null },
      tenant: { id: t.id, name: t.name, slug: t.store?.slug ?? null,
        whatsappPhone: t.whatsappAccount?.status === 'CONNECTED' ? whatsappNumber(t.whatsappAccount.phone ?? '') : null },
      products,
      banners,
      campaigns: campaigns.map((c) => ({
        ...this.view(c),
        metrics: c.metrics.map((m) => ({ date: day(m.date)!, spendCents: m.spendCents, impressions: m.impressions, reach: m.reach, clicks: m.clicks, source: m.source })),
        totals: c.metrics.reduce(
          (s, m) => ({ spendCents: s.spendCents + m.spendCents, impressions: s.impressions + m.impressions, reach: s.reach + m.reach, clicks: s.clicks + m.clicks }),
          { spendCents: 0, impressions: 0, reach: 0, clicks: 0 },
        ),
      })),
    };
  }

  private view(c: AdCampaign) {
    return {
      id: c.id, name: c.name, platform: c.platform, utmCampaign: c.utmCampaign, couponCode: c.couponCode,
      startsAt: day(c.startsAt), endsAt: day(c.endsAt), notes: c.notes, active: c.active,
      destination: c.destination, creativeSource: c.creativeSource, assetId: c.assetId, creatives: c.creatives,
      metaCampaignId: c.metaCampaignId,
    };
  }

  private async data(tenantId: string, dto: AdCampaignDto, before?: AdCampaign) {
    const destination = dto.destination ?? before?.destination ?? 'WHATSAPP';
    const creativeSource = dto.creativeSource ?? before?.creativeSource ?? 'CUSTOM';
    const assetId = creativeSource === 'CUSTOM' ? null : dto.assetId === undefined ? before?.assetId ?? null : dto.assetId;
    if (creativeSource !== 'CUSTOM' && (!assetId || assetId !== before?.assetId || creativeSource !== before?.creativeSource)) {
      if (!assetId) throw new BadRequestException('Selecione um banner ou produto.');
      const asset = creativeSource === 'PRODUCT'
        ? await this.prisma.product.findFirst({ where: { id: assetId, tenantId, active: true }, select: { id: true } })
        : await this.prisma.campaign.findFirst({
          where: { id: assetId, active: true, AND: [{ OR: [{ tenantIds: { isEmpty: true } }, { tenantIds: { has: tenantId } }] }, { NOT: { optedOutTenantIds: { has: tenantId } } }] },
          select: { id: true },
        });
      if (!asset) throw new BadRequestException('Criativo indisponível para esta loja.');
    }
    const creatives = dto.creatives ? Object.fromEntries(Object.entries(dto.creatives).filter(([, url]) => typeof url === 'string')) : undefined;
    const utmCampaign = slugUtm(dto.utmCampaign);
    if (utmCampaign.length < 2) throw new BadRequestException('Informe o código do link (letras e números).');
    if (dto.startsAt && dto.endsAt && dto.startsAt > dto.endsAt) throw new BadRequestException('A data de início é depois do fim.');
    const metaRaw = dto.metaCampaignId === undefined ? before?.metaCampaignId ?? null : dto.metaCampaignId?.trim() || null;
    if (metaRaw && !/^\d{5,25}$/.test(metaRaw)) throw new BadRequestException('Campanha da Meta inválida.');
    return {
      destination, creativeSource, assetId, creatives, metaCampaignId: metaRaw,
      name: dto.name.trim(),
      platform: dto.platform,
      utmCampaign,
      couponCode: dto.couponCode?.trim() ? dto.couponCode.trim().toUpperCase().replace(/\s+/g, '') : null,
      startsAt: dbDate(dto.startsAt),
      endsAt: dbDate(dto.endsAt),
      notes: dto.notes?.trim() || null,
      active: dto.active ?? true,
    };
  }

  private duplicate(e: unknown): never {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      if (String(e.meta?.target ?? '').includes('meta_campaign_id')) throw new ConflictException('Essa campanha da Meta já está ligada a outra campanha desta loja.');
      throw new ConflictException('Já existe uma campanha com esse código de link nesta loja.');
    }
    throw e;
  }

  async create(actor: AuthUser, tenantId: string, dto: AdCampaignDto) {
    await this.assertCanManage(actor, tenantId);
    const c = await this.prisma.adCampaign.create({ data: { tenantId, ...await this.data(tenantId, dto) } }).catch((e) => this.duplicate(e));
    await this.audit.log({ tenantId, userId: actor.id, action: 'adCampaign.create', entity: 'adCampaign', entityId: c.id, after: c });
    return this.view(c);
  }

  async update(actor: AuthUser, id: string, dto: AdCampaignDto) {
    const before = await this.campaignFor(actor, id);
    const c = await this.prisma.adCampaign.update({ where: { id }, data: await this.data(before.tenantId, dto, before) }).catch((e) => this.duplicate(e));
    await this.audit.log({ tenantId: c.tenantId, userId: actor.id, action: 'adCampaign.update', entity: 'adCampaign', entityId: id, before, after: c });
    return this.view(c);
  }

  async remove(actor: AuthUser, id: string) {
    const before = await this.campaignFor(actor, id);
    await this.prisma.adCampaign.delete({ where: { id } });
    await this.audit.log({ tenantId: before.tenantId, userId: actor.id, action: 'adCampaign.delete', entity: 'adCampaign', entityId: id, before });
    return { ok: true };
  }

  /** Grava os números de um ou mais dias (o mesmo dia lançado de novo substitui). */
  async saveMetrics(actor: AuthUser, id: string, rows: AdMetricRowDto[]) {
    const c = await this.campaignFor(actor, id);
    await this.upsert(c.id, rows.map((r) => ({ day: r.date, spendCents: r.spendCents, impressions: r.impressions, reach: r.reach, clicks: r.clicks })));
    await this.audit.log({ tenantId: c.tenantId, userId: actor.id, action: 'adCampaign.metrics', entity: 'adCampaign', entityId: id, after: rows });
    return { saved: rows.length };
  }

  async removeMetric(actor: AuthUser, id: string, date: string) {
    const c = await this.campaignFor(actor, id);
    const before = await this.prisma.adMetric.findUnique({ where: { campaignId_date: { campaignId: c.id, date: dbDate(date)! } } });
    if (!before) return { ok: true };
    await this.prisma.adMetric.deleteMany({ where: { campaignId: c.id, date: before.date } });
    await this.audit.log({ tenantId: c.tenantId, userId: actor.id, action: 'adCampaign.metric_delete', entity: 'adCampaign', entityId: id, before });
    return { ok: true };
  }

  private upsert(campaignId: string, rows: { day: string; spendCents: number; impressions: number; reach: number; clicks: number }[], source = 'MANUAL') {
    return this.prisma.$transaction(
      rows.map((r) => {
        const values = { spendCents: r.spendCents, impressions: r.impressions, reach: r.reach, clicks: r.clicks, source };
        return this.prisma.adMetric.upsert({
          where: { campaignId_date: { campaignId, date: dbDate(r.day)! } },
          create: { campaignId, date: dbDate(r.day)!, ...values },
          update: values,
        });
      }),
    );
  }

  /** Planilha com várias campanhas da loja: cada linha acha a campanha pelo código do link. Nada é gravado se houver erro. */
  async importCsv(actor: AuthUser, tenantId: string, csv: string) {
    await this.assertCanManage(actor, tenantId);
    const { rows, errors } = parseCsv(csv);
    const campaigns = await this.prisma.adCampaign.findMany({ where: { tenantId }, select: { id: true, utmCampaign: true } });
    const byUtm = new Map(campaigns.map((c) => [c.utmCampaign, c.id]));
    for (const r of rows) if (!byUtm.has(r.utmCampaign)) errors.push(`Linha ${r.line}: não existe campanha com o código "${r.utmCampaign}" nesta loja.`);
    if (errors.length) return { imported: 0, errors };
    if (!rows.length) return { imported: 0, errors: ['Nenhuma linha para importar.'] };
    // Mesma campanha e dia repetidos na planilha: soma (ex.: vários anúncios da mesma campanha).
    const merged = new Map<string, { campaignId: string; day: string; spendCents: number; impressions: number; reach: number; clicks: number }>();
    for (const r of rows) {
      const campaignId = byUtm.get(r.utmCampaign)!;
      const key = `${campaignId}|${r.day}`;
      const m = merged.get(key) ?? { campaignId, day: r.day, spendCents: 0, impressions: 0, reach: 0, clicks: 0 };
      m.spendCents += r.spendCents;
      m.impressions += r.impressions;
      m.reach += r.reach;
      m.clicks += r.clicks;
      merged.set(key, m);
    }
    const groups = new Map<string, typeof rows>();
    for (const m of merged.values()) groups.set(m.campaignId, [...(groups.get(m.campaignId) ?? []), { ...m, line: 0, utmCampaign: '' }]);
    for (const [campaignId, list] of groups) await this.upsert(campaignId, list);
    await this.audit.log({ tenantId, userId: actor.id, action: 'adCampaign.import', entity: 'adCampaign', after: { rows: merged.size } });
    return { imported: merged.size, errors: [] as string[] };
  }

  // ---------- Resultado (dono e equipe) ----------

  // ---------- Conta de anúncios da Meta ----------

  /** Liga (ou desliga, com vazio) a conta de anúncios da Meta da loja. */
  async setMetaAccount(actor: AuthUser, tenantId: string, raw: string) {
    await this.assertCanManage(actor, tenantId);
    if (!raw.trim()) {
      await this.prisma.metaAdAccount.deleteMany({ where: { tenantId } });
      return { adAccountId: null };
    }
    const adAccountId = normalizeAdAccountId(raw);
    if (!adAccountId) throw new BadRequestException('Informe o número da conta de anúncios (ex.: act_1234567890).');
    await this.prisma.metaAdAccount.upsert({ where: { tenantId }, create: { tenantId, adAccountId }, update: { adAccountId, lastError: null } });
    await this.audit.log({ tenantId, userId: actor.id, action: 'adCampaign.metaAccount', entity: 'tenant', entityId: tenantId, after: { adAccountId } });
    return { adAccountId };
  }

  private async metaAccount(tenantId: string) {
    const client = metaClient();
    if (!client) throw new BadRequestException('A conexão com a Meta ainda não foi configurada (META_ADS_ACCESS_TOKEN).');
    const acc = await this.prisma.metaAdAccount.findUnique({ where: { tenantId } });
    if (!acc) throw new BadRequestException('Informe a conta de anúncios da Meta desta loja.');
    return { client, acc };
  }

  private async metaCall<T>(tenantId: string, fn: () => Promise<T>) {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof MetaAdsError) {
        await this.prisma.metaAdAccount.update({ where: { tenantId }, data: { lastError: e.message } }).catch(() => undefined);
        throw new BadRequestException(e.message);
      }
      throw e;
    }
  }

  /** Campanhas da conta na Meta, para escolher qual liga em cada campanha do painel. */
  async metaCampaigns(actor: AuthUser, tenantId: string) {
    await this.assertCanManage(actor, tenantId);
    const { client, acc } = await this.metaAccount(tenantId);
    return this.metaCall(tenantId, () => client.campaigns(acc.adAccountId));
  }

  /**
   * Puxa investimento, impressões, alcance e cliques por dia das campanhas ligadas.
   * O número da Meta substitui o lançado à mão no mesmo dia. Padrão: últimos 7 dias.
   */
  async syncMeta(tenantId: string, from?: string, to?: string) {
    const { client, acc } = await this.metaAccount(tenantId);
    const today = brtParts(new Date()).day;
    const until = to ?? today;
    const since = from ?? new Date(Date.parse(`${until}T00:00:00Z`) - 6 * 86_400_000).toISOString().slice(0, 10);
    const linked = await this.prisma.adCampaign.findMany({ where: { tenantId, metaCampaignId: { not: null } }, select: { id: true, metaCampaignId: true } });
    const rows = await this.metaCall(tenantId, () => client.insights(acc.adAccountId, since, until));
    const byMeta = new Map(linked.map((c) => [c.metaCampaignId!, c.id]));
    const unmatched = new Set<string>();
    let days = 0;
    await this.prisma.$transaction(async (tx) => {
      // Dias que a Meta não devolve mais (ex.: gasto zerado) somem; o lançamento manual fica.
      await tx.adMetric.deleteMany({ where: { campaignId: { in: linked.map((c) => c.id) }, source: 'META', date: { gte: dbDate(since)!, lte: dbDate(until)! } } });
      for (const r of rows) {
        const campaignId = byMeta.get(r.metaCampaignId);
        if (!campaignId) {
          if (r.spendCents > 0) unmatched.add(r.campaignName || r.metaCampaignId);
          continue;
        }
        const values = { spendCents: r.spendCents, impressions: r.impressions, reach: r.reach, clicks: r.clicks, source: 'META' };
        await tx.adMetric.upsert({
          where: { campaignId_date: { campaignId, date: dbDate(r.date)! } },
          create: { campaignId, date: dbDate(r.date)!, ...values },
          update: values,
        });
        days++;
      }
      await tx.metaAdAccount.update({ where: { tenantId }, data: { syncedAt: new Date(), lastError: null } });
    });
    return { since, until, campaigns: linked.length, days, unmatched: [...unmatched] };
  }

  async syncMetaFor(actor: AuthUser, tenantId: string, from?: string, to?: string) {
    await this.assertCanManage(actor, tenantId);
    const r = await this.syncMeta(tenantId, from, to);
    await this.audit.log({ tenantId, userId: actor.id, action: 'adCampaign.metaSync', entity: 'tenant', entityId: tenantId, after: { since: r.since, until: r.until, days: r.days } });
    return r;
  }

  async report(tenantId: string, from: string, to: string) {
    if (from > to) throw new BadRequestException('A data inicial é depois da final.');
    if (daysBetween(from, to) > 366) throw new BadRequestException('Escolha um período de até 1 ano.');
    const { start, end } = brtRange(from, to);
    const campaigns = await this.prisma.adCampaign.findMany({ where: { tenantId }, orderBy: { createdAt: 'asc' } });
    const [metrics, orders, replies] = await Promise.all([
      this.prisma.adMetric.findMany({ where: { campaign: { tenantId }, date: { gte: dbDate(from)!, lte: dbDate(to)! } } }),
      campaigns.length
        ? this.prisma.order.findMany({
            where: {
              tenantId,
              status: { notIn: [...NOT_SALE] },
              createdAt: { gte: start, lt: end },
              OR: [{ utmCampaign: { not: null } }, { couponCode: { in: campaigns.flatMap((c) => (c.couponCode ? [c.couponCode] : [])) } }],
            },
            select: { id: true, customerId: true, createdAt: true, totalCents: true, utmCampaign: true, couponCode: true },
          })
        : Promise.resolve([]),
      this.prisma.whatsappPilotReceipt.groupBy({
        by: ['adCampaignId'],
        where: { adCampaign: { tenantId }, repliedAt: { gte: start, lt: end } },
        _count: { _all: true },
      }),
    ]);
    // Cliente novo: o pedido da campanha é o primeiro pedido dele na loja.
    const customerIds = [...new Set(orders.map((o) => o.customerId))];
    const firsts = customerIds.length
      ? await this.prisma.order.groupBy({ by: ['customerId'], where: { tenantId, customerId: { in: customerIds }, status: { notIn: [...NOT_SALE] } }, _min: { createdAt: true } })
      : [];
    const firstAt = new Map(firsts.map((f) => [f.customerId, f._min.createdAt?.getTime()]));
    const firstOrderIds = new Set(orders.filter((o) => firstAt.get(o.customerId) === o.createdAt.getTime()).map((o) => o.id));

    const r = report({
      from,
      to,
      campaigns: campaigns.map((c) => ({ id: c.id, name: c.name, platform: c.platform, utmCampaign: c.utmCampaign, couponCode: c.couponCode, startsAt: day(c.startsAt), endsAt: day(c.endsAt) })),
      metrics: metrics.map((m) => ({ campaignId: m.campaignId, day: day(m.date)!, spendCents: m.spendCents, impressions: m.impressions, reach: m.reach, clicks: m.clicks })),
      orders,
      firstOrderIds,
      whatsappReplies: new Map(replies.map((row) => [row.adCampaignId, row._count._all])),
    });
    const lastUpdate = metrics.reduce<string | null>((s, m) => (!s || day(m.date)! > s ? day(m.date) : s), null);
    return { ...r, hasCampaigns: campaigns.length > 0, lastMetricDay: lastUpdate, today: brtParts(new Date()).day };
  }

  async storeName(tenantId: string) {
    const t = await this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { name: true, store: { select: { displayName: true } } } });
    return t?.store?.displayName ?? t?.name ?? 'Restaurante';
  }
}
