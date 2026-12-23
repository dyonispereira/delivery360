import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CommissionBillingService } from '../comissao/commission-billing.service';
import { FreePlanService } from '../comissao/free-plan.service';
import { PrismaService } from '../prisma/prisma.service';
import { cleanExceptions, cleanIntervals, closeNowUntil, openState } from './opening-hours';
import { cleanTiers, MARKETPLACES, opUnitCost, printerProfile, sameCity, storeTimezone, usesDistance, type CostItem } from '@delivery360/shared';
import { PrepsService } from './preps.service';
import { AuditService } from '../core/audit.service';
import { digitalMenuStatus } from './digital-menu';
import { scheduleSlots } from './schedule';
import {
  CategoryDto,
  HoursExceptionDto,
  OpeningIntervalDto,
  OptionDto,
  OptionGroupDto,
  ProductDto,
  UpdateCategoryDto,
  UpdateOptionDto,
  UpdateOptionGroupDto,
  UpdateProductDto,
  UpdateStoreDto,
  UpdateZoneDto,
  ZoneDto,
} from './cardapio.dto';

/** Gera um endereço de loja a partir do nome: "Pizzaria do Zé" -> "pizzaria-do-ze". */
export function slugify(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50) || 'loja'
  );
}

/**
 * Cadastro do cardápio e configuração da loja, sempre dentro do restaurante atual.
 * Toda busca por id filtra também por tenantId: um restaurante nunca mexe no cardápio de outro.
 */

/** Ficha técnica vai para o banco como JSON simples (sem as classes do validador). */
/** "" vira null (sem código PDV). */
const pdv = (v: string | undefined) => (v === undefined ? undefined : v.trim() || null);
const prices = (v: object | undefined) => (v === undefined ? undefined : (Object.fromEntries(Object.entries(v).filter(([, c]) => typeof c === 'number')) as Prisma.InputJsonValue));
const PDV_TAKEN = 'Já existe outro produto com este código PDV.';

const toJson = (items: CostItem[]) =>
  items.map((i) => ({ name: i.name.trim(), kind: i.kind, costCents: i.costCents, ...(i.prepId ? { prepId: i.prepId, prepQty: i.prepQty } : {}), ...(i.stockItemId ? { stockItemId: i.stockItemId, stockQty: i.stockQty } : {}) })) as Prisma.InputJsonValue;

