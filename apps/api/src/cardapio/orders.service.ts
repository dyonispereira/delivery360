import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { OrderStatus, PaymentMethod, Prisma } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { openState } from './opening-hours';
import { EventsService } from '../core/events.service';
import { activeModuleCodes } from '../access/access.rules';
import type { PayCardInput, PaymentGateway } from '../payments/payment-gateway';
import { CommissionService } from '../payments/commission.service';
import { FreePlanService } from '../comissao/free-plan.service';
import { CommissionBillingService } from '../comissao/commission-billing.service';
import { AccountChangedError, PaymentAccountsService } from '../payments/payment-accounts.service';
import { PdvPixService } from './pdv-pix.service';
import { GatewayError } from '../payments/gateway-error';
import { mpFees } from '../payments/mercadopago-gateway';
import { AddressInputDto, CreateOrderDto, PayCardDto, QuoteOrderDto, RateOrderDto, TipDto } from './cardapio.dto';
import { CouponError, couponDiscount, couponLabel } from './coupon-rules';
import { LoyaltyError, cashbackFor, cashbackToUse, levelFor, loyaltyDiscounts, pointsFor } from './loyalty-rules';
import { ScheduleError, checkSlot, releaseAt, scheduleLabel, scheduleSlots } from './schedule';
import { DIGITAL_MENU_PAUSED_MESSAGE } from './digital-menu';
import { liveCourierLocation, trackingMap } from './tracking-map';
import { awardOrderPoints, cashbackBalance, earnedLastYear, ensureReferralCode, loyaltyProgram, pointsBalance, refundOrderPoints, retakeOrderPoints } from './loyalty.service';
import { activePromoPrice, causeFromDeliveryIssue, cleanTiers, type CancelCause, distanceMeters, effectivePrice, feeForDistance, formatDistance, isGeoPoint, maxDeliveryKm, sameCity, storeTimezone, unitCost, usesDistance, usesZones, zoneCity, type CostItem, type GeoPoint } from '@delivery360/shared';
import { configuredGeocoder, geocodeAddress } from '../entregas/address-geocoding';
import { MenuProduct, OrderValidationError, normalizePhone, priceOrder, type PaymentMethodCode } from './order-pricing';
import { applyConsent, birthdayData } from './customer-consent';
import { customerSecret, readCustomerToken } from './customer-session';
import type { SaleLine } from '../estoque/stock.service';
import { normalizeDocument } from './document';
import { ACTIVE_STATUSES, canTransition } from './order-status';
import { reactivationPlan, REACTIVATED_NOTE } from './order-reactivate';
import { weekSales, weekStart } from './week-sales';
import { AuditService } from '../core/audit.service';
import { CampaignsService, campaignRule, fundedByShare, platformPart } from './campaigns.service';
import { closeBatchIfDone } from '../entregas/batch-utils';
import { randomDeliveryCode } from '../entregas/delivery-code';
import { CANCEL_WINDOW_MIN, FiscalService } from '../fiscal/fiscal.service';
import { backgroundJobsEnabled } from '../config/background-jobs';
import { SalesLockService } from './sales-lock.service';
import { CourierPushService } from '../entregas/courier-push.service';

/** Diferença aceita entre a localização enviada e o endereço escrito (GPS do celular erra algumas centenas de metros). */
const ADDRESS_TOLERANCE_METERS = 1000;

/** Pontos e cashback são do cliente: só o telefone digitado não basta para usar. */
const CONFIRM_TO_USE = 'Confirme seu WhatsApp com o código para usar seus pontos e seu cashback.';

/** Pagamentos que dependem de confirmação do gateway antes de o pedido entrar na operação. */
const ONLINE_METHODS: PaymentMethod[] = ['PIX', 'CREDIT_CARD'];

/** Atendente que lançou o pedido por telefone no PDV. */
export interface PhoneStaff {
  userId: string;
  name: string | null;
}

/** Cobrança vencida que não deu para conferir no gateway: depois deste tempo, o pedido é cancelado mesmo assim. */
const EXPIRE_GRACE_MS = 24 * 3_600_000;
/** O pedido não vence antes disto depois que o cliente manda pagar com cartão (a resposta do gateway pode levar mais de um minuto). */
const CARD_HOLD_MS = 3 * 60_000;
/** O cliente não resolve a conta da loja: vê só o que pode fazer (o dono é avisado no painel e no app). */
const PAYMENT_ACCESS_DENIED = 'O pagamento pelo site está fora do ar nesta loja agora. Escolha outra forma de pagamento ou fale com o restaurante.';

/** Até quantos dias depois de receber o cliente ainda pode avaliar e dar gorjeta. */
const FEEDBACK_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Avisos do Asaas de dinheiro devolvido (estorno) ou contestado (chargeback). */
const REVERSAL_EVENTS = ['PAYMENT_REFUNDED', 'PAYMENT_PARTIALLY_REFUNDED', 'PAYMENT_CHARGEBACK_REQUESTED', 'PAYMENT_CHARGEBACK_DISPUTE', 'PAYMENT_AWAITING_CHARGEBACK_REVERSAL'];

/** Opção indisponível se ela ou o produto do cardápio que ela representa (no combo) está em falta ou fora do cardápio. */
function optionAvailable(o: { available: boolean; linkedProduct?: { active: boolean; available: boolean } | null }) {
  return o.available && (!o.linkedProduct || (o.linkedProduct.active && o.linkedProduct.available));
}

/** Erro de chave repetida no pedido (a tela mandou o mesmo pedido duas vezes ao mesmo tempo). */
export function isRequestKeyConflict(e: unknown) {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' && /request_?key/i.test(JSON.stringify(e.meta?.target ?? ''));
}

/** Para `.catch`: pedido repetido vira null (quem chamou devolve o que já existe); outro erro segue. */
export function nullIfRepeated(e: unknown): null {
  if (isRequestKeyConflict(e)) return null;
  throw e;
}

interface PublicMenuProduct {
  id: string;
  priceCents: number;
  promoPriceCents: number | null;
  promoStartsAt: Date | null;
  promoEndsAt: Date | null;
  available: boolean;
  isCombo: boolean;
  costItems: Prisma.JsonValue;
  optionGroups: {
    id: string;
    name: string;
    minSelect: number;
    maxSelect: number;
    options: {
      id: string;
      name: string;
      priceCents: number;
      available: boolean;
      imageUrl: string | null;
      linkedProductId: string | null;
      linkedProduct: { imageUrl: string | null; active: boolean; available: boolean; priceCents: number; promoPriceCents: number | null; promoStartsAt: Date | null; promoEndsAt: Date | null } | null;
    }[];
  }[];
}

export function trackingCode(): string {
  // 12 caracteres sem ambiguidade (sem 0/O/1/l): difícil de adivinhar, fácil de ditar.
  const alphabet = 'abcdefghijkmnpqrstuvwxyz23456789';
  const bytes = randomBytes(12);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

const GATEWAY_LABELS = { asaas: 'Asaas', mercadopago: 'Mercado Pago' } as const;

@Injectable()
export class OrdersService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(OrdersService.name);
  private timer?: NodeJS.Timeout;
  /** Uma rodada de expiração por vez (cada uma pode consultar o Asaas várias vezes). */
  private expiring = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: EventsService,
    private readonly audit: AuditService,
    private readonly payments: PaymentAccountsService,
    private readonly campaigns: CampaignsService,
    private readonly commission: CommissionService,
    private readonly billing: CommissionBillingService,
    private readonly freePlan: FreePlanService,
    private readonly pdvPix: PdvPixService,
    private readonly fiscal: FiscalService,
    private readonly salesLock: SalesLockService,
    private readonly courierPush: CourierPushService,
  ) {}

  /** Quem trata o Pix antecipado do QR da mesa (o serviço dele depende deste: liga-se aqui ao subir). */
  private tableQrPaid?: (provider: string, externalId: string, feeCents: number) => Promise<boolean>;
  onTableQrPaid(handler: (provider: string, externalId: string, feeCents: number) => Promise<boolean>) {
    this.tableQrPaid = handler;
  }

  onModuleInit() {
    if (!backgroundJobsEnabled()) return;
    // Expira PIX não pagos a cada minuto.
    this.timer = setInterval(() => void this.expireStale().catch((e) => this.log.error(e)), 60_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  // ---------- Loja pública ----------

  /** Loja só aparece se o restaurante está ativo e com o módulo Cardápio ligado. */
  async findPublicStore(slug: string) {
    const store = await this.prisma.store.findUnique({
      where: { slug },
      include: {
        tenant: {
          select: {
            id: true,
            status: true,
            modules: { select: { moduleCode: true, active: true, startsAt: true, endsAt: true } },
          },
        },
      },
    });
    if (!store || store.tenant.status !== 'ACTIVE' || !activeModuleCodes(store.tenant.modules).includes('cardapio')) {
      throw new NotFoundException('Loja não encontrada.');
    }
    // Horário automático: aberta ou fechada pelo relógio (Brasília), não pelo botão.
    const hours = openState(store);
    return { ...store, isOpen: hours.open, opensAt: hours.opensAt };
  }

  async getPublicMenu(slug: string) {
    const store = await this.findPublicStore(slug);
    const tenantId = store.tenantId;
    const now = new Date();
    // Loja com "Parar de vender sem insumo": o que acabou aparece como esgotado.
    const [categories, zones, ratings, top, coupons, banners, gateway, overLimit, overdue] = await Promise.all([
      this.prisma.menuCategory.findMany({
        where: { tenantId, active: true },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true,
          name: true,
          products: {
            where: { active: true },
            orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
            select: {
              id: true,
              name: true,
              description: true,
              priceCents: true,
              promoPriceCents: true,
              promoStartsAt: true,
              promoEndsAt: true,
              imageUrl: true,
              available: true,
              isCombo: true,
              costItems: true,
              optionGroups: {
                orderBy: { position: 'asc' },
                select: {
                  id: true,
                  name: true,
                  minSelect: true,
                  maxSelect: true,
                  options: {
                    orderBy: { position: 'asc' },
                    select: {
                      id: true,
                      name: true,
                      priceCents: true,
                      available: true,
                      imageUrl: true,
                      linkedProductId: true,
                      linkedProduct: { select: { imageUrl: true, active: true, available: true, priceCents: true, promoPriceCents: true, promoStartsAt: true, promoEndsAt: true } },
                    },
                  },
                },
              },
            },
          },
        },
      }),
      this.prisma.deliveryZone.findMany({ where: { tenantId, active: true }, orderBy: { name: 'asc' }, select: { id: true, name: true, city: true, feeCents: true } }),
      // Nota média das avaliações dos últimos 180 dias.
      this.prisma.order.aggregate({
        where: { tenantId, ratedAt: { gte: new Date(Date.now() - 180 * DAY_MS) }, ratingStore: { not: null } },
        _avg: { ratingStore: true },
        _count: { ratingStore: true },
      }),
      // Mais pedidos dos últimos 30 dias (só pedidos que não foram cancelados).
      this.prisma.orderItem.groupBy({
        by: ['productId'],
        where: { productId: { not: null }, order: { tenantId, status: { not: 'CANCELLED' }, createdAt: { gte: new Date(Date.now() - 30 * DAY_MS) } } },
        _sum: { quantity: true },
        orderBy: { _sum: { quantity: 'desc' } },
        take: 12,
      }),
      // Cupons que a loja mostra na faixa (os outros só funcionam para quem tem o código) e os impulsos Restora360.
      this.prisma.coupon.findMany({
        where: {
          tenantId,
          active: true,
          OR: [{ public: true, fundedBy: 'RESTAURANT' }, { fundedBy: 'PLATFORM' }],
          AND: [{ OR: [{ startsAt: null }, { startsAt: { lte: now } }] }, { OR: [{ endsAt: null }, { endsAt: { gt: now } }] }],
        },
        orderBy: { createdAt: 'desc' },
        take: 20,
        include: {
          _count: {
            select: {
              orders: { where: { status: { not: 'CANCELLED' } } },
              boostedOrders: { where: { status: { not: 'CANCELLED' } } },
            },
          },
        },
      }),
      // Banners das campanhas da rede (criados pela equipe Restora360).
      this.campaigns.banners(tenantId, now),
      this.payments.gatewayFor(tenantId),
      this.freePlan.isBlocked(tenantId),
      this.billing.isBlocked(tenantId),
    ]);
    const paused = store.digitalMenuPaused || overLimit || overdue;
    const names = new Map(categories.flatMap((c) => c.products.map((p) => [p.id, p.name] as const)));
    const visible = new Set(categories.flatMap((c) => c.products.filter((p) => p.available).map((p) => p.id)));
    return {
      store: {
        slug: store.slug,
        displayName: store.displayName,
        description: store.description,
        logoUrl: store.logoUrl,
        coverUrl: store.coverUrl,
        whatsapp: store.whatsapp,
        isOpen: store.isOpen,
        /** Fechada pelo botão da Home pelo limite do plano grátis ou por fatura em atraso: o cliente vê o cardápio, mas não finaliza (nem agenda). */
        digitalMenuPaused: paused,
        /** Fechada pelo horário automático: quando abre (para "abre às 18:00"). */
        opensAt: store.opensAt,
        acceptsDelivery: store.acceptsDelivery,
        acceptsPickup: store.acceptsPickup,
        minOrderCents: store.minOrderCents,
        // Pix e cartão pelo site só com conta de pagamento conectada (ou o pagamento de teste ligado).
        paymentMethods: store.paymentMethods.filter((m) => !ONLINE_METHODS.includes(m) || !!gateway),
        /** O pagamento online desta loja (Pix ou cartão) pede CPF (exigência do Asaas). */
        pixNeedsDocument: !!gateway?.requiresDocument,
        estimatedMinutes: store.estimatedMinutes,
        /** Fuso da loja (IANA): a página mostra os horários nele. */
        timezone: storeTimezone(store),
        /** Pedido agendado: dias e horários que o cliente pode escolher agora. */
        schedule: store.schedulingEnabled && store.isOpen && !paused ? { days: scheduleSlots(store, now) } : null,
        /** Pergunta o aniversário no carrinho (a loja ligou a mensagem de parabéns no WhatsApp). */
        askBirthday: !!(await this.prisma.whatsappAutomation.findUnique({ where: { tenantId_kind: { tenantId, kind: 'BIRTHDAY' } }, select: { enabled: true } }))?.enabled,
        /** Meta Pixel e Google Analytics do restaurante (a loja carrega só se preenchidos). */
        tracking: { metaPixelId: store.metaPixelId, gaMeasurementId: store.gaMeasurementId },
        deliveryByDistance: this.publicDistance(store),
        /** Cidade da loja: bairro sem cidade é desta cidade. */
        city: store.city,
        rating: ratings._count.ratingStore >= 3 ? { average: Math.round((ratings._avg.ratingStore ?? 0) * 10) / 10, count: ratings._count.ratingStore } : null,
      },
      categories: categories
        .filter((c) => c.products.length > 0)
        .map((c) => ({ ...c, products: c.products.map((p) => this.publicProduct(p, now)) })),
      upsellProductIds: this.upsell(categories.flatMap((c) => c.products), top.map((t) => t.productId!), now),
      coupons: coupons
        .filter((c) => c.fundedBy === 'RESTAURANT' && (c.maxUses == null || c._count.orders < c.maxUses))
        .slice(0, 6)
        .map((c) => ({
          code: c.code,
          label: couponLabel(c, c.productIds.map((id) => names.get(id)).filter((n): n is string => !!n)),
          productIds: c.productIds,
          description: c.description,
          type: c.type,
          minOrderCents: c.minOrderCents,
          firstOrderOnly: c.firstOrderOnly,
          weekdays: c.weekdays,
          endsAt: c.endsAt,
        })),
      // Desconto especial automático: a loja marca os produtos e o carrinho já desconta, sem código.
      offers: coupons
        .filter((c) => c.fundedBy === 'PLATFORM' && (c.maxUses == null || c._count.boostedOrders < c.maxUses))
        .map((c) => ({
          label: couponLabel(c, c.productIds.map((id) => names.get(id)).filter((n): n is string => !!n)),
          type: c.type,
          productIds: c.productIds,
          minOrderCents: c.minOrderCents,
          firstOrderOnly: c.firstOrderOnly,
          weekdays: c.weekdays,
          endsAt: c.endsAt,
        })),
      topProductIds: top.map((t) => t.productId!).filter((id) => visible.has(id)).slice(0, 8),
      banners,
      // Só por distância: a lista de bairros não vale. Cada bairro vem com a cidade dele (vazia = a da loja).
      zones: usesZones(store.deliveryFeeMode) ? zones.map((z) => ({ ...z, city: zoneCity(z, store.city) })) : [],
    };
  }

  /** Taxa por distância para a loja online (null = cobra por bairro). */
  private publicDistance(store: { deliveryFeeMode: string; storeLat: number | null; storeLng: number | null; deliveryDistanceTiers: unknown; city: string | null }) {
    const tiers = cleanTiers(store.deliveryDistanceTiers);
    if (!usesDistance(store.deliveryFeeMode) || !isGeoPoint({ lat: store.storeLat ?? NaN, lng: store.storeLng ?? NaN }) || !tiers.length) return null;
    return { tiers, maxKm: maxDeliveryKm(tiers), addressLookup: !!configuredGeocoder() && !!store.city };
  }

  /**
   * Taxa por distância: mede da loja até o cliente (linha reta) e acha a faixa.
   * null = a loja cobra por bairro (ou o cliente não mandou a localização). Fora da área: erro com a distância.
   */
  private distanceFor(
    store: { deliveryFeeMode: string; storeLat: number | null; storeLng: number | null; deliveryDistanceTiers: unknown; city: string | null },
    location: Partial<GeoPoint> | null | undefined,
  ) {
    const rules = this.publicDistance(store);
    if (!rules || !isGeoPoint(location)) return null;
    const meters = distanceMeters({ lat: store.storeLat!, lng: store.storeLng! }, location);
    const tier = feeForDistance(rules.tiers, meters);
    if (!tier) {
      throw new BadRequestException(
        `Esse endereço fica a ${formatDistance(meters)} da loja, fora da área de entrega (até ${String(rules.maxKm).replace('.', ',')} km). Você pode retirar na loja.`,
      );
    }
    return { meters, feeCents: tier.feeCents, location: { lat: location.lat, lng: location.lng } };
  }

  /**
   * Taxa por distância: o ponto vem do navegador e pode ser forjado (ex.: as coordenadas da própria loja).
   * Com o mapa ligado (DELIVERY_GEOCODING_URL), o servidor localiza o endereço escrito; se o ponto enviado
   * estiver a mais de 1 km dele, vale o endereço escrito, que é para onde o motoboy vai.
   * A busca é exata (rua, número e CEP). Para um CEP errado ou um "100A" não escaparem da conferência,
   * tenta de novo sem o CEP e só com os números do número da casa.
   * Sem mapa: segue o ponto enviado. Endereço não encontrado: segue o ponto, mas `unverified` avisa a loja.
   */
  private async checkedLocation(
    store: { deliveryFeeMode: string; storeLat: number | null; storeLng: number | null; deliveryDistanceTiers: unknown; city: string | null },
    address: { lat?: number; lng?: number; street?: string; number?: string; neighborhood?: string; postalCode?: string },
  ): Promise<{ point: Partial<GeoPoint>; unverified: boolean }> {
    const sent = { lat: address.lat, lng: address.lng };
    const endpoint = configuredGeocoder();
    if (!isGeoPoint(sent) || !endpoint || !store.city || !this.publicDistance(store)) return { point: sent, unverified: false };
    const base = {
      street: address.street ?? '', neighborhood: address.neighborhood?.trim() || null, city: store.city,
    };
    const number = address.number ?? '';
    const postalCode = address.postalCode?.replace(/\D/g, '') || null;
    const digits = number.match(/\d+/)?.[0] ?? '';
    const tries = [
      { number, postalCode },
      ...(postalCode ? [{ number, postalCode: null }] : []),
      ...(digits && digits !== number.trim() ? [{ number: digits, postalCode: null }] : []),
    ];
    for (const t of tries) {
      const found = await geocodeAddress(endpoint, { ...base, ...t });
      if (found.kind === 'FOUND') {
        return { point: distanceMeters(sent, found.point) > ADDRESS_TOLERANCE_METERS ? found.point : sent, unverified: false };
      }
    }
    return { point: sent, unverified: true };
  }

  /** Cliente pede a taxa por distância: pela localização do celular ou pelo endereço (se o mapa estiver ligado). */
  async deliveryFee(slug: string, dto: { lat?: number; lng?: number; street?: string; number?: string; neighborhood?: string; postalCode?: string; city?: string }) {
    const store = await this.findPublicStore(slug);
    if (!this.publicDistance(store)) throw new BadRequestException('Esta loja cobra a entrega por bairro.');
    let point: GeoPoint | null = null;
    const hasAddress = !!(dto.street?.trim() && dto.number?.trim());
    if (isGeoPoint({ lat: dto.lat, lng: dto.lng })) {
      // Mesma conferência do pedido: com o endereço junto, a prévia mostra a taxa que vai ser cobrada.
      const checked = hasAddress ? (await this.checkedLocation(store, dto)).point : dto;
      point = { lat: checked.lat!, lng: checked.lng! };
    } else {
      const endpoint = configuredGeocoder();
      if (!endpoint || !store.city) {
        throw new BadRequestException(dto.city !== undefined
          ? 'O mapa para achar o endereço não está ligado: escolha um bairro da lista.'
          : 'Toque em "Usar minha localização" para calcular a entrega.');
      }
      const found = await geocodeAddress(endpoint, {
        street: dto.street ?? '', number: dto.number ?? '', neighborhood: dto.neighborhood?.trim() || null,
        // Pedido por telefone: a cidade digitada pelo atendente; no cardápio, a da loja.
        city: dto.city?.trim() || store.city, postalCode: dto.postalCode?.replace(/\D/g, '') || null,
      });
      if (found.kind !== 'FOUND') throw new BadRequestException('Não achamos esse endereço no mapa. Confira rua e número ou toque em "Usar minha localização".');
      point = found.point;
    }
    const d = this.distanceFor(store, point)!;
    return { lat: d.location.lat, lng: d.location.lng, distanceMeters: d.meters, feeCents: d.feeCents };
  }

  /** Produto como a loja mostra: preço de hoje e, na promoção, o preço normal riscado e o fim. */
  private publicProduct(p: PublicMenuProduct, now: Date) {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { promoPriceCents, promoStartsAt, promoEndsAt, costItems, optionGroups, ...rest } = p;
    const promo = activePromoPrice(p, now);
    const price = promo ?? p.priceCents;
    const groups = optionGroups.map((g) => ({
      ...g,
      options: g.options.map((o) => ({ id: o.id, name: o.name, priceCents: o.priceCents, available: optionAvailable(o), productId: o.linkedProductId, imageUrl: o.imageUrl ?? o.linkedProduct?.imageUrl ?? null })),
    }));
    // Combo: quanto sairiam separados os itens mais baratos de cada etapa (só os que são produtos do cardápio).
    let separate = 0;
    if (p.isCombo) {
      for (const g of optionGroups) {
        const prices = g.options
          .filter((o) => o.linkedProduct && optionAvailable(o))
          .map((o) => effectivePrice(o.linkedProduct!, now) + o.priceCents)
          .sort((a, b) => a - b);
        separate += prices.slice(0, g.minSelect).reduce((s, x) => s + x, 0);
      }
    }
    return {
      ...rest,
      optionGroups: groups,
      priceCents: price,
      listPriceCents: promo != null ? p.priceCents : null,
      promoEndsAt: promo != null ? promoEndsAt : null,
      /** Combo: preço dos itens comprados separados (null se não compensa mostrar). */
      comboSeparateCents: p.isCombo && separate > price ? separate : null,
    };
  }

  /**
   * "Peça também" no carrinho: produtos sem escolha obrigatória, que não são combo, do maior para o
   * menor lucro por real vendido (pela ficha técnica). Sem ficha técnica, entram depois, pelos mais pedidos.
   */
  private upsell(products: PublicMenuProduct[], topIds: string[], now: Date) {
    const rank = (id: string) => (topIds.includes(id) ? topIds.indexOf(id) : 999);
    return products
      .filter((p) => p.available && !p.isCombo && !p.optionGroups.some((g) => g.minSelect > 0))
      .map((p) => {
        const price = effectivePrice(p, now);
        const cost = unitCost((p.costItems as unknown as CostItem[]) ?? []);
        return { id: p.id, margin: cost > 0 && price > 0 ? (price - cost) / price : -1 };
      })
      .sort((a, b) => b.margin - a.margin || rank(a.id) - rank(b.id))
      .slice(0, 8)
      .map((x) => x.id);
  }

  /** Cardápio de hoje (promoções e disponibilidade) dos produtos pedidos, e o custo pela ficha técnica. */
  private async loadMenu(tenantId: string, lines: SaleLine[]) {
    const productIds = [...new Set(lines.map((l) => l.productId).filter((x): x is string => !!x))];
    const products = await this.prisma.product.findMany({
      where: { tenantId, id: { in: productIds } },
      include: {
        category: { select: { active: true } },
        optionGroups: {
          include: { options: { include: { linkedProduct: { select: { active: true, available: true, costItems: true } } } } },
        },
      },
    });
    const costOf = (productId: string, optionIds: string[]) => {
      const p = products.find((x) => x.id === productId);
      if (!p) return 0;
      const options = p.optionGroups.flatMap((g) => g.options);
      return unitCost(
        (p.costItems as unknown as CostItem[]) ?? [],
        optionIds.map((id) => {
          const o = options.find((x) => x.id === id);
          if (!o) return 0;
          // Item de combo que é produto do cardápio: custo da ficha técnica dele.
          return o.costCents + (o.linkedProduct ? unitCost((o.linkedProduct.costItems as unknown as CostItem[]) ?? []) : 0);
        }),
      );
    };
    const now = new Date();
    const menu = new Map<string, MenuProduct>(
      products.map((p) => [
        p.id,
        {
          id: p.id,
          name: p.name,
          priceCents: effectivePrice(p, now),
          listPriceCents: p.priceCents,
          active: p.active,
          available: p.available,
          categoryActive: p.category.active,
          optionGroups: p.optionGroups.map((g) => ({
            id: g.id,
            name: g.name,
            minSelect: g.minSelect,
            maxSelect: g.maxSelect,
            options: g.options.map((o) => ({ id: o.id, name: o.name, priceCents: o.priceCents, available: optionAvailable(o) })),
          })),
        },
      ]),
    );
    return { menu, costOf };
  }

  /**
   * Itens lançados pela equipe (salão): mesmo cardápio, preços e adicionais obrigatórios da loja online,
   * mas sem as regras da loja (aberta, pedido mínimo, forma de pagamento): a conta fecha depois, na mesa.
   */
  async priceStaffItems(tenantId: string, items: { productId: string; quantity: number; optionIds?: string[]; notes?: string }[]) {
    const { menu, costOf } = await this.loadMenu(tenantId, items);
    try {
      const priced = priceOrder(
        { type: 'PICKUP', paymentMethod: 'CASH_ON_DELIVERY', items },
        { isOpen: true, acceptsDelivery: false, acceptsPickup: true, minOrderCents: 0, paymentMethods: ['CASH_ON_DELIVERY'] },
        menu,
        [],
      );
      return { priced, costOf };
    } catch (err) {
      if (err instanceof OrderValidationError) throw new BadRequestException(err.message);
      throw err;
    }
  }

  /**
   * Preço do pedido como o servidor calcula (o que vale é isto, nunca o navegador):
   * cardápio de hoje, promoções, taxa do bairro e o cupom, se veio.
   */
  private async quoteFor(
    store: Awaited<ReturnType<OrdersService['findPublicStore']>>,
    input: {
      type: 'DELIVERY' | 'PICKUP';
      zoneId?: string;
      /** Cidade do endereço (pedido por telefone): o bairro tem que ser dela. */
      city?: string;
      /** Taxa por distância: onde o cliente está. */
      location?: Partial<GeoPoint> | null;
      paymentMethod?: PaymentMethod;
      changeForCents?: number;
      items: CreateOrderDto['items'];
      couponCode?: string;
      rewardId?: string;
      referralCode?: string;
      scheduledFor?: string;
      useCashback?: boolean;
      /** O cliente confirmou este número pelo código do WhatsApp (só assim usa e vê pontos e cashback). */
      confirmed?: boolean;
    },
    phone: string | null,
    /** Entrega sem bairro escolhido ainda: calcula sem taxa (só na prévia). */
    zoneless = false,
  ) {
    const tenantId = store.tenantId;
    const [{ menu, costOf }, zones] = await Promise.all([
      this.loadMenu(tenantId, input.items),
      this.prisma.deliveryZone.findMany({ where: { tenantId } }),
    ]);
    const now = new Date();

    // Loja fechada não recebe pedido nenhum, nem agendado (decisão do Talles, 23/12/2026).
    if (!store.isOpen) throw new BadRequestException('A loja está fechada no momento.');
    // Agendado: o horário tem que estar entre os oferecidos.
    let scheduledFor: Date | null = null;
    if (input.scheduledFor) {
      try {
        scheduledFor = checkSlot(store, input.scheduledFor, now);
      } catch (err) {
        if (err instanceof ScheduleError) throw new BadRequestException(err.message);
        throw err;
      }
    }
    // Bairro da lista escolhido (por bairro ou "bairro e distância"): vale a taxa do bairro, sem medir a distância.
    const byZone = !!input.zoneId && usesZones(store.deliveryFeeMode);
    const distance = input.type === 'DELIVERY' && !zoneless && !byZone ? this.distanceFor(store, input.location) : null;
    if (input.type === 'DELIVERY' && byZone && input.city?.trim()) {
      const zone = zones.find((z) => z.id === input.zoneId);
      // Bairro sem cidade numa loja sem cidade cadastrada: não há o que conferir.
      if (zone && zoneCity(zone, store.city) && !sameCity(zoneCity(zone, store.city), input.city)) {
        throw new BadRequestException(`O bairro ${zone.name} é de ${zoneCity(zone, store.city)}, não de ${input.city.trim()}. Escolha um bairro desta cidade.`);
      }
    }
    if (input.type === 'DELIVERY' && !zoneless && !distance && !input.zoneId && this.publicDistance(store)) {
      throw new BadRequestException(
        zones.some((z) => z.active) && usesZones(store.deliveryFeeMode)
          ? 'Escolha o bairro da lista ou informe rua, número e bairro para calcular a entrega pela distância.'
          : 'Informe rua, número e bairro (ou toque em "Usar minha localização") para calcular a entrega.',
      );
    }

    let priced;
    try {
      priced = priceOrder(
        {
          type: zoneless ? 'PICKUP' : input.type,
          zoneId: input.zoneId,
          distanceFeeCents: distance?.feeCents,
          paymentMethod: (input.paymentMethod as PaymentMethodCode | undefined) ?? ((store.paymentMethods.find((m) => !ONLINE_METHODS.includes(m)) ?? store.paymentMethods[0]) as PaymentMethodCode),
          // O troco é conferido depois do cupom, contra o total final.
          items: input.items,
        },
        zoneless ? { ...store, acceptsPickup: true } : store,
        menu,
        usesZones(store.deliveryFeeMode) ? zones : [],
      );
    } catch (err) {
      if (err instanceof OrderValidationError) throw new BadRequestException(err.message);
      throw err;
    }

    const items = priced.items.map((i) => ({ productId: i.productId, totalCents: i.totalCents, promo: i.listUnitPriceCents > i.unitPriceCents }));
    const base = { now, subtotalCents: priced.subtotalCents, items, deliveryFeeCents: priced.deliveryFeeCents, orderType: input.type };

    // Cupom pelo código que o cliente digitou: o da loja ou o de uma campanha da rede de que a loja participa.
    let coupon: {
      id: string | null;
      campaignId: string | null;
      code: string;
      discountCents: number;
      /** Parte do desconto bancada pela Restora360 (campanha). */
      platformCents: number;
      fundedBy: 'RESTAURANT' | 'PLATFORM' | 'MIXED';
      label: string;
      promoExcluded: boolean;
    } | null = null;
    const code = input.couponCode?.trim().toUpperCase();
    if (code) {
      const c = await this.prisma.coupon.findUnique({ where: { tenantId_code: { tenantId, code } } });
      const campaign = !c ? await this.campaigns.findCoupon(tenantId, code) : null;
      try {
        if (c && c.fundedBy === 'RESTAURANT') {
          const productNames = await this.couponProductNames(tenantId, c.productIds);
          const discountCents = couponDiscount(c, { ...base, productNames, ...(await this.couponUses(tenantId, c, 'couponId', phone)) });
          const counted = c.productIds.length ? items.filter((i) => c.productIds.includes(i.productId)) : items;
          coupon = {
            id: c.id,
            campaignId: null,
            code: c.code,
            discountCents,
            platformCents: 0,
            fundedBy: 'RESTAURANT',
            label: couponLabel(c, productNames),
            promoExcluded: c.type !== 'FREE_DELIVERY' && !c.combinesWithPromo && counted.some((i) => i.promo),
          };
        } else if (campaign) {
          const discountCents = couponDiscount(campaignRule(campaign), { ...base, ...(await this.campaigns.uses(tenantId, campaign, phone)) });
          coupon = {
            id: null,
            campaignId: campaign.id,
            code,
            discountCents,
            platformCents: platformPart(discountCents, campaign.platformShareBps),
            fundedBy: fundedByShare(campaign.platformShareBps),
            label: couponLabel(campaign),
            promoExcluded: campaign.type !== 'FREE_DELIVERY' && !campaign.combinesWithPromo && items.some((i) => i.promo),
          };
        } else {
          throw new BadRequestException('Cupom não encontrado. Confira o código.');
        }
      } catch (err) {
        if (err instanceof CouponError) throw new BadRequestException(err.message);
        throw err;
      }
    }

    // Fidelidade (bancada pelo restaurante): clube, indicação e prêmio trocado por pontos.
    const loyalty = await this.loyaltyFor(tenantId, input, phone, priced, coupon?.discountCents ?? 0);

    // Impulso Restora360: entra sozinho, o maior que se encaixar, e soma com o cupom do restaurante.
    let boost: { id: string; label: string; discountCents: number } | null = null;
    const boosts = await this.prisma.coupon.findMany({ where: { tenantId, fundedBy: 'PLATFORM', active: true } });
    for (const b of boosts) {
      try {
        const d = couponDiscount(b, { ...base, ...(await this.couponUses(tenantId, b, 'platformCouponId', phone)) });
        if (d > 0 && (!boost || d > boost.discountCents)) {
          boost = { id: b.id, label: couponLabel(b, await this.couponProductNames(tenantId, b.productIds)), discountCents: d };
        }
      } catch (err) {
        if (!(err instanceof CouponError)) throw err;
      }
    }
    // Os dois descontos juntos nunca passam do valor do pedido.
    if (boost) boost.discountCents = Math.min(boost.discountCents, priced.totalCents - (coupon?.discountCents ?? 0) - loyalty.totalCents);
    if (boost && boost.discountCents <= 0) boost = null;

    // Cashback por último: é dinheiro do cliente e cobre o que sobrou depois de todos os descontos.
    const left = priced.totalCents - (coupon?.discountCents ?? 0) - loyalty.totalCents - (boost?.discountCents ?? 0);
    const cashback = await this.cashbackQuote(tenantId, input, phone, priced.subtotalCents, left);
    const fid = { ...loyalty, cashbackCents: cashback.usedCents, cashback, totalCents: loyalty.totalCents + cashback.usedCents };

    const totalCents = left - cashback.usedCents;
    if (input.paymentMethod === 'CASH_ON_DELIVERY' && input.changeForCents != null && input.changeForCents < totalCents) {
      throw new BadRequestException(`O troco precisa ser para um valor maior que o total (R$ ${(totalCents / 100).toFixed(2).replace('.', ',')}).`);
    }
    const fidQuote = { ...fid, confirmNeeded: !!phone && !input.confirmed };
    return { priced, costOf, coupon, boost, loyalty: fidQuote, totalCents, scheduledFor, distance };
  }

  /**
   * Saldo de cashback do cliente (pelo telefone) e quanto vai usar neste pedido, se pediu.
   * No pagamento online sobra pelo menos R$ 5,00 para cobrar (o Asaas não cobra valores muito baixos).
   */
  private async cashbackQuote(
    tenantId: string,
    input: { useCashback?: boolean; paymentMethod?: PaymentMethod; confirmed?: boolean },
    phone: string | null,
    subtotalCents: number,
    leftCents: number,
  ) {
    const program = await loyaltyProgram(this.prisma, tenantId);
    const off = { enabled: false, balanceCents: 0, usedCents: 0, bps: 0, minOrderCents: 0, note: null as string | null };
    if (!program.cashbackEnabled) return off;
    const info = { ...off, enabled: true, bps: program.cashbackBps, minOrderCents: program.cashbackMinOrderCents };
    // Saldo de cashback só para quem confirmou o número pelo WhatsApp.
    if (phone && !input.confirmed) return { ...info, note: input.useCashback ? CONFIRM_TO_USE : null };
    const customer = phone ? await this.prisma.customer.findUnique({ where: { tenantId_phone: { tenantId, phone } }, select: { id: true } }) : null;
    if (!customer) return info;
    const balanceCents = await cashbackBalance(this.prisma, tenantId, customer.id, program.cashbackExpireDays);
    if (!input.useCashback || balanceCents <= 0) return { ...info, balanceCents };
    const online = !!input.paymentMethod && ONLINE_METHODS.includes(input.paymentMethod);
    const usedCents = cashbackToUse(balanceCents, subtotalCents, program.cashbackMinOrderCents, leftCents - (online ? 500 : 0));
    let note: string | null = null;
    if (subtotalCents < program.cashbackMinOrderCents) note = `O cashback vale em pedidos a partir de R$ ${(program.cashbackMinOrderCents / 100).toFixed(2).replace('.', ',')}.`;
    else if (usedCents < balanceCents && online) note = 'No pagamento online fica pelo menos R$ 5,00 para pagar. O resto do saldo fica para o próximo pedido.';
    return { ...info, balanceCents, usedCents, note };
  }

  /**
   * Descontos da fidelidade para este carrinho. O prêmio só com telefone (é pelo telefone que achamos os pontos).
   * A indicação só vale para quem nunca pediu na loja e não pode ser o próprio cliente.
   */
  private async loyaltyFor(
    tenantId: string,
    input: { rewardId?: string; referralCode?: string; confirmed?: boolean },
    phone: string | null,
    priced: ReturnType<typeof priceOrder>,
    couponCents: number,
  ) {
    const program = await loyaltyProgram(this.prisma, tenantId);
    const customer = phone
      ? await this.prisma.customer.findUnique({ where: { tenantId_phone: { tenantId, phone } }, select: { id: true, referredById: true } })
      : null;
    const [balance, earned, levels] = customer
      ? await Promise.all([
          // Saldo de pontos só para quem confirmou o número: só o telefone não basta para ver ou gastar.
          program.enabled && input.confirmed ? pointsBalance(this.prisma, tenantId, customer.id, program.expireDays) : 0,
          program.clubEnabled ? earnedLastYear(this.prisma, tenantId, customer.id) : 0,
          program.clubEnabled ? this.prisma.clubLevel.findMany({ where: { tenantId } }) : [],
        ])
      : [0, 0, []];
    const level = program.clubEnabled ? levelFor(levels, earned) : null;

    let reward = null;
    if (input.rewardId) {
      if (!program.enabled) throw new BadRequestException('Esta loja não está trocando pontos no momento.');
      if (!phone) throw new BadRequestException('Informe seu telefone para usar seus pontos.');
      if (!input.confirmed) throw new BadRequestException(CONFIRM_TO_USE);
      reward = await this.prisma.loyaltyReward.findFirst({ where: { id: input.rewardId, tenantId } });
      if (!reward) throw new BadRequestException('Prêmio não encontrado.');
    }

    // Indique e Ganhe: o código de quem indicou, para quem ainda não pediu nesta loja.
    let referral: { discountCents: number; minOrderCents: number } | null = null;
    let referrerId: string | null = null;
    let referralNote: string | null = null;
    const refCode = input.referralCode?.trim().toUpperCase();
    if (program.referralEnabled && refCode) {
      const referrer = await this.prisma.customer.findUnique({ where: { tenantId_referralCode: { tenantId, referralCode: refCode } }, select: { id: true, phone: true } });
      const previous = customer ? await this.prisma.order.count({ where: { customerId: customer.id, status: { not: 'CANCELLED' } } }) : 0;
      if (!referrer) referralNote = 'Código de indicação não encontrado.';
      else if (phone && referrer.phone === phone) referralNote = 'Você não pode usar o seu próprio link de indicação.';
      else if (previous > 0) referralNote = 'O desconto de indicação é só para o primeiro pedido na loja.';
      else if (couponCents > 0) referralNote = 'O desconto de indicação não soma com cupom.';
      else if (priced.subtotalCents < program.referralMinOrderCents) {
        referralNote = `O desconto de indicação vale em pedidos a partir de R$ ${(program.referralMinOrderCents / 100).toFixed(2).replace('.', ',')}.`;
      } else {
        referral = { discountCents: program.referralFriendCents, minOrderCents: program.referralMinOrderCents };
        referrerId = referrer.id;
      }
    }

    let result;
    try {
      result = loyaltyDiscounts(
        {
          subtotalCents: priced.subtotalCents,
          deliveryFeeCents: priced.deliveryFeeCents,
          items: priced.items.map((i) => ({ productId: i.productId, basePriceCents: i.unitPriceCents - i.options.reduce((s, o) => s + o.priceCents, 0) })),
          remainingCents: priced.totalCents - couponCents,
          hasCoupon: couponCents > 0,
        },
        { level, reward, balance, referral },
      );
    } catch (err) {
      if (err instanceof LoyaltyError) throw new BadRequestException(err.message);
      throw err;
    }
    return {
      ...result,
      balance,
      levelName: result.clubDiscountCents > 0 ? level!.name : null,
      level: level ? { name: level.name, discountBps: level.discountBps, freeDelivery: level.freeDelivery } : null,
      clubBlockedByCoupon: !!level && couponCents > 0,
      reward: reward && result.rewardDiscountCents > 0 ? { id: reward.id, name: reward.name } : null,
      referrerId: result.referralDiscountCents > 0 ? referrerId : null,
      referralNote,
      pointsEnabled: program.enabled,
    };
  }

  /**
   * Os usos do cupom são contados antes da transação do pedido. Sem trava, vários pedidos enviados ao mesmo tempo
   * passavam todos pelo limite (ex.: cupom de 1 uso aceito em 5 pedidos). Aqui a linha do cupom (ou da campanha)
   * fica travada até o pedido ser gravado, e os usos são contados de novo: o segundo pedido espera e vê o primeiro.
   */
  private async recheckCouponLimits(
    tx: Prisma.TransactionClient,
    tenantId: string,
    phone: string | null,
    coupon: { id: string | null; campaignId: string | null } | null,
    boost: { id: string } | null,
  ) {
    type Limits = { max_uses: number | null; max_uses_per_customer: number | null; first_order_only: boolean };
    const checks: { limits: Limits | undefined; where: Prisma.OrderWhereInput; boost: boolean }[] = [];
    const notCancelled = { status: { not: 'CANCELLED' as const } };
    if (coupon?.id) {
      const [l] = await tx.$queryRaw<Limits[]>`SELECT max_uses, max_uses_per_customer, first_order_only FROM coupons WHERE id = ${coupon.id}::uuid FOR UPDATE`;
      checks.push({ limits: l, where: { tenantId, couponId: coupon.id, ...notCancelled }, boost: false });
    }
    if (coupon?.campaignId) {
      const [l] = await tx.$queryRaw<Limits[]>`SELECT max_uses, max_uses_per_customer, first_order_only FROM campaigns WHERE id = ${coupon.campaignId}::uuid FOR UPDATE`;
      checks.push({ limits: l, where: { campaignId: coupon.campaignId, ...notCancelled }, boost: false });
    }
    if (boost) {
      const [l] = await tx.$queryRaw<Limits[]>`SELECT max_uses, max_uses_per_customer, first_order_only FROM coupons WHERE id = ${boost.id}::uuid FOR UPDATE`;
      checks.push({ limits: l, where: { tenantId, platformCouponId: boost.id, ...notCancelled }, boost: true });
    }
    for (const { limits, where, boost: isBoost } of checks) {
      if (!limits) continue;
      const tooMany = async () => {
        if (limits.max_uses != null && (await tx.order.count({ where })) >= limits.max_uses) return true;
        if (phone && limits.max_uses_per_customer != null && (await tx.order.count({ where: { ...where, customerPhone: phone } })) >= limits.max_uses_per_customer) return true;
        if (phone && limits.first_order_only && (await tx.order.count({ where: { tenantId, customerPhone: phone, ...notCancelled } })) > 0) return true;
        return false;
      };
      if (await tooMany()) {
        throw new ConflictException(
          isBoost
            ? 'O desconto da Restora360 acabou de esgotar. Confira o pedido e tente de novo.'
            : 'Este cupom acabou de atingir o limite de uso. Confira o pedido e tente de novo sem ele.',
        );
      }
    }
  }

  /** Usos do cupom (ou do impulso) em pedidos não cancelados: no total, por este telefone e se o cliente já pediu. */
  private async couponUses(tenantId: string, c: { id: string; firstOrderOnly: boolean }, field: 'couponId' | 'platformCouponId', phone: string | null) {
    const used = { tenantId, [field]: c.id, status: { not: 'CANCELLED' as const } };
    const [usesTotal, usesByCustomer, customerOrders] = await Promise.all([
      this.prisma.order.count({ where: used }),
      phone ? this.prisma.order.count({ where: { ...used, customerPhone: phone } }) : null,
      phone && c.firstOrderOnly ? this.prisma.order.count({ where: { tenantId, customerPhone: phone, status: { not: 'CANCELLED' } } }) : null,
    ]);
    return { usesTotal, usesByCustomer, customerHasOrders: customerOrders == null ? null : customerOrders > 0 };
  }

  /** Nomes dos produtos de um cupom de produto (para o rótulo e as mensagens). */
  private async couponProductNames(tenantId: string, ids: string[]) {
    if (!ids.length) return [];
    const products = await this.prisma.product.findMany({ where: { tenantId, id: { in: ids } }, select: { name: true } });
    return products.map((p) => p.name);
  }

  /** Conta do carrinho antes de fechar: subtotal, taxa, promoções e cupom, calculados pelo servidor. */
  async quotePublicOrder(slug: string, dto: QuoteOrderDto & { address?: Partial<AddressInputDto> }, customerToken?: string, staff?: PhoneStaff) {
    const store = this.forStaff(await this.findPublicStore(slug), staff);
    this.assertDigitalMenuOpen(store, staff);
    const phone = dto.phone ? normalizePhone(dto.phone) : null;
    const confirmed = !!phone && readCustomerToken(customerToken, store.tenantId, customerSecret()) === phone;
    // Antes de escolher o bairro a taxa ainda não existe: calcula sem ela.
    // Pedido por telefone na taxa por distância: o ponto sai do endereço digitado (o atendente não tem o GPS do cliente).
    const location = staff && dto.type === 'DELIVERY' ? await this.staffPoint(slug, store, { ...dto, ...dto.address }) : { lat: dto.lat, lng: dto.lng };
    const zoned = !!dto.zoneId && usesZones(store.deliveryFeeMode);
    const zoneless = dto.type === 'DELIVERY' && !zoned && !(isGeoPoint(location) && this.publicDistance(store));
    const { priced, coupon, boost, loyalty, totalCents, distance } = await this.quoteFor(
      store,
      { ...dto, city: dto.address?.city, location, confirmed },
      phone,
      zoneless,
    );
    return {
      subtotalCents: priced.subtotalCents,
      promoDiscountCents: priced.promoDiscountCents,
      deliveryFeeCents: priced.deliveryFeeCents,
      discountCents: coupon?.discountCents ?? 0,
      coupon: coupon ? { code: coupon.code, label: coupon.label, discountCents: coupon.discountCents, promoExcluded: coupon.promoExcluded } : null,
      /** Desconto especial automático (impulso Restora360). */
      platformDiscountCents: boost?.discountCents ?? 0,
      loyalty: {
        points: loyalty.balance,
        level: loyalty.level,
        clubDiscountCents: loyalty.clubDiscountCents,
        clubBlockedByCoupon: loyalty.clubBlockedByCoupon,
        reward: loyalty.reward ? { ...loyalty.reward, discountCents: loyalty.rewardDiscountCents, points: loyalty.pointsSpent } : null,
        referralDiscountCents: loyalty.referralDiscountCents,
        referralNote: loyalty.referralNote,
        cashback: loyalty.cashback,
        totalCents: loyalty.totalCents,
        /** Tem telefone, mas não confirmou o WhatsApp: pontos e cashback ficam escondidos até confirmar. */
        confirmNeeded: loyalty.confirmNeeded,
      },
      totalCents,
      zonePending: zoneless,
      distanceMeters: distance?.meters ?? null,
    };
  }

  /**
   * Pedido por telefone: o atendente lança no PDV pela mesma regra do cardápio (preço, taxa, cupom,
   * Pix/cartão online ou pagar no local). Se a ligação está acontecendo, a loja está atendendo:
   * não trava pelo horário. Agendamento e fidelidade por código ficam só no cardápio.
   */
  private forStaff<S extends { isOpen: boolean; paymentMethods: PaymentMethod[] }>(store: S, staff?: PhoneStaff): S {
    if (!staff) return store;
    // No telefone o caixa sempre recebe no local (dinheiro ou maquininha), mesmo que o cardápio online só aceite Pix.
    // Pix e cartão online seguem exigindo a conta Asaas (conferido ao criar a cobrança).
    // Fiado só pelo atendente (cliente conhecido, a dívida vai para a conta dele no PDV > Fiado).
    const methods = [...new Set<PaymentMethod>([...store.paymentMethods, 'PIX', 'CREDIT_CARD', 'CASH_ON_DELIVERY', 'CARD_ON_DELIVERY', 'FIADO'])];
    return { ...store, isOpen: true, paymentMethods: methods };
  }

  /**
   * "Fechar cardápio digital" (Home): recusa pedido novo do site, para agora ou agendado, antes de criar
   * pedido ou cobrança. Vale mesmo com o carrinho aberto antes de fechar. Pedido por telefone (staff) não trava.
   */
  private assertDigitalMenuOpen(store: { digitalMenuPaused: boolean }, staff?: PhoneStaff) {
    if (!staff && store.digitalMenuPaused) throw new BadRequestException(DIGITAL_MENU_PAUSED_MESSAGE);
  }

  /** Taxa por distância no pedido por telefone: localiza o endereço digitado no mapa. Sem mapa ou não achado: erro claro. */
  private async staffPoint(
    slug: string,
    store: Awaited<ReturnType<OrdersService['findPublicStore']>>,
    a: { lat?: number; lng?: number; street?: string; number?: string; neighborhood?: string; postalCode?: string; zoneId?: string; city?: string },
  ): Promise<Partial<GeoPoint>> {
    if (isGeoPoint({ lat: a.lat, lng: a.lng })) return { lat: a.lat, lng: a.lng };
    // Bairro da lista escolhido: a taxa é a do bairro, não precisa achar o endereço no mapa.
    if (a.zoneId && usesZones(store.deliveryFeeMode)) return { lat: undefined, lng: undefined };
    if (!this.publicDistance(store) || !a.street?.trim() || !a.number?.trim()) return { lat: undefined, lng: undefined };
    const fee = await this.deliveryFee(slug, { street: a.street, number: a.number, neighborhood: a.neighborhood, postalCode: a.postalCode, city: a.city });
    return { lat: fee.lat, lng: fee.lng };
  }

  async createPublicOrder(slug: string, dto: CreateOrderDto, staff?: PhoneStaff) {
    const store = this.forStaff(await this.findPublicStore(slug), staff);
    const tenantId = store.tenantId;
    const phone = normalizePhone(dto.customer.phone);
    if (!phone) throw new BadRequestException('Informe um telefone com DDD.');
    // Mesmo pedido mandado de novo (a resposta se perdeu, toque duplo): devolve o que já foi criado, sem outro Pix.
    const requestKey = dto.requestKey ? `${staff ? 'fone' : 'loja'}:${phone}:${dto.requestKey}` : null;
    const repeated = await this.orderByRequestKey(tenantId, requestKey);
    if (repeated) return { ...(await this.getTracking(repeated.trackingCode)), preferencesPending: false };
    // Fatura da Restora360 em atraso (se o bloqueio está ligado no admin): nem site, nem telefone.
    await this.salesLock.assertNotOverdue(tenantId, staff ? 'STAFF' : 'CUSTOMER');
    // Pedido por telefone: só com o caixa de hoje aberto (o site não depende do caixa).
    if (staff) await this.salesLock.assertCashOpen(tenantId, 'STAFF');
    // Loja fechada: nem para agora, nem agendado, nem por telefone.
    await this.salesLock.assertStoreOpen(tenantId, staff ? 'STAFF' : 'CUSTOMER');
    // Depois da repetição: um pedido aceito antes de fechar devolve o mesmo; pedido novo fica recusado.
    this.assertDigitalMenuOpen(store, staff);
    // Plano grátis no limite do mês e sem pagamento: só pedido novo do cardápio digital é recusado.
    if (!staff && (await this.freePlan.blocksNewOrder(tenantId))) throw new BadRequestException(DIGITAL_MENU_PAUSED_MESSAGE);
    if (dto.type === 'DELIVERY' && !dto.address) throw new BadRequestException('Informe o endereço de entrega.');
    if (staff && dto.scheduledFor) throw new BadRequestException('Pedido por telefone sai para agora. Para agendar, use o cardápio digital.');
    const birthday = birthdayData(dto.customer.birthDay, dto.customer.birthMonth);

    const zoned = !!dto.address?.zoneId && usesZones(store.deliveryFeeMode);
    const checked = dto.type === 'DELIVERY' && dto.address && !zoned
      ? staff
        ? { point: await this.staffPoint(slug, store, dto.address), unverified: false }
        : await this.checkedLocation(store, dto.address)
      : null;
    const location = checked?.point ?? null;
    // Número confirmado pelo WhatsApp: só assim usa pontos e cashback (e muda um cadastro que já existe).
    const verified = readCustomerToken(dto.customer.token, tenantId, customerSecret()) === phone;
    const { priced, costOf, coupon, boost, loyalty, totalCents, scheduledFor, distance } = await this.quoteFor(
      store,
      { ...dto, zoneId: dto.address?.zoneId, city: dto.address?.city, location, confirmed: verified },
      phone,
    );

    if (dto.paymentMethod === 'FIADO' && !staff) throw new BadRequestException('Forma de pagamento não aceita por esta loja.');
    const onlineMethod = ONLINE_METHODS.includes(dto.paymentMethod);
    // Desconto de 100%: não há o que cobrar. O pedido entra direto, sem Pix de R$ 0,00 (o Asaas recusa).
    const free = onlineMethod && totalCents === 0;
    const online = onlineMethod && !free;
    const gateway = online ? await this.payments.gatewayFor(tenantId) : null;
    const card = dto.paymentMethod === 'CREDIT_CARD';
    if (online && !gateway) throw new BadRequestException(`Esta loja ainda não recebe ${card ? 'cartão' : 'Pix'} pelo site. Escolha pagar na entrega.`);
    const document = normalizeDocument(dto.customer.document);
    if (gateway?.requiresDocument && !document) throw new BadRequestException(`Informe um CPF válido para pagar com ${card ? 'cartão' : 'Pix'}.`);
    const known = gateway ? await this.prisma.customer.findUnique({ where: { tenantId_phone: { tenantId, phone } } }) : null;
    const charge = gateway
      ? await this.charge(gateway, {
          amountCents: totalCents,
          method: card ? 'CREDIT_CARD' : 'PIX',
          allowPixInvoiceFallback: !card,
          description: `Pedido ${store.displayName}`,
          // Comissão da Restora360: o Asaas separa na hora (split) e o resto cai na conta do restaurante.
          platformFeeCents: gateway.canSplit ? await this.commission.feeFor(tenantId, totalCents) : 0,
          customer: {
            name: dto.customer.name.trim(),
            phone,
            document,
            gatewayCustomerId: known?.document === document && known?.gatewayCustomerId ? known.gatewayCustomerId : null,
          },
        })
      : null;

    let preferencesPending = false;
    const order = await this.withOrderNumber(tenantId, async (tx, number) => {
      if (gateway) await this.payments.assertSameAccount(tx, tenantId, gateway);
      if (staff) await this.salesLock.holdCashOpen(tx, tenantId, 'STAFF');
      // Cupom com limite de uso: confere de novo com o cupom travado (pedidos ao mesmo tempo não passam do limite).
      await this.recheckCouponLimits(tx, tenantId, phone, coupon, boost);
      // Cadastro: número novo grava nome, aniversário e a escolha de ofertas. Número que já existe só muda
      // com o WhatsApp confirmado (digitar o número de outra pessoa não altera o cadastro dela).
      const existing = await tx.customer.findUnique({ where: { tenantId_phone: { tenantId, phone } }, select: { id: true } });
      const canEdit = !existing || verified;
      const payment = {
        ...(document ? { document } : {}),
        ...(charge?.gatewayCustomerId ? { gatewayCustomerId: charge.gatewayCustomerId } : {}),
      };
      const customer = await tx.customer.upsert({
        where: { tenantId_phone: { tenantId, phone } },
        update: canEdit ? { ...birthday, name: dto.customer.name.trim(), ...payment } : payment,
        create: { tenantId, phone, name: dto.customer.name.trim(), document, gatewayCustomerId: charge?.gatewayCustomerId ?? null, ...birthday },
      });
      if (canEdit) await applyConsent(tx, customer, dto.customer.marketingOptIn, 'CHECKOUT');
      else preferencesPending = dto.customer.marketingOptIn === true || 'birthDay' in birthday;
      // Prêmio e cashback: confere o saldo de novo com o cliente travado (dois pedidos ao mesmo tempo não gastam o mesmo saldo).
      if (loyalty.pointsSpent > 0 || loyalty.cashbackCents > 0) {
        await tx.$queryRaw`SELECT id FROM customers WHERE id = ${customer.id}::uuid FOR UPDATE`;
      }
      if (loyalty.pointsSpent > 0) {
        const balance = await pointsBalance(tx, tenantId, customer.id);
        if (balance < loyalty.pointsSpent) throw new BadRequestException('Seus pontos mudaram. Confira o prêmio e tente de novo.');
      }
      if (loyalty.cashbackCents > 0) {
        const balance = await cashbackBalance(tx, tenantId, customer.id);
        if (balance < loyalty.cashbackCents) throw new BadRequestException('Seu saldo de cashback mudou. Confira o pedido e tente de novo.');
      }
      if (loyalty.referrerId && !customer.referredById) {
        await tx.customer.update({ where: { id: customer.id }, data: { referredById: loyalty.referrerId } });
      }
      await ensureReferralCode(tx, tenantId, customer);
      const status: OrderStatus = online ? 'AWAITING_PAYMENT' : 'PAID';
      const created = await tx.order.create({
        data: {
          tenantId,
          number,
          trackingCode: trackingCode(),
          requestKey,
          customerId: customer.id,
          type: dto.type,
          status,
          customerName: dto.customer.name.trim(),
          customerPhone: phone,
          customerVerified: verified,
          addressStreet: dto.type === 'DELIVERY' ? dto.address!.street.trim() : null,
          addressNumber: dto.type === 'DELIVERY' ? dto.address!.number.trim() : null,
          addressComplement: dto.type === 'DELIVERY' ? dto.address!.complement?.trim() || null : null,
          addressPostalCode: dto.type === 'DELIVERY' ? dto.address?.postalCode?.replace(/\D/g, '') : null,
          addressReference: dto.type === 'DELIVERY' ? dto.address!.reference?.trim() || null : null,
          // Sem cidade digitada: a do bairro escolhido (ou a da loja).
          addressCity: dto.type === 'DELIVERY' ? dto.address!.city?.trim() || (priced.zone ? zoneCity(priced.zone, store.city) || null : null) : null,
          viaPhone: !!staff,
          // O motoboy vê o telefone inteiro neste pedido: o código de entrega é sorteado.
          deliveryCode: staff && dto.type === 'DELIVERY' ? randomDeliveryCode(phone) : null,
          customerDocument: staff ? document : null,
          waiterName: staff?.name ?? null,
          deliveryZoneId: priced.zone?.id ?? null,
          // Taxa por distância: o bairro é o que o cliente digitou; o ponto já serve para o mapa do motoboy.
          deliveryZoneName: priced.zone?.name ?? (distance ? dto.address?.neighborhood?.trim() || null : null),
          deliveryDistanceMeters: distance?.meters ?? null,
          ...(distance ? { destinationLat: distance.location.lat, destinationLng: distance.location.lng } : {}),
          notes: dto.notes?.trim() || null,
          subtotalCents: priced.subtotalCents,
          promoDiscountCents: priced.promoDiscountCents,
          discountCents: coupon?.discountCents ?? 0,
          couponId: coupon?.id ?? null,
          couponCode: coupon?.code ?? null,
          couponFundedBy: coupon?.fundedBy ?? null,
          campaignId: coupon?.campaignId ?? null,
          couponPlatformCents: coupon?.platformCents ?? 0,
          platformFeeCents: charge?.platformFeeCents ?? 0,
          platformDiscountCents: boost?.discountCents ?? 0,
          platformCouponId: boost?.id ?? null,
          loyaltyDiscountCents: loyalty.totalCents,
          rewardId: loyalty.reward?.id ?? null,
          rewardName: loyalty.reward?.name ?? null,
          rewardDiscountCents: loyalty.rewardDiscountCents,
          pointsSpent: loyalty.pointsSpent,
          clubLevelName: loyalty.levelName,
          clubDiscountCents: loyalty.clubDiscountCents,
          referralDiscountCents: loyalty.referralDiscountCents,
          cashbackUsedCents: loyalty.cashbackCents,
          deliveryFeeCents: priced.deliveryFeeCents,
          totalCents: totalCents,
          paymentMethod: dto.paymentMethod,
          changeForCents: dto.paymentMethod === 'CASH_ON_DELIVERY' ? (dto.changeForCents ?? null) : null,
          scheduledFor,
          utmSource: dto.utmSource || null,
          utmCampaign: dto.utmCampaign || null,
          items: {
            create: priced.items.map((i) => ({
              productId: i.productId,
              name: i.name,
              unitPriceCents: i.unitPriceCents,
              listUnitPriceCents: i.listUnitPriceCents,
              // CMV teórico pela ficha técnica (produto + adicionais), congelado no momento da venda.
              unitCostCents: costOf(i.productId, i.options.map((o) => o.optionId)),
              quantity: i.quantity,
              notes: i.notes,
              totalCents: i.totalCents,
              options: { create: i.options.map((o) => ({ optionId: o.optionId, groupName: o.groupName, name: o.name, priceCents: o.priceCents })) },
            })),
          },
          statusHistory: {
            create: {
              status,
              userId: staff?.userId ?? null,
              note: [
                staff ? `Pedido por telefone${staff.name ? ` · ${staff.name}` : ''}` : null,
                online ? 'Aguardando pagamento' : free ? 'Nada a pagar (desconto de 100%)' : dto.paymentMethod === 'FIADO' ? 'Fiado (na conta do cliente)' : dto.type === 'PICKUP' ? 'Pagamento na retirada' : 'Pagamento na entrega',
                scheduledFor ? `Agendado para ${scheduleLabel(scheduledFor, storeTimezone(store))}` : null,
                checked?.unverified && distance ? `Taxa pela localização do cliente (${formatDistance(distance.meters)}): o endereço não foi achado no mapa, confira antes de despachar` : null,
              ].filter(Boolean).join(' · '),
            },
          },
          payments: {
            create: {
              tenantId,
              provider: gateway ? gateway.name : 'offline',
              method: dto.paymentMethod,
              amountCents: totalCents,
              ...(free ? { status: 'PAID' as const, paidAt: new Date() } : {}),
              externalId: charge?.externalId ?? null,
              pixCopyPaste: charge?.pixCopyPaste ?? null,
              pixQrImage: charge?.pixQrImage ?? null,
              checkoutUrl: charge?.checkoutUrl ?? null,
              expiresAt: charge?.expiresAt ?? null,
            },
          },
        },
      });
      if (loyalty.pointsSpent > 0) {
        await tx.loyaltyTransaction.create({
          data: { tenantId, customerId: customer.id, points: -loyalty.pointsSpent, kind: 'REDEEM', orderId: created.id, note: `${loyalty.reward!.name} · pedido #${number}` },
        });
      }
      if (loyalty.cashbackCents > 0) {
        await tx.cashbackTransaction.create({
          data: { tenantId, customerId: customer.id, cents: -loyalty.cashbackCents, kind: 'USE', orderId: created.id, note: `Pedido #${number}` },
        });
      }
      if (!online) await this.publishReceived(tx, created.id, tenantId, totalCents, dto.paymentMethod);
      return created;
    })
      .catch(nullIfRepeated)
      .catch(async (e) => {
        if (e instanceof AccountChangedError) await this.dropCharge(gateway, charge?.externalId);
        throw e;
      });

    if (!order) {
      // A mesma chave chegou duas vezes ao mesmo tempo: fica o pedido que gravou primeiro; o Pix desta tentativa é cancelado.
      if (gateway && charge?.externalId) await gateway.cancelCharge(charge.externalId).catch((e) => this.log.warn(`Cobrança repetida ${charge.externalId} não cancelada: ${(e as Error).message}`));
      return { ...(await this.getTracking((await this.firstByRequestKey(tenantId, requestKey)).trackingCode)), preferencesPending: false };
    }
    return { ...(await this.getTracking(order.trackingCode)), preferencesPending };
  }

  /** Pedido já criado com esta chave (pedido repetido pela tela). */
  orderByRequestKey(tenantId: string, requestKey: string | null) {
    if (!requestKey) return Promise.resolve(null);
    return this.prisma.order.findUnique({ where: { tenantId_requestKey: { tenantId, requestKey } }, select: { id: true, trackingCode: true, number: true, tabId: true } });
  }

  /** O pedido que venceu a corrida da mesma chave. */
  async firstByRequestKey(tenantId: string, requestKey: string | null) {
    const first = await this.orderByRequestKey(tenantId, requestKey);
    if (!first) throw new ConflictException('Tente novamente.');
    return first;
  }

  /** Página de acompanhamento: só quem tem o código vê. Não expõe dados de outros pedidos. */
  async getTracking(code: string) {
    await this.expireStale(new Date(), code);
    const order = await this.prisma.order.findUnique({
      where: { trackingCode: code },
      include: {
        items: { include: { options: true } },
        statusHistory: { orderBy: { createdAt: 'asc' }, select: { status: true, createdAt: true } },
        payments: { orderBy: { createdAt: 'desc' }, take: 1 },
        tenant: { select: { store: { select: { slug: true, displayName: true, whatsapp: true, estimatedMinutes: true, storeLat: true, storeLng: true, timezone: true, city: true } } } },
        batch: { select: { courier: { select: { name: true, lastLat: true, lastLng: true, lastLocationAt: true } } } },
        tip: true,
        deliveryAttempts: { where: { outcome: 'DELIVERED' }, orderBy: { createdAt: 'desc' }, take: 1, select: { courierName: true } },
        customer: { select: { id: true, referralCode: true } },
      },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    const loyalty = await this.trackingLoyalty(order);
    const payment = order.payments[0] ? await this.refillPixCode(order.payments[0]) : undefined;
    const delivered = order.deliveryAttempts[0];
    const feedbackOpen = this.feedbackOpen(order);
    // A posição da loja vai só no mapa (map.store), não no bloco da loja.
    const publicStore = order.tenant.store
      ? { slug: order.tenant.store.slug, displayName: order.tenant.store.displayName, whatsapp: order.tenant.store.whatsapp, estimatedMinutes: order.tenant.store.estimatedMinutes, timezone: storeTimezone(order.tenant.store) }
      : null;
    const tip = order.tip;
    const tipExpired = tip?.status === 'PENDING' && !!tip.expiresAt && tip.expiresAt < new Date();
    return {
      trackingCode: order.trackingCode,
      number: order.number,
      status: order.status,
      type: order.type,
      // Só no pedido por telefone (código sorteado). Vazio = os 4 últimos números do telefone.
      deliveryCode: order.viaPhone ? order.deliveryCode : null,
      createdAt: order.createdAt,
      scheduledFor: order.scheduledFor,
      customerName: order.customerName,
      address:
        order.type === 'DELIVERY'
          ? { street: order.addressStreet, number: order.addressNumber, complement: order.addressComplement, zone: order.deliveryZoneName }
          : null,
      items: order.items.map((i) => ({
        productId: i.productId,
        name: i.name,
        quantity: i.quantity,
        unitPriceCents: i.unitPriceCents,
        totalCents: i.totalCents,
        notes: i.notes,
        options: i.options.map((o) => ({ optionId: o.optionId, groupName: o.groupName, name: o.name, priceCents: o.priceCents })),
      })),
      subtotalCents: order.subtotalCents,
      promoDiscountCents: order.promoDiscountCents,
      discountCents: order.discountCents,
      couponCode: order.couponCode,
      platformDiscountCents: order.platformDiscountCents,
      loyaltyDiscountCents: order.loyaltyDiscountCents,
      rewardName: order.rewardName,
      rewardDiscountCents: order.rewardDiscountCents,
      pointsSpent: order.pointsSpent,
      clubLevelName: order.clubLevelName,
      clubDiscountCents: order.clubDiscountCents,
      referralDiscountCents: order.referralDiscountCents,
      cashbackUsedCents: order.cashbackUsedCents,
      loyalty,
      deliveryFeeCents: order.deliveryFeeCents,
      totalCents: order.totalCents,
      paymentMethod: order.paymentMethod,
      changeForCents: order.changeForCents,
      payment: payment
        ? {
            status: payment.status,
            pixCopyPaste: payment.status === 'PENDING' ? payment.pixCopyPaste : null,
            pixQrImage: payment.status === 'PENDING' ? payment.pixQrImage : null,
            pixCheckoutUrl: payment.status === 'PENDING' && payment.method === 'PIX' ? payment.checkoutUrl : null,
            // Checkout transparente: o cartão é digitado na própria loja, sem link para a página do gateway.
            cardForm: payment.status === 'PENDING' && payment.method === 'CREDIT_CARD',
            // Mercado Pago: o navegador troca o cartão por um token com esta chave pública.
            cardPublicKey: payment.status === 'PENDING' && payment.method === 'CREDIT_CARD' && payment.provider === 'mercadopago' ? await this.payments.cardPublicKey(order.tenantId) : null,
            expiresAt: payment.expiresAt,
            canSimulate: payment.provider === 'fake' && payment.method === 'PIX' && payment.status === 'PENDING' && this.fakeEnabled(),
          }
        : null,
      history: order.statusHistory,
      store: publicStore,
      // Só o primeiro nome do motoboy, enquanto o pedido está com ele.
      courierName: order.status === 'OUT_FOR_DELIVERY' && order.batch ? order.batch.courier.name.split(' ')[0] : null,
      courierLocation: liveCourierLocation(order.status, order.batch?.courier),
      map: trackingMap({ type: order.type, status: order.status, store: order.tenant.store, destinationLat: order.destinationLat, destinationLng: order.destinationLng }),
      deliveryIssue: order.status === 'READY' && !!order.deliveryIssue,
      rating: order.ratedAt
        ? { store: order.ratingStore!, delivery: order.ratingDelivery, comment: order.ratingComment, at: order.ratedAt }
        : null,
      canRate: feedbackOpen && !order.ratedAt,
      // Gorjeta só quando um motoboy da plataforma entregou (é para ele que o restaurante repassa).
      tipCourierName: delivered ? delivered.courierName.split(' ')[0] : null,
      canTip: feedbackOpen && !!delivered && tip?.status !== 'PAID',
      tip:
        tip && !tipExpired
          ? {
              status: tip.status,
              amountCents: tip.amountCents,
              pixCopyPaste: tip.status === 'PENDING' ? tip.pixCopyPaste : null,
              pixQrImage: tip.status === 'PENDING' ? tip.pixQrImage : null,
              expiresAt: tip.expiresAt,
              canSimulate: tip.provider === 'fake' && tip.status === 'PENDING' && this.fakeEnabled(),
            }
          : null,
    };
  }

  /**
   * Fidelidade na página do pedido: pontos deste pedido (ganhos ou a ganhar), saldo e o link de indicação do cliente.
   * Só quem tem o código secreto do pedido vê.
   */
  private async trackingLoyalty(order: {
    id: string;
    tenantId: string;
    channel: string;
    type: string;
    status: OrderStatus;
    totalCents: number;
    deliveryFeeCents: number;
    customerVerified: boolean;
    customer: { id: string; referralCode: string | null };
  }) {
    if (order.channel !== 'LOJA' || order.type === 'DINE_IN' || order.type === 'COUNTER') return null;
    const program = await loyaltyProgram(this.prisma, order.tenantId);
    if (!program.enabled && !program.referralEnabled && !program.cashbackEnabled) return null;
    // Saldo e código de indicação são do dono do número: só aparecem se o pedido foi feito com o WhatsApp confirmado.
    const verified = order.customerVerified;
    const cbEarned = program.cashbackEnabled
      ? await this.prisma.cashbackTransaction.findUnique({ where: { orderId_kind: { orderId: order.id, kind: 'EARN' } }, select: { cents: true } })
      : null;
    const cashback = program.cashbackEnabled
      ? {
          orderCents: order.status === 'CANCELLED' ? 0 : (cbEarned?.cents ?? cashbackFor(order.totalCents, order.deliveryFeeCents, program.cashbackBps)),
          earned: !!cbEarned,
          balanceCents: verified ? await cashbackBalance(this.prisma, order.tenantId, order.customer.id, program.cashbackExpireDays) : null,
          expireDays: program.cashbackExpireDays,
        }
      : null;
    const earned = await this.prisma.loyaltyTransaction.findUnique({ where: { orderId_kind: { orderId: order.id, kind: 'EARN' } }, select: { points: true } });
    const points = program.enabled && order.status !== 'CANCELLED' ? (earned?.points ?? pointsFor(order.totalCents, order.deliveryFeeCents, program.pointsPerReal)) : 0;
    return {
      pointsEnabled: program.enabled,
      orderPoints: points,
      orderPointsEarned: !!earned,
      balance: !verified ? null : program.enabled ? await pointsBalance(this.prisma, order.tenantId, order.customer.id, program.expireDays) : 0,
      referral: verified && program.referralEnabled && order.customer.referralCode
        ? { code: order.customer.referralCode, friendCents: program.referralFriendCents, referrerPoints: program.referralReferrerPoints, minOrderCents: program.referralMinOrderCents }
        : null,
      cashback,
    };
  }

  // ---------- Avaliação e gorjeta (depois de receber) ----------

  private feedbackOpen(order: { status: OrderStatus; deliveredAt: Date | null; updatedAt: Date }) {
    if (order.status !== 'COMPLETED') return false;
    const at = order.deliveredAt ?? order.updatedAt;
    return Date.now() - at.getTime() < FEEDBACK_DAYS * 24 * 60 * 60 * 1000;
  }

  /** O cliente avalia uma vez: restaurante (sempre) e entrega (só pedidos de entrega), de 1 a 5 estrelas. */
  async rate(code: string, dto: RateOrderDto) {
    const order = await this.prisma.order.findUnique({ where: { trackingCode: code } });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    if (!this.feedbackOpen(order)) throw new ConflictException('A avaliação abre quando o pedido é entregue.');
    if (order.type === 'DELIVERY' && !dto.delivery) throw new BadRequestException('Dê as estrelas da entrega também.');
    const { count } = await this.prisma.order.updateMany({
      where: { id: order.id, ratedAt: null },
      data: {
        ratingStore: dto.store,
        ratingDelivery: order.type === 'DELIVERY' ? dto.delivery : null,
        ratingComment: dto.comment?.trim() || null,
        ratedAt: new Date(),
      },
    });
    if (count === 0) throw new ConflictException('Este pedido já foi avaliado. Obrigado!');
    await this.events.publish(order.tenantId, 'pedido.avaliado', {
      orderId: order.id,
      store: dto.store,
      delivery: order.type === 'DELIVERY' ? dto.delivery : null,
    });
    return this.getTracking(code);
  }

  /** Gera o PIX da gorjeta. O dinheiro entra no caixa do restaurante, que repassa ao motoboy. */
  async createTip(code: string, dto: TipDto) {
    const order = await this.prisma.order.findUnique({
      where: { trackingCode: code },
      include: {
        tip: true,
        deliveryAttempts: { where: { outcome: 'DELIVERED' }, orderBy: { createdAt: 'desc' }, take: 1 },
        tenant: { select: { store: { select: { displayName: true } } } },
      },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    const delivered = order.deliveryAttempts[0];
    if (!this.feedbackOpen(order) || !delivered) throw new ConflictException('A gorjeta abre quando o motoboy entrega o pedido.');
    if (order.tip?.status === 'PAID') throw new ConflictException('A gorjeta deste pedido já foi paga. Obrigado!');

    const gateway = await this.payments.gatewayFor(order.tenantId);
    if (!gateway) throw new ConflictException('Esta loja ainda não recebe Pix pelo site.');
    // Um Pix novo substitui o anterior. Antes de gerar, confere o antigo no gateway: se já foi pago, dá a baixa
    // (o registro dele não pode ser trocado); se não, cancela. Sem conseguir cancelar, não gera outro: o cliente
    // ainda poderia pagar o antigo e o dinheiro cairia sem nenhum registro de gorjeta para conferir.
    const previous = order.tip;
    if (previous?.status === 'PENDING' && previous.externalId && previous.provider !== 'fake' && previous.provider === gateway.name) {
      let paid = false;
      try {
        paid = (await gateway.chargeStatus(previous.externalId)).paid;
        if (!paid) await gateway.cancelCharge(previous.externalId);
      } catch (e) {
        this.log.warn(`Não consegui conferir/cancelar o Pix antigo da gorjeta ${previous.externalId}: ${(e as Error).message}`);
        throw new ConflictException('Não deu para trocar o Pix da gorjeta agora. Tente de novo em instantes.');
      }
      if (paid) {
        await this.markTipPaid(previous.provider, previous.externalId);
        throw new ConflictException('A gorjeta deste pedido já foi paga. Obrigado!');
      }
    }
    const customer = order.customerId ? await this.prisma.customer.findUnique({ where: { id: order.customerId } }) : null;
    const document = normalizeDocument(dto.document) ?? customer?.document ?? null;
    if (gateway.requiresDocument && !document) throw new BadRequestException('Informe um CPF válido para pagar a gorjeta com Pix.');
    const charge = await this.charge(gateway, {
      amountCents: dto.amountCents,
      method: 'PIX',
      description: `Gorjeta para o entregador · ${order.tenant.store?.displayName ?? ''}`.trim(),
      customer: {
        name: order.customerName,
        phone: order.customerPhone,
        document,
        gatewayCustomerId: customer?.document === document ? customer?.gatewayCustomerId : null,
      },
    });
    const data = {
      courierId: delivered.courierId,
      amountCents: dto.amountCents,
      provider: gateway.name,
      status: 'PENDING' as const,
      externalId: charge.externalId,
      pixCopyPaste: charge.pixCopyPaste ?? null,
      pixQrImage: charge.pixQrImage ?? null,
      expiresAt: charge.expiresAt ?? null,
    };
    // Um registro por pedido: trocar o valor ou gerar de novo depois de vencer reaproveita o mesmo.
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.payments.assertSameAccount(tx, order.tenantId, gateway);
        await tx.tip.upsert({
          where: { orderId: order.id },
          create: { tenantId: order.tenantId, orderId: order.id, ...data },
          update: data,
        });
      });
    } catch (e) {
      if (e instanceof AccountChangedError) await this.dropCharge(gateway, charge.externalId);
      throw e;
    }
    return this.getTracking(code);
  }

  /** Confirmação do PIX da gorjeta (webhook do gateway). Idempotente. */
  async markTipPaid(provider: string, externalId: string) {
    const paid = await this.prisma.$transaction(async (tx) => {
      const tip = await tx.tip.findUnique({ where: { provider_externalId: { provider, externalId } } });
      if (!tip) throw new NotFoundException('Gorjeta não encontrada.');
      const { count } = await tx.tip.updateMany({ where: { id: tip.id, status: 'PENDING' }, data: { status: 'PAID', paidAt: new Date() } });
      if (count === 0) return null;
      // Na Gestão entra como valor a repassar ao motoboy (não é receita do restaurante).
      await this.events.publish(tip.tenantId, 'gorjeta.recebida', { tipId: tip.id, orderId: tip.orderId, courierId: tip.courierId, amountCents: tip.amountCents }, tx);
      return tip;
    });
    // Só avisa depois de gravado; o aviso nunca atrapalha a confirmação do Pix.
    if (paid) void this.courierPush.tip(paid).catch(() => 0);
  }

  async simulateTip(code: string) {
    if (!this.fakeEnabled()) throw new ForbiddenException('Simulação de pagamento desligada.');
    const order = await this.prisma.order.findUnique({ where: { trackingCode: code }, include: { tip: true } });
    const tip = order?.tip;
    if (!tip || tip.provider !== 'fake' || tip.status !== 'PENDING' || !tip.externalId) throw new NotFoundException('Nenhuma gorjeta pendente para simular.');
    await this.markTipPaid('fake', tip.externalId);
    return this.getTracking(code);
  }

  /** Posição do motoboy só enquanto o pedido está com ele e se foi enviada nos últimos 3 minutos. */
  // ---------- Pagamentos ----------

  /**
   * Confirma um pagamento vindo do gateway (webhook). Idempotente: chamar de novo não duplica nada.
   * Só aqui o pedido PIX passa a "Pago" e entra na operação.
   */
  async markPaid(provider: string, externalId: string, feeCents = 0, platformFeeCents?: number) {
    await this.prisma.$transaction(async (tx) => {
      const payment = await tx.payment.findUnique({ where: { provider_externalId: { provider, externalId } }, include: { order: true } });
      if (!payment) throw new NotFoundException('Pagamento não encontrado.');
      if (payment.status === 'PAID') return;
      if (payment.status !== 'PENDING' || payment.order.status !== 'AWAITING_PAYMENT') {
        throw new ConflictException('Este pagamento não pode mais ser confirmado.');
      }
      // Atualização condicional: se dois webhooks chegarem juntos, só um vence.
      const updated = await tx.payment.updateMany({ where: { id: payment.id, status: 'PENDING' }, data: { status: 'PAID', paidAt: new Date(), feeCents } });
      if (updated.count === 0) return;
      // O gateway informou a comissão que separou de fato: vale ela (0 = não saiu, entra na fatura mensal).
      await tx.order.update({ where: { id: payment.orderId }, data: { status: 'PAID', ...(platformFeeCents !== undefined ? { platformFeeCents } : {}) } });
      await tx.orderStatusHistory.create({ data: { orderId: payment.orderId, status: 'PAID', note: 'Pagamento confirmado' } });
      await this.publishReceived(tx, payment.orderId, payment.tenantId, payment.amountCents, payment.method);
    });
  }

  /**
   * Checkout transparente do cartão: o cliente digita o cartão na página da loja e a cobrança é paga pelo gateway.
   * Os dados do cartão não são gravados nem logados; só o resultado fica no pedido.
   */
  async payWithCard(code: string, dto: PayCardDto, remoteIp: string) {
    await this.expireStale(new Date(), code);
    const order = await this.prisma.order.findUnique({
      where: { trackingCode: code },
      include: { payments: { where: { status: 'PENDING', method: 'CREDIT_CARD' }, take: 1 }, customer: true },
    });
    const payment = order?.payments[0];
    if (!order || order.status !== 'AWAITING_PAYMENT' || !payment?.externalId) throw new NotFoundException('Nenhum pagamento com cartão pendente neste pedido.');
    const gateway = await this.payments.gatewayFor(order.tenantId);
    if (!gateway || gateway.name !== payment.provider) throw new BadRequestException('Esta loja não recebe mais cartão pelo site.');

    const document = normalizeDocument(dto.document) ?? order.customer.document;
    if (gateway.requiresDocument && !document) throw new BadRequestException('Informe o CPF do titular do cartão.');
    // Com token (Mercado Pago) o cartão foi conferido no navegador e os números nem chegam aqui.
    let card: PayCardInput['card'];
    if (!dto.cardToken) {
      const year = dto.expiryYear!.length === 2 ? `20${dto.expiryYear}` : dto.expiryYear!;
      const month = dto.expiryMonth!.padStart(2, '0');
      const now = new Date();
      if (Number(year) < now.getFullYear() || (Number(year) === now.getFullYear() && Number(month) < now.getMonth() + 1)) {
        throw new BadRequestException('Cartão vencido. Confira a validade.');
      }
      card = { holderName: dto.holderName.trim(), number: dto.number!.replace(/\D/g, ''), expiryMonth: month, expiryYear: year, ccv: dto.ccv! };
    }

    // Segura o vencimento enquanto o cartão é cobrado: sem isso a rotina cancelava o pedido com o pagamento em curso.
    const { count: held } = await this.prisma.payment.updateMany({
      where: { id: payment.id, status: 'PENDING', order: { status: 'AWAITING_PAYMENT' } },
      data: { expiresAt: new Date(Math.max(payment.expiresAt?.getTime() ?? 0, Date.now() + CARD_HOLD_MS)) },
    });
    if (!held) throw new ConflictException('O prazo para pagar este pedido acabou. Faça o pedido de novo.');

    let result;
    try {
      result = await gateway.payCard(payment.externalId, {
        card,
        token: dto.cardToken,
        paymentMethodId: dto.paymentMethodId,
        amountCents: payment.amountCents,
        description: `Pedido #${order.number}`,
        platformFeeCents: order.platformFeeCents,
        holder: {
          name: dto.holderName.trim(),
          email: dto.email.trim(),
          cpfCnpj: document ?? '',
          postalCode: dto.postalCode.replace(/\D/g, ''),
          addressNumber: dto.addressNumber.trim(),
          mobilePhone: order.customer.phone,
        },
        remoteIp,
      });
    } catch (e) {
      if (e instanceof GatewayError) {
        // Só a mensagem do gateway, nunca os dados enviados.
        this.log.warn(`Cartão não aprovado no pedido ${order.id}: ${e.message}`);
        if (e.status === 401) throw new BadRequestException(PAYMENT_ACCESS_DENIED);
        throw new BadRequestException(e.status === 503 ? e.message : `Pagamento não aprovado: ${e.message}`);
      }
      throw e;
    }
    if (result.outcome === 'paid') await this.markPaid(payment.provider, payment.externalId, result.feeCents ?? 0, result.platformFeeCents);
    else if (result.platformFeeCents !== undefined && result.platformFeeCents !== order.platformFeeCents) {
      await this.prisma.order.updateMany({ where: { id: order.id, status: 'AWAITING_PAYMENT' }, data: { platformFeeCents: result.platformFeeCents } });
    }
    return this.getTracking(code);
  }

  /** Só em desenvolvimento: simula o webhook do gateway de teste. */
  async simulatePayment(code: string) {
    if (!this.fakeEnabled()) throw new ForbiddenException('Simulação de pagamento desligada.');
    const order = await this.prisma.order.findUnique({ where: { trackingCode: code }, include: { payments: true } });
    const payment = order?.payments.find((p) => p.provider === 'fake' && p.status === 'PENDING');
    if (!order || !payment?.externalId) throw new NotFoundException('Nenhum pagamento pendente para simular.');
    await this.markPaid('fake', payment.externalId);
    return this.getTracking(code);
  }

  /** Pix ou cartão vencido: cancela o pedido que nunca foi pago. */
  /**
   * Pix e cartão não pagos no prazo cancelam o pedido. Antes de cancelar, confere no Asaas: se o cliente já pagou
   * (aviso atrasado ou perdido), o pedido entra como pago; se o cartão está em análise ou o Asaas não respondeu,
   * espera a próxima rodada. A cobrança é cancelada no Asaas ANTES do pedido, para o cliente não conseguir pagar
   * um pedido já cancelado. `trackingCode`: só o pedido da página de acompanhamento (não varre todas as lojas).
   */
  async expireStale(now = new Date(), trackingCode?: string) {
    if (!trackingCode) {
      if (this.expiring) return 0;
      this.expiring = true;
    }
    try {
      return await this.expireStaleRun(now, trackingCode);
    } finally {
      if (!trackingCode) this.expiring = false;
    }
  }

  private async expireStaleRun(now: Date, trackingCode?: string) {
    const stale = await this.prisma.payment.findMany({
      where: { status: 'PENDING', expiresAt: { lt: now }, order: { status: 'AWAITING_PAYMENT', ...(trackingCode ? { trackingCode } : {}) } },
      select: { id: true, orderId: true, tenantId: true, provider: true, externalId: true, method: true, expiresAt: true },
      orderBy: { expiresAt: 'asc' },
      take: 200,
    });
    let expired = 0;
    for (const p of stale) {
      if ((await this.gatewayVerdict(p, now)) !== 'expire') continue;
      await this.prisma.$transaction(async (tx) => {
        // Mesmo prazo de quando foi conferido: se o cliente começou a pagar com cartão agora, o prazo mudou e o pedido fica.
        const res = await tx.payment.updateMany({ where: { id: p.id, status: 'PENDING', expiresAt: p.expiresAt }, data: { status: 'EXPIRED' } });
        if (res.count === 0) return;
        expired++;
        await tx.order.updateMany({ where: { id: p.orderId, status: 'AWAITING_PAYMENT' }, data: { status: 'CANCELLED', cancelCause: 'PAYMENT' } });
        await refundOrderPoints(tx, p.orderId);
        await tx.orderStatusHistory.create({ data: { orderId: p.orderId, status: 'CANCELLED', note: p.method === 'CREDIT_CARD' ? 'Cartão não pago no prazo' : 'PIX não pago no prazo' } });
      });
    }
    return expired;
  }

  /**
   * O que fazer com uma cobrança vencida: 'paid' (o cliente pagou: pedido confirmado), 'wait' (não deu para
   * conferir agora, ou cartão em análise: tenta na próxima rodada) ou 'expire' (cobrança cancelada no gateway:
   * pode cancelar o pedido). Depois de 24 h sem conseguir conferir, cancela mesmo assim.
   */
  private async gatewayVerdict(
    p: { tenantId: string; provider: string; externalId: string | null; expiresAt: Date | null },
    now: Date,
  ): Promise<'paid' | 'wait' | 'expire'> {
    if (p.provider === 'fake' || !p.externalId) return 'expire';
    const externalId = p.externalId;
    const giveUp = !!p.expiresAt && now.getTime() - p.expiresAt.getTime() > EXPIRE_GRACE_MS;
    const gateway = await this.payments.gatewayFor(p.tenantId).catch(() => null);
    if (!gateway || gateway.name !== p.provider) {
      this.log.warn(`Cobrança ${externalId} vencida, mas a loja ${p.tenantId} não tem mais a conta ${p.provider} para conferir.`);
      return giveUp ? 'expire' : 'wait';
    }
    const paidNow = async () => {
      const s = await gateway.chargeStatus(externalId);
      if (s.paid) await this.markPaid(p.provider, externalId, s.feeCents ?? 0, s.platformFeeCents);
      return s;
    };
    try {
      const s = await paidNow();
      if (s.paid) {
        this.log.warn(`Cobrança ${externalId} estava paga no gateway sem o aviso: pedido confirmado na conferência.`);
        return 'paid';
      }
      if (s.pending && !giveUp) return 'wait';
      await gateway.cancelCharge(externalId);
      return 'expire';
    } catch (e) {
      // O cancelamento falha se o cliente pagou entre a consulta e o cancelamento: confere de novo.
      const again = await paidNow().catch(() => null);
      if (again?.paid) return 'paid';
      this.log.warn(`Não consegui conferir/cancelar a cobrança vencida ${externalId}: ${(e as Error).message}`);
      return giveUp ? 'expire' : 'wait';
    }
  }

  // ---------- Restaurante ----------

  listOrders(tenantId: string, status?: OrderStatus) {
    return this.prisma.order.findMany({
      where: { tenantId, ...(status ? { status } : { status: { not: 'AWAITING_PAYMENT' } }) },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { items: { include: { options: true } } },
    });
  }

  /**
   * Vendas dos últimos 7 dias para a Home, somadas no banco (a lista de pedidos traz só os 100 mais novos e
   * deixava a semana e o "hoje" incompletos em loja movimentada). Sem cancelado nem aguardando pagamento.
   */
  async weekSummary(tenantId: string) {
    const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { timezone: true, city: true } });
    const tz = storeTimezone(store);
    const now = new Date();
    const rows = await this.prisma.order.findMany({
      where: { tenantId, createdAt: { gte: weekStart(now, tz) }, status: { notIn: ['CANCELLED', 'AWAITING_PAYMENT'] } },
      select: { createdAt: true, totalCents: true },
    });
    return { timezone: tz, days: weekSales(rows, now, tz) };
  }

  // ---------- Painel e cozinha ----------

  /** Pedidos em andamento + os finalizados/cancelados das últimas 12 horas, do mais antigo ao mais novo. */
  /**
   * Agendados aparecem com `held: true` até a hora de começar (horário − tempo estimado da loja):
   * ficam na coluna "Agendados" do painel e fora da cozinha.
   */
  async listBoard(tenantId: string) {
    const since = new Date(Date.now() - 12 * 60 * 60 * 1000);
    const [store, orders] = await Promise.all([
      this.prisma.store.findUnique({ where: { tenantId }, select: { estimatedMinutes: true } }),
      this.listBoardOrders(tenantId, since),
    ]);
    const now = Date.now();
    return orders.map((o) => {
      const release = o.scheduledFor ? releaseAt(o.scheduledFor, store?.estimatedMinutes ?? 40) : null;
      return { ...o, releaseAt: release, held: !!release && o.status === 'PAID' && release.getTime() > now };
    });
  }

  private listBoardOrders(tenantId: string, since: Date) {
    return this.prisma.order.findMany({
      where: {
        tenantId,
        OR: [{ status: { in: ACTIVE_STATUSES } }, { status: { in: ['COMPLETED', 'CANCELLED'] }, updatedAt: { gte: since } }],
      },
      orderBy: { createdAt: 'asc' },
      take: 300,
      include: {
        items: { include: { options: true } },
        statusHistory: { orderBy: { createdAt: 'asc' }, select: { status: true, createdAt: true } },
        // Partes da produção (cozinha/bar): preparo, pronto e comanda de cada estação.
        stations: { select: { station: true, startedAt: true, readyAt: true, printedAt: true, printCount: true, printError: true, cancelNoticeAt: true } },
      },
    });
  }

  /** Muda o status seguindo o fluxo permitido; grava histórico, auditoria e evento. */
  async updateStatus(tenantId: string, userId: string, orderId: string, to: OrderStatus, note?: string, cause?: CancelCause) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, tenantId } });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    if (order.status === to) return order;
    if (!canTransition(order.type, order.status, to)) {
      throw new ConflictException(`Não é possível passar o pedido #${order.number} para este status agora.`);
    }
    // Pedido com NFC-e autorizada: cancela a nota primeiro (como no PDV). Motivo curto ou recusa da SEFAZ:
    // o pedido continua de pé e o erro explica. Passado o prazo de cancelamento da nota, o pedido cancela
    // assim mesmo (ex.: entrega devolvida) e o histórico avisa que a nota continua valendo.
    // Fiado já pago (mesmo em parte) não cancela: o dinheiro entrou no caixa. Corrija pelo PDV > Fiado.
    if (to === 'CANCELLED' && (await this.prisma.fiadoCharge.count({ where: { orderId, paidCents: { gt: 0 } } }))) {
      throw new ConflictException(`O fiado do pedido #${order.number} já recebeu pagamento. Não dá para cancelar o pedido.`);
    }
    const nfce = to === 'CANCELLED' ? await this.fiscal.cancelForOrder(tenantId, userId, orderId, note ?? '') : 'NONE';
    const historyNote = (tabRefundCents: number) => [
      note?.trim() || null,
      tabRefundCents > 0 ? `A conta da mesa já estava paga: devolva R$ ${(tabRefundCents / 100).toFixed(2).replace('.', ',')} ao cliente (está em Contas a pagar)` : null,
      nfce === 'EXPIRED' ? `A NFC-e continua valendo (passou de ${CANCEL_WINDOW_MIN} min para cancelar): fale com o contador para fazer a devolução` : null,
    ].filter(Boolean).join(' · ') || null;
    return this.prisma.$transaction(async (tx) => {
      // Condicional no status atual: se outra tela mudou antes, ninguém sobrescreve.
      // Cancelamento guarda quem causou (carteira de clientes): o que a tela mandou ou, se o motoboy voltou, pela ocorrência.
      // Rodada de mesa: trava a conta para saber se ela já foi paga (o fechamento usa a mesma trava).
      const [tab] = to === 'CANCELLED' && order.tabId
        ? await tx.$queryRaw<{ status: string; subtotal: number; service: number }[]>`
            SELECT status::text AS status, subtotal_cents AS subtotal, service_fee_cents AS service FROM table_tabs WHERE id = ${order.tabId}::uuid FOR UPDATE`
        : [];
      const tabPaid = tab?.status === 'CLOSED' && order.totalCents > 0;
      // A parte da taxa de serviço (10%) que o cliente pagou por esta rodada.
      const tabServiceCents = tabPaid && tab.subtotal > 0 ? Math.round((tab.service * order.totalCents) / tab.subtotal) : 0;
      const cancelCause = to === 'CANCELLED' ? (cause ?? causeFromDeliveryIssue(order.deliveryIssue)) : undefined;
      const { count } = await tx.order.updateMany({ where: { id: orderId, status: order.status }, data: { status: to, ...(to === 'CANCELLED' ? { cancelCause } : {}) } });
      if (count === 0) throw new ConflictException('O pedido acabou de ser atualizado em outra tela. Confira e tente de novo.');
      if (to === 'CANCELLED') {
        // Pedido cancelado: a dívida do fiado some da conta do cliente (só a que não recebeu nada).
        await tx.fiadoCharge.updateMany({ where: { orderId, paidCents: 0, status: 'OPEN' }, data: { status: 'CANCELLED' } });
        if (await tx.fiadoCharge.count({ where: { orderId, paidCents: { gt: 0 } } })) throw new ConflictException('Este fiado acabou de receber um pagamento. Não dá para cancelar o pedido.');
      }
      await tx.orderStatusHistory.create({ data: { orderId, status: to, userId, note: historyNote(tabPaid ? order.totalCents + tabServiceCents : 0) } });
      await this.audit.log(
        { tenantId, userId, action: 'order.status', entity: 'order', entityId: orderId, before: { status: order.status }, after: { status: to, note } },
        tx,
      );
      await this.events.publish(tenantId, to === 'CANCELLED' ? 'pedido.cancelado' : 'pedido.status', { orderId, from: order.status, to, totalCents: order.totalCents, ...(tabPaid ? { tabPaid, tabServiceCents } : {}) }, tx);
      // Saída marcada pelo painel num pedido já atribuído a um motoboy: vale como retirada (o lote sai).
      if (to === 'OUT_FOR_DELIVERY' && order.batchId) {
        const batch = await tx.deliveryBatch.findUnique({ where: { id: order.batchId }, select: { courierId: true } });
        const now = new Date();
        await tx.order.update({ where: { id: orderId }, data: { pickedUpAt: now, pickedUpCourierId: batch?.courierId ?? null } });
        await tx.deliveryBatch.updateMany({ where: { id: order.batchId, status: 'ASSIGNED' }, data: { status: 'OUT', pickedUpAt: now } });
      }
      if (to === 'COMPLETED') {
        await tx.order.update({ where: { id: orderId }, data: { deliveredAt: new Date() } });
        await awardOrderPoints(tx, orderId);
        // Baixa pelo painel ("Finalizar (entregue)") de um pedido que saiu com motoboy: o custo da entrega
        // vai para quem está com o lote agora (o último, se foi redistribuído). A chave do financeiro
        // é por pedido + motoboy, então não duplica se o app do entregador também concluir.
        if (order.status === 'OUT_FOR_DELIVERY' && order.batchId) {
          const batch = await tx.deliveryBatch.findUnique({ where: { id: order.batchId }, select: { courierId: true, courier: { select: { feeCents: true } } } });
          if (batch) {
            await this.events.publish(
              tenantId,
              'entrega.concluida',
              { orderId, courierId: batch.courierId, batchId: order.batchId, courierFeeCents: batch.courier.feeCents + (order.courierBonusCents ?? 0), manual: true },
              tx,
            );
          }
        }
      }
      if (to === 'CANCELLED') await refundOrderPoints(tx, orderId);
      await closeBatchIfDone(tx, order.batchId);
      return tx.order.findUniqueOrThrow({ where: { id: orderId } });
    });
  }

  /**
   * Reativa um pedido cancelado por engano (dono ou gerente). Volta para a etapa em que estava; quem já estava
   * pronto ou na rua volta como Pronto e sem motoboy, para ser distribuído de novo no Painel Motoboy.
   * O financeiro, o estoque e os pontos voltam pelo evento `pedido.reativado`. A NFC-e cancelada não volta.
   */
  async reactivate(tenantId: string, userId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, tenantId },
      select: {
        id: true, number: true, status: true, type: true, channel: true, totalCents: true, batchId: true,
        statusHistory: { orderBy: { createdAt: 'asc' }, select: { status: true, createdAt: true, note: true } },
        payments: { where: { status: { in: ['PAID', 'REFUNDED'] }, provider: { not: 'offline' } }, select: { id: true }, take: 1 },
      },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    const plan = reactivationPlan({
      status: order.status, type: order.type, channel: order.channel, history: order.statusHistory,
      paidOnline: order.payments.length > 0, now: new Date(),
    });
    if (!plan.ok) throw new ConflictException(plan.reason);
    const [user, nfce] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: userId }, select: { name: true } }),
      this.prisma.fiscalDocument.findFirst({ where: { tenantId, orderId, status: 'CANCELLED' }, select: { id: true } }),
    ]);
    const note = [
      `${REACTIVATED_NOTE}${user?.name ? ` por ${user.name}` : ''}`,
      order.batchId && plan.to === 'READY' ? 'atribua o motoboy de novo' : null,
      nfce ? 'a NFC-e cancelada não volta: emita outra se precisar' : null,
    ].filter(Boolean).join(' · ');
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.order.updateMany({
        where: { id: orderId, status: 'CANCELLED' },
        // Sai do lote antigo (já fechado no cancelamento) para ir de novo à lista "para despachar".
        data: { status: plan.to, batchId: null, pickedUpAt: null, pickedUpCourierId: null, deliveryCodeFails: 0, cancelCause: null },
      });
      if (count === 0) throw new ConflictException('O pedido acabou de ser atualizado em outra tela. Confira e tente de novo.');
      // Fiado: o cancelamento tirou a dívida da conta do cliente; o pedido voltou, a dívida volta junto.
      await tx.fiadoCharge.updateMany({ where: { orderId, status: 'CANCELLED' }, data: { status: 'OPEN' } });
      await tx.orderStatusHistory.create({ data: { orderId, status: plan.to, userId, note } });
      await this.audit.log(
        { tenantId, userId, action: 'order.reactivate', entity: 'order', entityId: orderId, before: { status: 'CANCELLED' }, after: { status: plan.to } },
        tx,
      );
      await this.events.publish(tenantId, 'pedido.reativado', { orderId, to: plan.to, totalCents: order.totalCents }, tx);
      // Pontos e cashback usados no pedido: o cancelamento devolveu; reativado, o uso vale de novo.
      await retakeOrderPoints(tx, orderId);
      return tx.order.findUniqueOrThrow({ where: { id: orderId } });
    });
  }

  /**
   * Cancelamento que vem de fora (ex.: o iFood cancelou). Vale em qualquer etapa do pedido, sem usuário,
   * e segue o mesmo caminho do cancelamento no painel: histórico, auditoria, financeiro e pontos.
   */
  async cancelFromChannel(tx: Prisma.TransactionClient, tenantId: string, orderId: string, note: string) {
    const order = await tx.order.findFirst({ where: { id: orderId, tenantId } });
    if (!order || order.status === 'CANCELLED') return false;
    const { count } = await tx.order.updateMany({ where: { id: orderId, status: order.status }, data: { status: 'CANCELLED' } });
    if (count === 0) throw new ConflictException('O pedido mudou ao mesmo tempo. Tente de novo.');
    await tx.orderStatusHistory.create({ data: { orderId, status: 'CANCELLED', note } });
    await this.audit.log({ tenantId, action: 'order.status', entity: 'order', entityId: orderId, before: { status: order.status }, after: { status: 'CANCELLED', note } }, tx);
    await this.events.publish(tenantId, 'pedido.cancelado', { orderId, from: order.status, to: 'CANCELLED', totalCents: order.totalCents }, tx);
    await refundOrderPoints(tx, orderId);
    await closeBatchIfDone(tx, order.batchId);
    return true;
  }

  /** Ficha completa do pedido para o painel: histórico, entregas (motoboy, placa, quem recebeu), avaliação e gorjeta. */
  async orderDetail(tenantId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, tenantId },
      include: {
        items: { include: { options: true } },
        statusHistory: { orderBy: { createdAt: 'asc' }, select: { status: true, createdAt: true, note: true, notifyResult: true, notifyNote: true, notifiedAt: true, userId: true } },
        deliveryAttempts: { orderBy: { createdAt: 'asc' } },
        tip: { select: { status: true, amountCents: true, paidAt: true, paidOutAt: true } },
      },
    });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    const { deliveryAttempts, tip, statusHistory, ...rest } = order;
    // Quem fez cada etapa (nome de quem estava logado; vazio = sistema, motoboy ou cliente).
    const userIds = [...new Set(statusHistory.map((h) => h.userId).filter((x): x is string => !!x))];
    const users = userIds.length ? await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : [];
    const nameOf = new Map(users.map((u) => [u.id, u.name]));
    return {
      ...rest,
      statusHistory: statusHistory.map(({ userId, ...h }) => ({ ...h, byName: userId ? (nameOf.get(userId) ?? 'Usuário removido') : null })),
      // Pedido cancelado que ainda pode voltar (o botão só aparece quando dá).
      canReactivate:
        order.status === 'CANCELLED' &&
        reactivationPlan({
          status: order.status, type: order.type, channel: order.channel, history: statusHistory,
          paidOnline: (await this.prisma.payment.count({ where: { orderId, status: { in: ['PAID', 'REFUNDED'] }, provider: { not: 'offline' } } })) > 0, now: new Date(),
        }).ok,
      attempts: deliveryAttempts,
      tip: tip && tip.status === 'PAID' ? tip : null,
    };
  }

  /** Marca a primeira impressão; devolve se esta tela foi a primeira (para a impressão automática não duplicar). */
  async markPrinted(tenantId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, tenantId }, select: { id: true } });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    const { count } = await this.prisma.order.updateMany({ where: { id: orderId, printedAt: null }, data: { printedAt: new Date() } });
    return { first: count === 1 };
  }

  /**
   * Webhook do Asaas da conta de um restaurante. Só aceita com o token que cadastramos nessa conta.
   * Responde rápido e é idempotente (o Asaas reenvia se não receber 200).
   */
  async asaasWebhook(tenantId: string, token: string | undefined, body: { event?: string; payment?: { id?: string; value?: number; netValue?: number } }) {
    if (!(await this.payments.checkWebhookToken(tenantId, token))) throw new UnauthorizedException('Token do webhook inválido.');
    const id = body.payment?.id;
    if (!id) return { received: true };
    if (REVERSAL_EVENTS.includes(body.event ?? '')) {
      await this.gatewayReversal('asaas', tenantId, id, body.event!);
      return { received: true };
    }
    if (!['PAYMENT_RECEIVED', 'PAYMENT_CONFIRMED'].includes(body.event ?? '')) return { received: true };
    await this.gatewayPaid('asaas', tenantId, id, PaymentAccountsService.feeCents(body.payment ?? {}));
    return { received: true };
  }

  /**
   * Webhook do Mercado Pago: o aviso só traz o número do pagamento. A situação vem da consulta na conta da loja,
   * então um aviso falso não consegue marcar nada como pago. Idempotente (o Mercado Pago reenvia).
   */
  async mercadoPagoWebhook(tenantId: string, id: string) {
    const p = await this.payments.mercadoPagoPayment(tenantId, id);
    if (!p) return { received: true };
    // Cartão: a cobrança guardada é a nossa referência (cada tentativa é um pagamento novo no Mercado Pago).
    const externalId = p.external_reference?.startsWith('mpcard_') ? p.external_reference : String(p.id);
    if (p.status === 'refunded') await this.gatewayReversal('mercadopago', tenantId, externalId, 'PAYMENT_REFUNDED');
    else if (p.status === 'charged_back') {
      await this.gatewayReversal('mercadopago', tenantId, externalId, p.status_detail === 'reimbursed' ? 'PAYMENT_AWAITING_CHARGEBACK_REVERSAL' : 'PAYMENT_CHARGEBACK_REQUESTED');
    } else if (p.status === 'in_mediation') await this.gatewayReversal('mercadopago', tenantId, externalId, 'PAYMENT_CHARGEBACK_DISPUTE');
    else if (p.status === 'approved') {
      // Contestação ganha pela loja: o pagamento estornado volta a "aprovado".
      const known = await this.prisma.payment.findUnique({ where: { provider_externalId: { provider: 'mercadopago', externalId } }, select: { status: true } });
      if (known?.status === 'REFUNDED') {
        await this.gatewayReversal('mercadopago', tenantId, externalId, 'PAYMENT_AWAITING_CHARGEBACK_REVERSAL');
        return { received: true };
      }
      const { feeCents = 0, platformFeeCents } = mpFees(p);
      await this.gatewayPaid('mercadopago', tenantId, externalId, feeCents, platformFeeCents);
      if (p.status_detail === 'partially_refunded') await this.gatewayReversal('mercadopago', tenantId, externalId, 'PAYMENT_PARTIALLY_REFUNDED');
    }
    return { received: true };
  }

  /** Cobrança paga, avisada pelo gateway: pedido, gorjeta, Pix do caixa ou Pix da mesa. */
  private async gatewayPaid(provider: 'asaas' | 'mercadopago', tenantId: string, id: string, feeCents: number, platformFeeCents?: number) {
    const label = GATEWAY_LABELS[provider];
    const payment = await this.prisma.payment.findUnique({ where: { provider_externalId: { provider, externalId: id } } });
    if (payment && payment.tenantId === tenantId) {
      try {
        await this.markPaid(provider, id, feeCents, platformFeeCents);
      } catch (e) {
        // Pago depois de cancelado (raro: a cobrança é cancelada no gateway quando o prazo vence). Fica registrado para devolver.
        if (!(e instanceof ConflictException)) throw e;
        this.log.warn(`Pagamento ${id} feito depois de o pedido ${payment.orderId} ser cancelado: devolver pelo ${label}.`);
        const note = payment.method === 'CREDIT_CARD' ? `Cartão pago depois do prazo: estornar pelo ${label}` : `Pix pago depois do prazo: devolver ao cliente pelo ${label}`;
        // O gateway manda mais de um aviso para o mesmo pagamento (confirmado e recebido): anota uma vez só.
        const noted = await this.prisma.orderStatusHistory.findFirst({ where: { orderId: payment.orderId, note }, select: { id: true } });
        if (!noted) await this.prisma.orderStatusHistory.create({ data: { orderId: payment.orderId, status: 'CANCELLED', note } });
      }
      return;
    }
    const tip = await this.prisma.tip.findUnique({ where: { provider_externalId: { provider, externalId: id } } });
    if (tip && tip.tenantId === tenantId) {
      await this.markTipPaid(provider, id);
      return;
    }
    // Pix gerado no caixa do PDV.
    const pdvPix = await this.prisma.pdvPixCharge.findUnique({ where: { provider_externalId: { provider, externalId: id } } });
    if (pdvPix && pdvPix.tenantId === tenantId) {
      await this.pdvPix.markPaid(provider, id, feeCents);
      return;
    }
    // Pix antecipado do QR da mesa.
    const qr = await this.prisma.tableQrCharge.findUnique({ where: { provider_externalId: { provider, externalId: id } }, select: { tenantId: true } });
    if (qr && qr.tenantId === tenantId && this.tableQrPaid) await this.tableQrPaid(provider, id, feeCents);
  }

  /**
   * Estorno e chargeback avisados pelo gateway (pedido do cardápio). Idempotente: o gateway reenvia avisos.
   * - Estorno total ou chargeback de pedido pago: o pagamento vira "estornado" e a Gestão lança a devolução
   *   (2.5, já paga: o dinheiro saiu da conta), para a venda não continuar como receita.
   * - Chargeback vencido pela loja (o dinheiro volta): desfaz a devolução e o pagamento volta a "pago".
   * - Estorno parcial e disputa: só anotam no pedido (o valor parcial a loja confere na Gestão).
   */
  private async gatewayReversal(provider: 'asaas' | 'mercadopago', tenantId: string, externalId: string, event: string) {
    const label = GATEWAY_LABELS[provider];
    const payment = await this.prisma.payment.findUnique({ where: { provider_externalId: { provider, externalId } } });
    if (!payment || payment.tenantId !== tenantId) {
      // Gorjeta e Pix do balcão: por enquanto só fica no registro.
      this.log.warn(`Aviso ${event} do ${label} para a cobrança ${externalId}, que não é de pedido do cardápio: conferir à mão.`);
      return;
    }
    const note = (text: string, status?: OrderStatus) =>
      this.prisma.$transaction(async (tx) => {
        // O gateway pode mandar o mesmo aviso mais de uma vez: anota uma vez só.
        if (await tx.orderStatusHistory.findFirst({ where: { orderId: payment.orderId, note: text }, select: { id: true } })) return false;
        const order = await tx.order.findUniqueOrThrow({ where: { id: payment.orderId }, select: { status: true } });
        await tx.orderStatusHistory.create({ data: { orderId: payment.orderId, status: status ?? order.status, note: text } });
        return true;
      });

    if (event === 'PAYMENT_PARTIALLY_REFUNDED') return void (await note(`Estorno parcial no ${label}: confira o valor e lance na Gestão`));
    if (event === 'PAYMENT_CHARGEBACK_DISPUTE') return void (await note(`Chargeback em disputa no ${label}`));

    const kind = event === 'PAYMENT_REFUNDED' ? 'REFUND' : 'CHARGEBACK';
    if (event === 'PAYMENT_AWAITING_CHARGEBACK_REVERSAL') {
      await this.prisma.$transaction(async (tx) => {
        const back = await tx.payment.updateMany({ where: { id: payment.id, status: 'REFUNDED' }, data: { status: 'PAID' } });
        if (!back.count) return;
        const order = await tx.order.findUniqueOrThrow({ where: { id: payment.orderId }, select: { status: true } });
        await tx.orderStatusHistory.create({ data: { orderId: payment.orderId, status: order.status, note: 'Chargeback revertido: o dinheiro volta para a loja' } });
        await this.events.publish(tenantId, 'pedido.estorno_revertido', { orderId: payment.orderId }, tx);
      });
      return;
    }
    // Pix pago depois do prazo (pedido já cancelado, sem venda lançada): a devolução só fica anotada.
    if (payment.status !== 'PAID') {
      if (kind === 'REFUND') await this.prisma.payment.updateMany({ where: { id: payment.id, status: { not: 'REFUNDED' } }, data: { status: 'REFUNDED' } });
      return void (await note(kind === 'REFUND' ? `Devolvido ao cliente pelo ${label}` : `Chargeback no ${label}`));
    }
    await this.prisma.$transaction(async (tx) => {
      const done = await tx.payment.updateMany({ where: { id: payment.id, status: 'PAID' }, data: { status: 'REFUNDED' } });
      if (!done.count) return;
      const order = await tx.order.findUniqueOrThrow({ where: { id: payment.orderId }, select: { status: true } });
      await tx.orderStatusHistory.create({
        data: { orderId: payment.orderId, status: order.status, note: kind === 'REFUND' ? `Estornado ao cliente pelo ${label}` : 'Chargeback: o cliente contestou no cartão' },
      });
      await this.events.publish(tenantId, 'pedido.estornado', { orderId: payment.orderId, amountCents: payment.amountCents, kind }, tx);
    });
  }

  /** A cobrança nasceu, mas não pôde ser gravada: cancela no gateway para ninguém pagar. */
  private async dropCharge(gateway: PaymentGateway | null, externalId?: string) {
    if (gateway && externalId) await gateway.cancelCharge(externalId).catch((e) => this.log.warn(`Cobrança ${externalId} não cancelada: ${(e as Error).message}`));
  }

  /** Cria a cobrança no gateway, traduzindo os erros dele para o cliente. */
  private async charge(gateway: PaymentGateway, input: Parameters<PaymentGateway['createCharge']>[0]) {
    try {
      return await gateway.createCharge(input);
    } catch (e) {
      if (e instanceof GatewayError) {
        this.log.warn(`O gateway recusou a cobrança: ${e.detail ?? e.message}`);
        if (e.status === 401) throw new BadRequestException(PAYMENT_ACCESS_DENIED);
        throw new BadRequestException(`Não foi possível gerar ${input.method === 'CREDIT_CARD' ? 'o pagamento com cartão' : 'o Pix'}: ${e.message}`);
      }
      throw e;
    }
  }

  // ---------- Auxiliares ----------

  /** Última tentativa de buscar o QR que faltou, por pagamento (a página do pedido atualiza sozinha; não chama o Asaas a cada vez). */
  private readonly pixRefillAt = new Map<string, number>();

  /**
   * Pix que saiu sem QR Code (ex.: a conta do Asaas ainda não tinha chave Pix): tenta buscar o código de novo
   * quando o cliente abre ou atualiza a página do pedido, no máximo a cada 20 segundos. Falha não atrapalha a página.
   */
  private async refillPixCode<P extends { id: string; tenantId: string; provider: string; method: string; status: string; externalId: string | null; pixCopyPaste: string | null; pixQrImage: string | null; expiresAt: Date | null }>(payment: P): Promise<P> {
    if (payment.provider !== 'asaas' || payment.method !== 'PIX' || payment.status !== 'PENDING' || payment.pixCopyPaste || !payment.externalId) return payment;
    if (payment.expiresAt && payment.expiresAt < new Date()) return payment;
    const now = Date.now();
    if (now - (this.pixRefillAt.get(payment.id) ?? 0) < 20_000) return payment;
    this.pixRefillAt.set(payment.id, now);
    if (this.pixRefillAt.size > 1000) this.pixRefillAt.clear();
    try {
      const gateway = await this.payments.gatewayFor(payment.tenantId);
      const code = gateway?.name === 'asaas' && gateway.pixCode ? await gateway.pixCode(payment.externalId) : null;
      if (!code) return payment;
      await this.prisma.payment.updateMany({ where: { id: payment.id, status: 'PENDING' }, data: { pixCopyPaste: code.pixCopyPaste, pixQrImage: code.pixQrImage } });
      this.pixRefillAt.delete(payment.id);
      return { ...payment, pixCopyPaste: code.pixCopyPaste, pixQrImage: code.pixQrImage };
    } catch (e) {
      this.log.warn(`Pix ${payment.id} ainda sem QR Code no Asaas: ${(e as Error).message}`);
      return payment;
    }
  }

  private fakeEnabled() {
    return process.env.PAYMENTS_FAKE_ENABLED === 'true';
  }

  publishReceived(tx: Prisma.TransactionClient, orderId: string, tenantId: string, totalCents: number, method: PaymentMethod) {
    // A Gestão vai consumir este evento para lançar a receita (conta 1.2) e a taxa (2.3).
    return this.events.publish(tenantId, 'pedido.recebido', { orderId, totalCents, paymentMethod: method }, tx);
  }

  /** Número sequencial por restaurante; tenta de novo se dois pedidos pegarem o mesmo número. */
  async withOrderNumber<T>(tenantId: string, fn: (tx: Prisma.TransactionClient, n: number) => Promise<T>): Promise<T> {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await this.prisma.$transaction(async (tx) => {
          const last = await tx.order.aggregate({ where: { tenantId }, _max: { number: true } });
          return fn(tx, (last._max.number ?? 0) + 1);
        });
      } catch (err) {
        const retry = err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' && !isRequestKeyConflict(err);
        if (!retry || attempt === 4) throw err;
      }
    }
    throw new ConflictException('Tente novamente.');
  }
}