@Injectable()
export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly preps: PrepsService,
    private readonly audit: AuditService,
    private readonly freePlan: FreePlanService,
    private readonly billing: CommissionBillingService,
  ) {}

  // ---------- Loja ----------

  /** Devolve a configuração da loja, criando uma padrão (fechada) na primeira vez. */
  async getStore(tenantId: string) {
    const existing = await this.prisma.store.findUnique({ where: { tenantId } });
    if (existing) return existing;
    const tenant = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { name: true } });
    const base = slugify(tenant.name);
    for (let i = 0; i < 20; i++) {
      const slug = i === 0 ? base : `${base}-${i + 1}`;
      try {
        return await this.prisma.store.create({ data: { tenantId, slug, displayName: tenant.name } });
      } catch (err) {
        if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
        const again = await this.prisma.store.findUnique({ where: { tenantId } });
        if (again) return again;
      }
    }
    throw new ConflictException('Não foi possível gerar o endereço da loja.');
  }

  /** Loja com a situação do horário (aberta agora, até quando, quando abre). */
  /** Botão da Home: a pausa manual do cardápio digital e o estado que vale agora (pausa + horário + agendamento). */
  async digitalMenu(tenantId: string) {
    const store = await this.getStore(tenantId);
    const now = new Date();
    const hours = openState(store, now);
    return {
      slug: store.slug,
      ...digitalMenuStatus({
        paused: store.digitalMenuPaused,
        hoursOpen: hours.open,
        opensAt: hours.opensAt,
        canSchedule: scheduleSlots(store, now).length > 0,
        timezone: storeTimezone(store),
        freeLimit: await this.freePlan.isBlocked(tenantId),
        overdue: await this.billing.isBlocked(tenantId),
      }),
    };
  }

  /** Abrir / fechar o cardápio digital. Mexe só na pausa: o horário e o botão "Loja aberta" da configuração ficam como estão. */
  async setDigitalMenu(tenantId: string, userId: string, paused: boolean) {
    const before = await this.getStore(tenantId);
    if (before.digitalMenuPaused !== paused) {
      await this.prisma.store.update({ where: { tenantId }, data: { digitalMenuPaused: paused } });
      await this.audit.log({
        tenantId,
        userId,
        action: paused ? 'store.digital_menu.close' : 'store.digital_menu.open',
        entity: 'store',
        entityId: tenantId,
        before: { digitalMenuPaused: before.digitalMenuPaused },
        after: { digitalMenuPaused: paused },
      });
    }
    return this.digitalMenu(tenantId);
  }

  withHours<T extends Parameters<typeof openState>[0]>(store: T) {
    return { ...store, hours: openState(store), effectiveTimezone: storeTimezone(store) };
  }

  /**
   * Horário de funcionamento: valida os intervalos e as exceções e traduz o botão "Loja aberta".
   * Com o horário automático, desligar o botão = "fechar agora até o fim do turno"; ligar = desfazer isso.
   */
  private hoursData(
    before: Parameters<typeof openState>[0],
    dto: { openingHours?: OpeningIntervalDto[]; hoursExceptions?: HoursExceptionDto[]; isOpen?: boolean; hoursEnabled?: boolean },
  ): Prisma.StoreUpdateInput {
    const data: Prisma.StoreUpdateInput = {};
    if (dto.openingHours) {
      if (dto.openingHours.some((i) => i.opens === i.closes)) throw new BadRequestException('Um horário abre e fecha na mesma hora. Confira os horários.');
      data.openingHours = cleanIntervals(dto.openingHours) as unknown as Prisma.InputJsonValue;
    }
    if (dto.hoursExceptions) {
      if (dto.hoursExceptions.some((e) => !e.closed && (!e.opens || !e.closes || e.opens === e.closes))) {
        throw new BadRequestException('Em cada data especial, marque "fechado" ou informe a hora de abrir e de fechar.');
      }
      data.hoursExceptions = cleanExceptions(dto.hoursExceptions) as unknown as Prisma.InputJsonValue;
    }
    const next = {
      ...before,
      hoursEnabled: dto.hoursEnabled ?? before.hoursEnabled,
      openingHours: data.openingHours ?? before.openingHours,
      hoursExceptions: data.hoursExceptions ?? before.hoursExceptions,
    };
    if (next.hoursEnabled && cleanIntervals(next.openingHours).length === 0) {
      throw new BadRequestException('Para abrir e fechar sozinha, cadastre pelo menos um horário.');
    }
    if (dto.hoursEnabled === false) data.closedUntil = null;
    if (dto.isOpen === undefined) return data;
    if (!next.hoursEnabled) return { ...data, isOpen: dto.isOpen };
    const now = new Date();
    if (!dto.isOpen) {
      const until = closeNowUntil(next, now);
      if (until) data.closedUntil = until;
      return data;
    }
    const state = openState({ ...next, closedUntil: data.closedUntil === null ? null : next.closedUntil }, now);
    if (state.open) return data;
    if (state.closedEarly) return { ...data, closedUntil: null };
    throw new BadRequestException('Fora do horário de funcionamento. Para abrir agora, desligue o horário automático.');
  }

  async updateStore(tenantId: string, userId: string, dto: UpdateStoreDto) {
    const before = await this.getStore(tenantId);
    if (dto.paymentMethods && dto.paymentMethods.length === 0) {
      throw new BadRequestException('Escolha pelo menos uma forma de pagamento.');
    }
    if (dto.acceptsDelivery === false && dto.acceptsPickup === false) {
      throw new BadRequestException('A loja precisa aceitar entrega ou retirada.');
    }
    const { deliveryDistanceTiers, openingHours, hoursExceptions, isOpen, ...rest } = dto;
    const hours = this.hoursData(before, { openingHours, hoursExceptions, isOpen, hoursEnabled: dto.hoursEnabled });
    const tiers = deliveryDistanceTiers ? cleanTiers(deliveryDistanceTiers) : cleanTiers(before.deliveryDistanceTiers);
    if (deliveryDistanceTiers && tiers.length !== deliveryDistanceTiers.length) {
      throw new BadRequestException('Há duas faixas com a mesma distância. Deixe uma só.');
    }
    // Por distância: precisa saber onde fica a loja e ter pelo menos uma faixa.
    if (usesDistance(dto.deliveryFeeMode ?? before.deliveryFeeMode)) {
      if ((dto.storeLat ?? before.storeLat) == null || (dto.storeLng ?? before.storeLng) == null) {
        throw new BadRequestException('Para cobrar por distância, marque onde fica a loja.');
      }
      if (!tiers.length) throw new BadRequestException('Para cobrar por distância, cadastre pelo menos uma faixa (ex.: até 3 km, R$ 5,00).');
    }
    try {
      // Pixel e Analytics: vazio desliga.
      const data = {
        ...rest,
        ...hours,
        ...(deliveryDistanceTiers ? { deliveryDistanceTiers: tiers as unknown as Prisma.InputJsonValue } : {}),
        ...(dto.metaPixelId !== undefined ? { metaPixelId: dto.metaPixelId || null } : {}),
        ...(dto.gaMeasurementId !== undefined ? { gaMeasurementId: dto.gaMeasurementId || null } : {}),
        // Fuso: vazio volta para o automático (pela cidade).
        ...(dto.timezone !== undefined ? { timezone: dto.timezone || null } : {}),
        // Impressora escolhida na lista: a largura do papel vem do modelo.
        ...printerFields('receipt', dto.receiptPrinterModel),
        ...printerFields('kitchen', dto.kitchenPrinterModel),
      };
      const after = await this.prisma.store.update({ where: { tenantId }, data });
      await this.audit.log({ tenantId, userId, action: 'store.update', entity: 'store', entityId: tenantId, before, after });
      return this.withHours(after);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        throw new ConflictException('Este endereço de loja já está em uso.');
      }
      throw err;
    }
  }

  // ---------- Bairros ----------

  listZones(tenantId: string) {
    return this.prisma.deliveryZone.findMany({ where: { tenantId }, orderBy: [{ city: 'asc' }, { name: 'asc' }] });
  }

  /** Cidade do bairro: a da loja fica vazia (assim mudar a cidade da loja leva os bairros junto). */
  private async zoneCityValue(tenantId: string, city: string | undefined) {
    if (city === undefined) return undefined;
    const text = city.trim().replace(/\s+/g, ' ');
    if (!text) return '';
    const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { city: true } });
    return sameCity(text, store?.city) ? '' : text;
  }

  async createZone(tenantId: string, dto: ZoneDto) {
    const city = (await this.zoneCityValue(tenantId, dto.city)) ?? '';
    try {
      return await this.prisma.deliveryZone.create({ data: { tenantId, ...dto, city, name: dto.name.trim() } });
    } catch (err) {
      throw this.unique(err, 'Já existe um bairro com este nome nesta cidade.');
    }
  }

  async updateZone(tenantId: string, id: string, dto: UpdateZoneDto) {
    await this.own('deliveryZone', tenantId, id);
    try {
      const city = await this.zoneCityValue(tenantId, dto.city);
      return await this.prisma.deliveryZone.update({ where: { id }, data: { ...dto, city, name: dto.name?.trim() } });
    } catch (err) {
      throw this.unique(err, 'Já existe um bairro com este nome nesta cidade.');
    }
  }

  async deleteZone(tenantId: string, id: string) {
    await this.own('deliveryZone', tenantId, id);
    await this.prisma.deliveryZone.delete({ where: { id } });
    return { ok: true };
  }

  // ---------- Cardápio ----------

  /** Cardápio completo do restaurante (inclusive itens inativos), na ordem de exibição. */
  getMenu(tenantId: string) {
    return this.prisma.menuCategory.findMany({
      where: { tenantId },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      include: {
        products: {
          orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
          include: {
            optionGroups: {
              orderBy: { position: 'asc' },
              include: { options: { orderBy: { position: 'asc' } } },
            },
          },
        },
      },
    });
  }

  async createCategory(tenantId: string, dto: CategoryDto) {
    const position = dto.position ?? (await this.prisma.menuCategory.count({ where: { tenantId } }));
    return this.prisma.menuCategory.create({ data: { tenantId, name: dto.name.trim(), position, active: dto.active ?? true } });
  }

  /**
   * Grava a ordem das categorias de uma vez (0, 1, 2...). A lista precisa ter todas as categorias da loja:
   * se outra tela criou ou apagou uma no meio do caminho, pede para recarregar em vez de embaralhar.
   */
  async reorderCategories(tenantId: string, ids: string[]) {
    const current = await this.prisma.menuCategory.findMany({ where: { tenantId }, select: { id: true } });
    this.sameSet(current.map((c) => c.id), ids);
    await this.prisma.$transaction(ids.map((id, position) => this.prisma.menuCategory.update({ where: { id }, data: { position } })));
    return this.getMenu(tenantId);
  }

  /** Ordem dos produtos dentro de uma categoria (lista completa da categoria). */
  async reorderProducts(tenantId: string, categoryId: string, ids: string[]) {
    await this.own('menuCategory', tenantId, categoryId);
    const current = await this.prisma.product.findMany({ where: { tenantId, categoryId }, select: { id: true } });
    this.sameSet(current.map((p) => p.id), ids);
    await this.prisma.$transaction(ids.map((id, position) => this.prisma.product.update({ where: { id }, data: { position } })));
    return this.getMenu(tenantId);
  }

  private sameSet(current: string[], ids: string[]) {
    const wanted = new Set(ids);
    if (wanted.size !== ids.length || wanted.size !== current.length || current.some((id) => !wanted.has(id))) {
      throw new ConflictException('O cardápio mudou em outra tela. Recarregue a página e ordene de novo.');
    }
  }

  async updateCategory(tenantId: string, id: string, dto: UpdateCategoryDto) {
    await this.own('menuCategory', tenantId, id);
    return this.prisma.menuCategory.update({ where: { id }, data: { ...dto, name: dto.name?.trim() } });
  }

  async deleteCategory(tenantId: string, id: string) {
    await this.own('menuCategory', tenantId, id);
    const count = await this.prisma.product.count({ where: { categoryId: id } });
    if (count > 0) throw new ConflictException('Mova ou apague os produtos desta categoria antes.');
    await this.prisma.menuCategory.delete({ where: { id } });
    return { ok: true };
  }

  async costRates(tenantId: string) {
    const s = await this.prisma.financeSettings.findUnique({ where: { tenantId } });
    return {
      salesTaxBps: s?.salesTaxBps ?? 0,
      pixFeeBps: s?.pixFeeBps ?? 0,
      creditFeeBps: s?.creditFeeBps ?? 0,
      cardOnDeliveryFeeBps: s?.cardOnDeliveryFeeBps ?? 0,
      targetMarginBps: s?.targetMarginBps ?? 2000,
      cmvTargetBps: s?.cmvTargetBps ?? 3000,
      cmvAlertBps: s?.cmvAlertBps ?? 4000,
      // Rateio do custo operacional por unidade (CMV-01): só referência na ficha.
      opUnitCostCents: opUnitCost(s?.opMonthlyCents, s?.opWorkDays, s?.opUnitsPerDay),
      configured: !!s,
      channels: await this.channelConfigs(tenantId),
    };
  }

  /** Apps de delivery do restaurante (os que não foram configurados vêm desligados). */
  async channelConfigs(tenantId: string) {
    const rows = await this.prisma.channelSetting.findMany({ where: { tenantId } });
    return MARKETPLACES.map((channel) => {
      const r = rows.find((x) => x.channel === channel);
      return {
        channel,
        active: r?.active ?? false,
        merchantId: r?.merchantId ?? null,
        commissionBps: r?.commissionBps ?? 0,
        paymentFeeBps: r?.paymentFeeBps ?? 0,
        payoutDays: r?.payoutDays ?? 30,
      };
    });
  }

  /** Regras do preço de/por; devolve os campos já no formato do banco. */
  private promo(
    dto: { priceCents?: number; promoPriceCents?: number | null; promoStartsAt?: string | null; promoEndsAt?: string | null },
    current?: { priceCents: number; promoPriceCents: number | null; promoStartsAt: Date | null; promoEndsAt: Date | null },
  ) {
    const date = (v: string | null | undefined, old: Date | null | undefined) => (v === undefined ? (old ?? null) : v ? new Date(v) : null);
    const price = dto.priceCents ?? current?.priceCents ?? 0;
    const promoPriceCents = dto.promoPriceCents !== undefined ? dto.promoPriceCents : (current?.promoPriceCents ?? null);
    const promoStartsAt = date(dto.promoStartsAt, current?.promoStartsAt);
    const promoEndsAt = date(dto.promoEndsAt, current?.promoEndsAt);
    if (promoPriceCents != null && promoPriceCents >= price) {
      throw new BadRequestException('O preço promocional precisa ser menor que o preço normal.');
    }
    if (promoStartsAt && promoEndsAt && promoEndsAt <= promoStartsAt) {
      throw new BadRequestException('O fim da promoção precisa ser depois do início.');
    }
    return { promoPriceCents, promoStartsAt, promoEndsAt };
  }

  async createProduct(tenantId: string, dto: ProductDto) {
    await this.own('menuCategory', tenantId, dto.categoryId);
    const promo = this.promo(dto);
    const position = dto.position ?? (await this.prisma.product.count({ where: { categoryId: dto.categoryId } }));
    const costItems = await this.preps.resolveItems(tenantId, dto.costItems ?? []);
    return this.prisma.product
      .create({ data: { ...dto, ...promo, costItems: toJson(costItems), pdvCode: pdv(dto.pdvCode), ncm: dto.ncm || null, cfop: dto.cfop || null, channelPrices: prices(dto.channelPrices), tenantId, name: dto.name.trim(), position } })
      .catch((e) => {
        throw this.unique(e, PDV_TAKEN);
      });
  }

  async updateProduct(tenantId: string, id: string, dto: UpdateProductDto) {
    await this.own('product', tenantId, id);
    if (dto.categoryId) await this.own('menuCategory', tenantId, dto.categoryId);
    const current = await this.prisma.product.findUniqueOrThrow({
      where: { id },
      select: { priceCents: true, promoPriceCents: true, promoStartsAt: true, promoEndsAt: true },
    });
    const promo = this.promo(dto, current);
    const costItems = dto.costItems ? toJson(await this.preps.resolveItems(tenantId, dto.costItems)) : undefined;
    return this.prisma.product
      .update({
        where: { id },
        data: { ...dto, ...promo, costItems, pdvCode: pdv(dto.pdvCode), ncm: dto.ncm === undefined ? undefined : dto.ncm || null, cfop: dto.cfop === undefined ? undefined : dto.cfop || null, channelPrices: prices(dto.channelPrices), name: dto.name?.trim() },
      })
      .catch((e) => {
        throw this.unique(e, PDV_TAKEN);
      });
  }

  async deleteProduct(tenantId: string, id: string) {
    await this.own('product', tenantId, id);
    await this.prisma.product.delete({ where: { id } });
    return { ok: true };
  }

  async createGroup(tenantId: string, productId: string, dto: OptionGroupDto) {
    await this.own('product', tenantId, productId);
    this.checkMinMax(dto.minSelect, dto.maxSelect);
    const position = dto.position ?? (await this.prisma.optionGroup.count({ where: { productId } }));
    return this.prisma.optionGroup.create({
      data: { tenantId, productId, name: dto.name.trim(), minSelect: dto.minSelect, maxSelect: dto.maxSelect, position },
      include: { options: true },
    });
  }

  /**
   * Copia um grupo (com todos os adicionais) de outro produto para este produto, no fim da lista.
   * É uma cópia independente: editar depois um dos dois não muda o outro.
   * Grupo de combo só vai para combo (as opções apontam para produtos do cardápio).
   */
  async copyGroup(tenantId: string, productId: string, groupId: string) {
    const target = await this.prisma.product.findFirst({ where: { id: productId, tenantId }, select: { id: true, isCombo: true } });
    if (!target) throw new NotFoundException('Produto não encontrado.');
    const source = await this.prisma.optionGroup.findFirst({
      where: { id: groupId, tenantId },
      include: { options: { orderBy: { position: 'asc' } }, product: { select: { isCombo: true } } },
    });
    if (!source) throw new NotFoundException('Grupo de adicionais não encontrado.');
    if (source.productId === productId) throw new BadRequestException('Esse grupo já é deste produto.');
    if (source.product.isCombo !== target.isCombo) {
      throw new BadRequestException(source.product.isCombo ? 'Etapa de combo só pode ser copiada para outro combo.' : 'Em combo, copie etapas de outro combo.');
    }
    const position = await this.prisma.optionGroup.count({ where: { productId } });
    return this.prisma.$transaction(async (tx) => {
      const group = await tx.optionGroup.create({
        data: { tenantId, productId, name: source.name, minSelect: source.minSelect, maxSelect: source.maxSelect, position },
      });
      for (const o of source.options) {
        // Copia todos os campos do adicional (preço, custo, código PDV, foto, porção...), menos os do grupo antigo.
        // Campos vazios ficam de fora: o banco usa o padrão (Json vazio não aceita null direto).
        const { id: _id, groupId: _g, tenantId: _t, ...fields } = o;
        const data = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== null));
        await tx.option.create({ data: { ...data, tenantId, groupId: group.id } as Prisma.OptionUncheckedCreateInput });
      }
      return tx.optionGroup.findUniqueOrThrow({ where: { id: group.id }, include: { options: { orderBy: { position: 'asc' } } } });
    });
  }

  async updateGroup(tenantId: string, id: string, dto: UpdateOptionGroupDto) {
    const g = await this.prisma.optionGroup.findFirst({ where: { id, tenantId } });
    if (!g) throw new NotFoundException('Grupo de adicionais não encontrado.');
    this.checkMinMax(dto.minSelect ?? g.minSelect, dto.maxSelect ?? g.maxSelect);
    return this.prisma.optionGroup.update({ where: { id }, data: { ...dto, name: dto.name?.trim() }, include: { options: true } });
  }

  async deleteGroup(tenantId: string, id: string) {
    await this.own('optionGroup', tenantId, id);
    await this.prisma.optionGroup.delete({ where: { id } });
    return { ok: true };
  }

  async createOption(tenantId: string, groupId: string, dto: OptionDto) {
    await this.own('optionGroup', tenantId, groupId);
    const position = dto.position ?? (await this.prisma.option.count({ where: { groupId } }));
    const cost = await this.optionCost(tenantId, dto);
    return this.prisma.option.create({
      data: { tenantId, groupId, name: dto.name.trim(), priceCents: dto.priceCents, costCents: cost.costCents ?? 0, costItems: toJson(cost.costItems ?? []), pdvCode: pdv(dto.pdvCode) ?? null, imageUrl: dto.imageUrl || null, available: dto.available ?? true, position },
    });
  }

  async updateOption(tenantId: string, id: string, dto: UpdateOptionDto) {
    await this.own('option', tenantId, id);
    const { costItems: _items, costCents: _cost, ...rest } = dto;
    const cost = await this.optionCost(tenantId, dto);
    return this.prisma.option.update({
      where: { id },
      data: { ...rest, ...(cost.costCents !== undefined ? { costCents: cost.costCents } : {}), ...(cost.costItems ? { costItems: toJson(cost.costItems) } : {}), pdvCode: pdv(dto.pdvCode), name: dto.name?.trim(), imageUrl: dto.imageUrl === undefined ? undefined : dto.imageUrl || null },
    });
  }

  /**
   * Custo do adicional: com porção do estoque/preparo, é calculado por ela (e acompanha o preço de compra);
   * sem porção, vale o custo digitado. Mandar a porção vazia volta para o custo digitado.
   */
  private async optionCost(tenantId: string, dto: { costCents?: number; costItems?: CostItem[] }): Promise<{ costCents?: number; costItems?: CostItem[] }> {
    if (!dto.costItems) return { costCents: dto.costCents };
    const linked = dto.costItems.filter((i) => i.stockItemId || i.prepId);
    if (!linked.length) return { costCents: dto.costCents, costItems: [] };
    const costItems = await this.preps.resolveItems(tenantId, linked);
    if (!costItems.some((i) => i.stockItemId || i.prepId)) throw new BadRequestException('O item do estoque ou o preparo escolhido não existe mais.');
    return { costCents: costItems.reduce((s, i) => s + i.costCents, 0), costItems };
  }

  async deleteOption(tenantId: string, id: string) {
    await this.own('option', tenantId, id);
    await this.prisma.option.delete({ where: { id } });
    return { ok: true };
  }

  // ---------- Auxiliares ----------

  private checkMinMax(min: number, max: number) {
    if (min > max) throw new BadRequestException('O mínimo de escolhas não pode ser maior que o máximo.');
  }

  /** Confere que o registro existe E pertence ao restaurante; senão, 404 (sem revelar que existe em outro). */
  private async own(
    model: 'deliveryZone' | 'menuCategory' | 'product' | 'optionGroup' | 'option',
    tenantId: string,
    id: string,
  ) {
    const where = { where: { id, tenantId }, select: { id: true } };
    const found =
      model === 'deliveryZone'
        ? await this.prisma.deliveryZone.findFirst(where)
        : model === 'menuCategory'
          ? await this.prisma.menuCategory.findFirst(where)
          : model === 'product'
            ? await this.prisma.product.findFirst(where)
            : model === 'optionGroup'
              ? await this.prisma.optionGroup.findFirst(where)
              : await this.prisma.option.findFirst(where);
    if (!found) throw new NotFoundException('Registro não encontrado.');
  }

  private unique(err: unknown, message: string) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return new ConflictException(message);
    return err;
  }
}

function printerFields(kind: 'receipt' | 'kitchen', model: string | undefined) {
  if (model === undefined) return {};
  const profile = printerProfile(model);
  return kind === 'receipt'
    ? { receiptPrinterModel: profile?.id ?? null, ...(profile ? { receiptWidthMm: profile.widthMm } : {}) }
    : { kitchenPrinterModel: profile?.id ?? null, ...(profile ? { kitchenWidthMm: profile.widthMm } : {}) };
}
