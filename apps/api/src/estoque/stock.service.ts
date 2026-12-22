import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, type OnApplicationBootstrap } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  itemIncreases,
  productImpacts,
  unitCost,
  type ItemIncrease,
  type ProductImpact,
  buildableUnits,
  costOfMilli,
  prepItemCost,
  prepSummary,
  productConsumption,
  toMilli,
  packQty,
  purchaseUnitCost,
  roundUnitCost,
  STOCK_UNIT_SHORT,
  stockAlert,
  stockUnitCost,
  type StockUnit,
  unitChangeFactor,
  weightedAvgCost,
  avgCostWithout,
  type CostItem,
  type PrepInput,
  type StockMoveKind,
  lotSummary,
  productionLines,
  proportionReport,
  type ProductionLine,
  WRITE_OFF_LABELS,
  WRITE_OFF_REASONS,
  writeOffReasonLabel,
  type WriteOffKind,
} from '@delivery360/shared';
import { randomUUID } from 'node:crypto';
import { mergeWriteOffLines } from './write-off-rules';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { EventsService } from '../core/events.service';
import { brtRange, daysBetween } from '../gestao/indicators';
import { AdjustDto, ManualStockMoveDto, ProductionDto, PurchaseDto, StockItemDto, UpdateStockItemDto, WriteOffDto } from './estoque.dto';
import { backgroundJobsEnabled } from '../config/background-jobs';

/** Maior quantidade guardada em milésimos (coluna Int do Postgres). */
const MAX_MILLI = 2_000_000_000;

type Db = PrismaService | Prisma.TransactionClient;
/** Item de pedido para a conta do estoque: produto, quantidade e adicionais escolhidos. */
export type SaleLine = { productId?: string | null; quantity: number; optionIds?: string[] };
const toLine = (i: { productId: string | null; quantity: number; options: { optionId: string | null }[] }): SaleLine => ({
  productId: i.productId,
  quantity: i.quantity,
  optionIds: i.options.map((o) => o.optionId).filter((x): x is string => !!x),
});
/** Quantidade em milésimos para texto ("7 un", "1,5 kg"). */
const fmtQty = (milli: number, unit: string) => `${(milli / 1000).toLocaleString('pt-BR', { maximumFractionDigits: 3 })} ${STOCK_UNIT_SHORT[unit as StockUnit] ?? unit.toLowerCase()}`;
const json = (v: unknown) => v as Prisma.InputJsonValue;
const items = (v: Prisma.JsonValue) => ((v as unknown as CostItem[]) ?? []) as CostItem[];
const inputsOf = (v: Prisma.JsonValue) => ((v as unknown as PrepInput[]) ?? []) as PrepInput[];

/** Linha da compra como fica guardada: quantidade na medida do item e, se veio por embalagem, como foi comprada. */
type PurchaseLine = { itemId: string; name: string; unit: string; qtyMilli: number; totalCents: number; packs?: number; packSize?: number; packUnit?: string; packName?: string };

/** Quantidade da linha: a granel (qty) ou embalagens × conteúdo, convertido para a medida do item (900 ml → 0,9 L). */
function lineQty(l: PurchaseDto['items'][number], itemUnit: StockUnit, itemName: string): Pick<PurchaseLine, 'qtyMilli' | 'packs' | 'packSize' | 'packUnit' | 'packName'> {
  if (l.packs !== undefined || l.packSize !== undefined) {
    if (!l.packs || !l.packSize) throw new BadRequestException(`Informe quantas embalagens e o conteúdo de cada uma em "${itemName}".`);
    const unit = l.packUnit ?? itemUnit;
    const qty = packQty(l.packs, l.packSize, unit, itemUnit);
    if (!Number.isFinite(qty)) throw new BadRequestException(`O conteúdo da embalagem de "${itemName}" precisa ser na mesma medida do item (${STOCK_UNIT_SHORT[itemUnit]}).`);
    if (qty < 0.001) throw new BadRequestException(`A quantidade de "${itemName}" ficou zerada. Confira o conteúdo da embalagem.`);
    return { qtyMilli: toMilli(qty), packs: l.packs, packSize: l.packSize, packUnit: unit, ...(l.packName?.trim() ? { packName: l.packName.trim() } : {}) };
  }
  if (!l.qty) throw new BadRequestException(`Informe a quantidade de "${itemName}".`);
  return { qtyMilli: toMilli(l.qty) };
}

/** Embalagem padrão do item: conteúdo convertido para milésimos da medida do item. Conteúdo vazio tira a embalagem. */
function packOf(dto: { packName?: string | null; packSize?: number | null; packUnit?: StockUnit }, itemUnit: StockUnit) {
  if (dto.packSize == null) return { packName: null, packSizeMilli: null };
  const qty = packQty(1, dto.packSize, dto.packUnit ?? itemUnit, itemUnit);
  if (!Number.isFinite(qty) || qty < 0.001) throw new BadRequestException(`O conteúdo da embalagem precisa ser na medida do item (${STOCK_UNIT_SHORT[itemUnit]}) e maior que zero.`);
  return { packName: dto.packName?.trim() || 'Embalagem', packSizeMilli: toMilli(qty) };
}

/**
 * Estoque do restaurante: compra (entra e vira conta a pagar), produção de preparo (sai a matéria-prima,
 * entra o pronto), venda (sai pela ficha técnica) e contagem. O custo médio de cada item alimenta a ficha
 * técnica e os preparos, então o CMV acompanha o preço real de compra.
 */
@Injectable()
export class StockService implements OnApplicationBootstrap {
  private readonly logger = new Logger(StockService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsService,
  ) {}

  onApplicationBootstrap() {
    if (!backgroundJobsEnabled()) return;
    // Sem segurar a subida da API.
    setTimeout(() => void this.refreshSmallUnitCosts().catch((e) => this.logger.error(e)), 20_000).unref();
  }

  /**
   * Itens em g ou ml tinham o custo arredondado para centavo inteiro (corrigido na migração de 14/12/2026):
   * recalcula a ficha técnica e os preparos que usam esses itens. Rodar de novo só regrava os mesmos valores.
   */
  async refreshSmallUnitCosts() {
    const small = await this.prisma.stockItem.findMany({ where: { unit: { in: ['G', 'ML'] } }, select: { id: true, tenantId: true } });
    const byTenant = new Map<string, string[]>();
    for (const i of small) byTenant.set(i.tenantId, [...(byTenant.get(i.tenantId) ?? []), i.id]);
    for (const [tenantId, ids] of byTenant) await this.prisma.$transaction((tx) => this.refreshCosts(tx, tenantId, ids), { timeout: 60_000 });
  }

  // ---------- Itens ----------

  listItems(tenantId: string) {
    return this.prisma.stockItem.findMany({ where: { tenantId }, orderBy: { name: 'asc' } });
  }

  async createItem(tenantId: string, dto: StockItemDto) {
    const name = dto.name.trim();
    if (await this.prisma.stockItem.findFirst({ where: { tenantId, name }, select: { id: true } })) {
      throw new BadRequestException(`Já existe o item "${name}" no estoque.`);
    }
    return this.prisma.stockItem.create({
      data: { tenantId, name, unit: dto.unit, referenceCostCents: dto.referenceCostCents, minQtyMilli: dto.minQty == null ? null : toMilli(dto.minQty), ...packOf(dto, dto.unit) },
    });
  }

  async updateItem(tenantId: string, id: string, dto: UpdateStockItemDto, userId?: string) {
    const current = await this.item(tenantId, id);
    const name = dto.name?.trim();
    if (name && (await this.prisma.stockItem.findFirst({ where: { tenantId, name, id: { not: id } }, select: { id: true } }))) {
      throw new BadRequestException(`Já existe o item "${name}" no estoque.`);
    }
    const changeUnit = !!dto.unit && dto.unit !== current.unit;
    const result = await this.prisma.$transaction(async (tx) => {
      if (changeUnit) await this.applyUnitChange(tx, tenantId, id, dto.unit as StockUnit);
      const unit = (changeUnit ? dto.unit : current.unit) as StockUnit;
      const updated = await tx.stockItem.update({
        where: { id },
        data: {
          name,
          referenceCostCents: dto.referenceCostCents,
          minQtyMilli: dto.minQty === undefined ? undefined : dto.minQty === null ? null : toMilli(dto.minQty),
          ...(dto.packSize !== undefined || dto.packName !== undefined ? packOf(dto, unit) : {}),
        },
      });
      if (dto.referenceCostCents !== undefined || changeUnit) await this.refreshCosts(tx, tenantId, [id]);
      return updated;
    });
    if (changeUnit || (name && name !== current.name)) {
      await this.audit.log({ tenantId, userId, action: 'stock.item.update', entity: 'stock_item', entityId: id, before: current, after: result });
    }
    return result;
  }

  /**
   * O que acontece ao trocar a medida do item, para a tela mostrar antes de salvar.
   * kg ↔ g e L ↔ ml convertem tudo; medidas que não se convertem só com o item sem saldo, sem movimento e sem uso.
   */
  async unitChangePlan(tenantId: string, id: string, to: StockUnit, db: Db = this.prisma) {
    const item = await db.stockItem.findFirst({ where: { id, tenantId } });
    if (!item) throw new NotFoundException('Item do estoque não encontrado.');
    const from = item.unit as StockUnit;
    const products = (await db.product.findMany({ where: { tenantId }, select: { name: true, costItems: true } }))
      .filter((p) => items(p.costItems).some((i) => i.stockItemId === id))
      .map((p) => p.name);
    // Adicionais com porção deste item contam como uso (aparecem como "Produto: adicional").
    const options = (await db.option.findMany({ where: { tenantId, NOT: { costItems: { equals: [] } } }, select: { name: true, costItems: true, group: { select: { product: { select: { name: true } } } } } }))
      .filter((o) => items(o.costItems).some((i) => i.stockItemId === id))
      .map((o) => `${o.group.product.name}: ${o.name}`);
    products.push(...options);
    const preps = (await db.prep.findMany({ where: { tenantId }, select: { name: true, inputs: true } }))
      .filter((p) => inputsOf(p.inputs).some((i) => i.stockItemId === id))
      .map((p) => p.name);
    const factor = unitChangeFactor(from, to);
    const base = { from, to, products, preps, factor: Number.isFinite(factor) ? factor : null };
    if (from === to) return { ...base, canChange: true, converts: false, reason: null };
    if (item.prepId) {
      return { ...base, canChange: false, converts: false, reason: 'Este item é feito por um preparo: a medida segue o rendimento do preparo. Mude no preparo.' };
    }
    if (Number.isFinite(factor)) {
      const biggest = Math.max(Math.abs(item.qtyMilli), item.minQtyMilli ?? 0, item.packSizeMilli ?? 0, await this.biggestMoveMilli(db, id));
      if (biggest * factor > MAX_MILLI) {
        return { ...base, canChange: false, converts: true, reason: `A quantidade ficaria grande demais em ${STOCK_UNIT_SHORT[to]}. Mantenha em ${STOCK_UNIT_SHORT[from]}.` };
      }
      return { ...base, canChange: true, converts: true, reason: null };
    }
    const moved = await db.stockMove.count({ where: { itemId: id } });
    if (item.qtyMilli !== 0 || moved > 0 || products.length || preps.length) {
      return {
        ...base,
        canChange: false,
        converts: false,
        reason: `${STOCK_UNIT_SHORT[from]} e ${STOCK_UNIT_SHORT[to]} não se convertem e o item já tem ${moved > 0 || item.qtyMilli !== 0 ? 'movimento' : 'uso em ficha ou preparo'}. Crie um item novo na medida certa e troque nas fichas.`,
      };
    }
    return { ...base, canChange: true, converts: false, reason: null };
  }

  private async biggestMoveMilli(db: Db, itemId: string) {
    const [row] = await db.$queryRaw<{ m: number | null }[]>`
      SELECT MAX(GREATEST(ABS(qty_milli), ABS(COALESCE(balance_after_milli, 0))))::float8 AS m FROM stock_moves WHERE item_id = ${itemId}::uuid`;
    return row?.m ?? 0;
  }

  /**
   * Troca a medida convertendo saldo, aviso, embalagem, custo, movimentos, compras, fichas, adicionais e preparos
   * (ex.: 2 kg → 2000 g; R$ 40,00/kg → R$ 0,04/g). O valor em dinheiro não muda: nada vai para o financeiro.
   */
  private async applyUnitChange(tx: Prisma.TransactionClient, tenantId: string, id: string, to: StockUnit) {
    await this.lockItem(tx, tenantId, id);
    const plan = await this.unitChangePlan(tenantId, id, to, tx);
    if (!plan.canChange) throw new BadRequestException(plan.reason ?? 'Não dá para trocar a medida deste item.');
    const item = await tx.stockItem.findUniqueOrThrow({ where: { id } });
    if (!plan.converts || plan.factor === null) {
      await tx.stockItem.update({ where: { id }, data: { unit: to } });
      return;
    }
    const f = plan.factor;
    const milli = (v: number) => Math.round(v * f);
    const qty = (v: number) => Math.round(v * f * 1_000_000) / 1_000_000;
    await tx.stockItem.update({
      where: { id },
      data: {
        unit: to,
        qtyMilli: milli(item.qtyMilli),
        minQtyMilli: item.minQtyMilli === null ? null : milli(item.minQtyMilli),
        packSizeMilli: item.packSizeMilli === null ? null : Math.max(1, milli(item.packSizeMilli)),
        avgCostCents: roundUnitCost(item.avgCostCents / f),
        // Custo de referência é em centavos inteiros: em g/ml fica com pelo menos 1 centavo.
        referenceCostCents: item.referenceCostCents === null ? null : Math.max(1, Math.round(item.referenceCostCents / f)),
      },
    });
    await tx.$executeRaw`
      UPDATE stock_moves SET
        qty_milli = ROUND(qty_milli * ${f}::float8)::int,
        balance_after_milli = CASE WHEN balance_after_milli IS NULL THEN NULL ELSE ROUND(balance_after_milli * ${f}::float8)::int END,
        unit_cost_cents = ROUND((unit_cost_cents / ${f}::float8)::numeric, 4)::float8
      WHERE item_id = ${id}::uuid`;
    // Compras guardam a quantidade na medida do item (o cancelamento usa): converte as linhas deste item.
    for (const p of await tx.stockPurchase.findMany({ where: { tenantId, items: { array_contains: [{ itemId: id }] } }, select: { id: true, items: true } })) {
      const lines = (p.items as unknown as PurchaseLine[]).map((l) => (l.itemId === id ? { ...l, unit: to, qtyMilli: milli(l.qtyMilli) } : l));
      await tx.stockPurchase.update({ where: { id: p.id }, data: { items: json(lines) } });
    }
    for (const p of await tx.product.findMany({ where: { tenantId }, select: { id: true, costItems: true } })) {
      const list = items(p.costItems);
      if (!list.some((i) => i.stockItemId === id)) continue;
      const next = list.map((i) => (i.stockItemId === id && i.stockQty !== undefined ? { ...i, stockQty: qty(i.stockQty) } : i));
      await tx.product.update({ where: { id: p.id }, data: { costItems: json(next) } });
    }
    // Porção dos adicionais (o custo em dinheiro não muda).
    for (const o of await tx.option.findMany({ where: { tenantId, NOT: { costItems: { equals: [] } } }, select: { id: true, costItems: true } })) {
      const list = items(o.costItems);
      if (!list.some((i) => i.stockItemId === id)) continue;
      const next = list.map((i) => (i.stockItemId === id && i.stockQty !== undefined ? { ...i, stockQty: qty(i.stockQty) } : i));
      await tx.option.update({ where: { id: o.id }, data: { costItems: json(next) } });
    }
    for (const p of await tx.prep.findMany({ where: { tenantId } })) {
      const list = inputsOf(p.inputs);
      if (!list.some((i) => i.stockItemId === id)) continue;
      const next = list.map((i) => (i.stockItemId === id ? { ...i, qty: qty(i.qty), unit: to } : i));
      await tx.prep.update({ where: { id: p.id }, data: { inputs: json(next) } });
    }
  }

  /** Apagar: a ficha técnica e os preparos que usavam o item ficam com o último custo, como item comum. */
  async deleteItem(tenantId: string, userId: string, id: string) {
    const before = await this.item(tenantId, id);
    await this.prisma.$transaction(async (tx) => {
      for (const p of await tx.product.findMany({ where: { tenantId }, select: { id: true, costItems: true } })) {
        const list = items(p.costItems);
        if (!list.some((i) => i.stockItemId === id)) continue;
        const next = list.map((i) => (i.stockItemId === id ? { name: i.name, kind: i.kind, costCents: i.costCents } : i));
        await tx.product.update({ where: { id: p.id }, data: { costItems: json(next) } });
      }
      for (const o of await tx.option.findMany({ where: { tenantId }, select: { id: true, costItems: true } })) {
        const list = items(o.costItems);
        if (!list.some((i) => i.stockItemId === id)) continue;
        // O adicional fica com o último custo, digitado, sem baixa de estoque.
        await tx.option.update({ where: { id: o.id }, data: { costItems: json(list.filter((i) => i.stockItemId !== id)) } });
      }
      for (const p of await tx.prep.findMany({ where: { tenantId }, select: { id: true, inputs: true } })) {
        const list = inputsOf(p.inputs);
        if (!list.some((i) => i.stockItemId === id)) continue;
        await tx.prep.update({ where: { id: p.id }, data: { inputs: json(list.map(({ stockItemId, ...rest }) => (stockItemId === id ? rest : { ...rest, stockItemId }))) } });
      }
      await tx.stockItem.delete({ where: { id } });
    });
    await this.audit.log({ tenantId, userId, action: 'stock.item.delete', entity: 'stock_item', entityId: id, before });
  }

  moves(tenantId: string, itemId: string) {
    return this.prisma.stockMove.findMany({ where: { tenantId, itemId }, orderBy: { createdAt: 'desc' }, take: 100 });
  }

  async manualMove(tenantId: string, userId: string, id: string, dto: ManualStockMoveDto) {
    const note = dto.note.trim();
    if (!note) throw new BadRequestException('Informe o motivo da movimentação.');
    return this.prisma.$transaction(async (tx) => {
      const item = await this.lockItem(tx, tenantId, id);
      const refKey = `avulso:${dto.requestId}`;
      const duplicate = await tx.stockMove.findUnique({ where: { itemId_refKey: { itemId: id, refKey } } });
      if (!duplicate) {
        const delta = toMilli(dto.qty) * (dto.kind === 'ENTRADA_AVULSA' ? 1 : -1);
        await this.move(tx, tenantId, id, dto.kind, delta, { refKey, userId, note, unitCents: stockUnitCost(item) });
      }
      return tx.stockItem.findUniqueOrThrow({ where: { id } });
    });
  }

  async alerts(tenantId: string) {
    const [items, products] = await Promise.all([this.listItems(tenantId), this.buildable(tenantId)]);
    return {
      items: items.flatMap((item) => {
        const alert = stockAlert(item);
        return alert ? [{ id: item.id, name: item.name, balance: fmtQty(item.qtyMilli, item.unit), alert }] : [];
      }),
      products: products.filter((p) => p.active && p.units === 0),
    };
  }

  async report(tenantId: string, from: string, to: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to || daysBetween(from, to) > 366) {
      throw new BadRequestException('Escolha um período de até um ano.');
    }
    const { start, end } = brtRange(from, to);
    const where = { tenantId, createdAt: { gte: start, lt: end } };
    const [items, totals, movements] = await Promise.all([
      this.listItems(tenantId),
      this.prisma.$queryRaw<{ kind: StockMoveKind; count: number; inCents: number; outCents: number }[]>`
        SELECT kind, COUNT(*)::int AS count,
          SUM(CASE WHEN qty_milli > 0 THEN ROUND(qty_milli::numeric * unit_cost_cents / 1000) ELSE 0 END)::float8 AS "inCents",
          SUM(CASE WHEN qty_milli < 0 THEN ROUND(-qty_milli::numeric * unit_cost_cents / 1000) ELSE 0 END)::float8 AS "outCents"
        FROM stock_moves WHERE tenant_id = ${tenantId}::uuid AND created_at >= ${start} AND created_at < ${end}
        GROUP BY kind ORDER BY kind`,
      this.prisma.stockMove.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 100, include: { item: { select: { name: true, unit: true } } } }),
    ]);
    return {
      totals, movements,
      inventoryCents: items.reduce((sum, i) => sum + costOfMilli(Math.max(0, i.qtyMilli), stockUnitCost(i)), 0),
      deficitCents: items.reduce((sum, i) => sum + costOfMilli(Math.max(0, -i.qtyMilli), stockUnitCost(i)), 0),
      unpricedItems: items.filter((i) => i.qtyMilli !== 0 && !stockUnitCost(i)).length,
    };
  }

  // ---------- Compra ----------

  listPurchases(tenantId: string) {
    return this.prisma.stockPurchase.findMany({ where: { tenantId }, orderBy: [{ date: 'desc' }, { createdAt: 'desc' }], take: 50 });
  }

  /**
   * Lança a compra: cada item entra no estoque com o custo pago (custo médio ponderado) e a compra inteira
   * vira UMA conta a pagar na Gestão (não lance de novo em Contas a pagar).
   */
  async purchase(tenantId: string, userId: string, dto: PurchaseDto) {
    const date = dto.date.slice(0, 10);
    let priceAlert: { items: ItemIncrease[]; products: ProductImpact[] } = { items: [], products: [] };
    const purchase = await this.prisma.$transaction(async (tx) => {
      const lines: PurchaseLine[] = [];
      const costBefore = new Map<string, number>();
      for (const l of dto.items) {
        let item = l.itemId ? await tx.stockItem.findFirst({ where: { id: l.itemId, tenantId } }) : null;
        if (l.itemId && !item) throw new BadRequestException('Um dos itens da compra não existe no estoque.');
        if (!item) {
          const name = l.name?.trim();
          if (!name || !l.unit) throw new BadRequestException('Informe o nome e a medida de cada item novo.');
          item = (await tx.stockItem.findFirst({ where: { tenantId, name } })) ?? (await tx.stockItem.create({ data: { tenantId, name, unit: l.unit } }));
        }
        lines.push({ itemId: item.id, name: item.name, unit: item.unit, totalCents: l.totalCents, ...lineQty(l, item.unit as StockUnit, item.name) });
        // Alerta de preço: guarda o custo de antes (o 1º da compra, se o item vier repetido).
        if (!costBefore.has(item.id)) costBefore.set(item.id, stockUnitCost(item));
      }
      const totalCents = lines.reduce((s, l) => s + l.totalCents, 0);
      if (totalCents <= 0) throw new BadRequestException('Informe o valor pago na compra.');
      const created = await tx.stockPurchase.create({
        data: {
          tenantId,
          supplier: dto.supplier?.trim() || null,
          date: new Date(`${date}T00:00:00.000Z`),
          dueDate: new Date(`${(dto.dueDate ?? dto.date).slice(0, 10)}T00:00:00.000Z`),
          accountCode: dto.accountCode,
          paid: dto.paid,
          totalCents,
          items: json(lines),
          userId,
        },
      });
      for (const [n, l] of lines.entries()) {
        const unitCents = purchaseUnitCost(l.totalCents, l.qtyMilli);
        await this.move(tx, tenantId, l.itemId, 'COMPRA', l.qtyMilli, { unitCents, refKey: `compra:${created.id}:${n}`, userId, note: dto.supplier?.trim() || undefined });
      }
      await this.events.publish(tenantId, 'estoque.compra', { purchaseId: created.id }, tx);
      const increases = itemIncreases(
        lines.map((l) => ({ itemId: l.itemId, name: l.name, unit: l.unit, beforeCents: costBefore.get(l.itemId) ?? 0, paidCents: purchaseUnitCost(l.totalCents, l.qtyMilli) })),
      );
      const productsBefore = increases.length ? await this.productCosts(tx, tenantId) : null;
      await this.refreshCosts(tx, tenantId, lines.map((l) => l.itemId));
      if (productsBefore) {
        const after = new Map((await this.productCosts(tx, tenantId)).map((p) => [p.id, p.cost]));
        priceAlert = {
          items: increases,
          products: productImpacts(productsBefore.map((p) => ({ id: p.id, name: p.name, priceCents: p.priceCents, costBeforeCents: p.cost, costAfterCents: after.get(p.id) ?? p.cost }))),
        };
      }
      return created;
    });
    await this.audit.log({ tenantId, userId, action: 'stock.purchase', entity: 'stock_purchase', entityId: purchase.id, after: dto });
    return { ...purchase, priceAlert };
  }

  /** Cancela uma compra lançada errado: tira do estoque e cancela a conta a pagar. */
  async cancelPurchase(tenantId: string, userId: string, id: string) {
    const p = await this.prisma.stockPurchase.findFirst({ where: { id, tenantId } });
    if (!p) throw new NotFoundException('Compra não encontrada.');
    if (p.cancelledAt) return p;
    const done = await this.prisma.$transaction(async (tx) => {
      const lines = (p.items as unknown as { itemId: string; qtyMilli: number }[]) ?? [];
      // Parte da compra já foi usada (venda, produção): cancelar deixaria o estoque negativo e tiraria
      // do financeiro um custo que já virou produto. Nesse caso o caminho é a contagem/perda.
      // O mesmo item pode vir em mais de uma linha: confere a soma, com o item travado.
      const bought = new Map<string, number>();
      for (const l of lines) bought.set(l.itemId, (bought.get(l.itemId) ?? 0) + l.qtyMilli);
      for (const [itemId, qtyMilli] of [...bought].sort(([a], [b]) => a.localeCompare(b))) {
        await tx.$queryRaw`SELECT id FROM stock_items WHERE id = ${itemId}::uuid FOR UPDATE`;
        const item = await tx.stockItem.findUnique({ where: { id: itemId }, select: { name: true, unit: true, qtyMilli: true } });
        if (item && item.qtyMilli < qtyMilli) {
          throw new ConflictException(
            `Não dá para cancelar: parte do item "${item.name}" desta compra já foi usada (hoje há ${fmtQty(item.qtyMilli, item.unit)} e a compra trouxe ${fmtQty(qtyMilli, item.unit)}). ` +
              'Corrija pela contagem do estoque ou registre a perda, para o saldo e o custo ficarem certos.',
          );
        }
      }
      const touched: string[] = [];
      for (const [n, l] of lines.entries()) {
        const exists = await tx.stockItem.findUnique({ where: { id: l.itemId }, select: { id: true } });
        if (!exists) continue;
        // O custo médio também volta: tira da média a quantidade e o preço que esta compra trouxe.
        const entry = await tx.stockMove.findFirst({ where: { tenantId, itemId: l.itemId, refKey: `compra:${p.id}:${n}` }, select: { unitCostCents: true } });
        await this.move(tx, tenantId, l.itemId, 'COMPRA_CANCELADA', -l.qtyMilli, {
          refKey: `compra-cancelada:${p.id}:${n}`,
          userId,
          ...(entry ? { unitCents: entry.unitCostCents, undoUnitCents: entry.unitCostCents } : {}),
        });
        touched.push(l.itemId);
      }
      await this.events.publish(tenantId, 'estoque.compra_cancelada', { purchaseId: p.id }, tx);
      await this.refreshCosts(tx, tenantId, touched);
      return tx.stockPurchase.update({ where: { id }, data: { cancelledAt: new Date() } });
    });
    await this.audit.log({ tenantId, userId, action: 'stock.purchase.cancel', entity: 'stock_purchase', entityId: id, before: p });
    return done;
  }

  // ---------- Contagem e perda ----------

  async adjust(tenantId: string, userId: string, id: string, dto: AdjustDto) {
    return this.prisma.$transaction(async (tx) => {
      const item = await this.lockItem(tx, tenantId, id);
      const delta = toMilli(dto.countedQty) - item.qtyMilli;
      if (delta === 0) return item;
      await this.move(tx, tenantId, id, dto.kind, delta, { userId, note: dto.note?.trim() || undefined });
      return tx.stockItem.findUniqueOrThrow({ where: { id } });
    });
  }

  // ---------- Perdas e uso e consumo ----------

  /**
   * Baixa interna: os itens saem do estoque pelo custo médio e o custo é reclassificado na DRE
   * (evento "estoque.baixa": 3.4 Perdas ou 8.6 Uso e consumo). O caixa não muda: o dinheiro saiu na compra.
   * Clicar duas vezes (mesmo requestId) devolve a mesma baixa.
   */
  async writeOff(tenantId: string, userId: string | null, dto: WriteOffDto) {
    const kind = dto.kind as WriteOffKind;
    if (!WRITE_OFF_REASONS[kind].some((r) => r.code === dto.reason)) throw new BadRequestException('Escolha o motivo.');
    const note = dto.note?.trim() || null;
    if (dto.reason === 'OUTRO' && !note) throw new BadRequestException('Descreva o motivo.');
    const lines = mergeWriteOffLines(dto.items).map((l) => ({ itemId: l.itemId, qtyMilli: toMilli(l.qty) }));
    return this.createWriteOff(tenantId, userId, { kind, reason: dto.reason, note, requestKey: dto.requestId }, async () => lines);
  }

  /**
   * Devolução de entrega que não volta para a venda (perda ou uso e consumo): o pedido já foi cancelado
   * (o cancelamento devolve ao estoque o que a venda tirou) e aqui sai de novo o que a ficha técnica usa,
   * agora como perda/consumo. Assim a baixa não duplica: no fim sai uma vez só. Uma por pedido.
   */
  async writeOffOrder(tenantId: string, userId: string | null, orderId: string, kind: WriteOffKind, note: string | null) {
    return this.createWriteOff(tenantId, userId, { kind, reason: 'DEVOLUCAO', note, orderId, requestKey: `devolucao:${orderId}` }, async (tx) => {
      const order = await tx.order.findFirst({
        where: { id: orderId, tenantId },
        select: { items: { select: { productId: true, quantity: true, options: { select: { optionId: true } } } } },
      });
      if (!order) return [];
      const total = await this.consumptionOf(tx, tenantId, order.items.map(toLine));
      const lines: { itemId: string; qtyMilli: number }[] = [];
      for (const [itemId, qtyMilli] of [...total].sort(([a], [b]) => a.localeCompare(b))) {
        if (qtyMilli > 0 && (await tx.stockItem.findFirst({ where: { id: itemId, tenantId }, select: { id: true } }))) lines.push({ itemId, qtyMilli });
      }
      return lines;
    });
  }

  findOrderWriteOff(tenantId: string, orderId: string) {
    return this.prisma.stockWriteOff.findUnique({ where: { tenantId_requestKey: { tenantId, requestKey: `devolucao:${orderId}` } } });
  }

  private async createWriteOff(
    tenantId: string,
    userId: string | null,
    h: { kind: WriteOffKind; reason: string; note: string | null; orderId?: string; requestKey: string },
    linesOf: (tx: Prisma.TransactionClient) => Promise<{ itemId: string; qtyMilli: number }[]>,
  ) {
    const { kind } = h;
    const existing = () => this.prisma.stockWriteOff.findUnique({ where: { tenantId_requestKey: { tenantId, requestKey: h.requestKey } } });
    const already = await existing();
    if (already) return already;
    const user = userId ? await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true } }) : null;
    const label = `${WRITE_OFF_LABELS[kind]}: ${writeOffReasonLabel(kind, h.reason)}${h.note ? ` · ${h.note}` : ''}`;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const id = randomUUID();
        const saved: { itemId: string; name: string; unit: string; qtyMilli: number; unitCostCents: number; costCents: number; accountCode: string }[] = [];
        for (const line of await linesOf(tx)) {
          const item = await this.lockItem(tx, tenantId, line.itemId);
          if (line.qtyMilli <= 0) throw new BadRequestException(`Informe a quantidade de ${item.name}.`);
          const unitCostCents = stockUnitCost(item);
          await this.move(tx, tenantId, item.id, kind, -line.qtyMilli, { refKey: `baixa:${id}`, userId: userId ?? undefined, note: label, unitCents: unitCostCents });
          saved.push({
            itemId: item.id, name: item.name, unit: item.unit, qtyMilli: line.qtyMilli, unitCostCents,
            costCents: costOfMilli(line.qtyMilli, unitCostCents),
            accountCode: await this.purchaseAccount(tx, tenantId, item.id),
          });
        }
        const created = await tx.stockWriteOff.create({
          data: {
            id, tenantId, kind, reason: h.reason, note: h.note, orderId: h.orderId ?? null, items: json(saved),
            totalCents: saved.reduce((sum, l) => sum + l.costCents, 0),
            userId, userName: user?.name ?? null, requestKey: h.requestKey,
          },
        });
        if (saved.length) await this.events.publish(tenantId, 'estoque.baixa', { writeOffId: id }, tx);
        return created;
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const again = await existing();
        if (again) return again;
      }
      throw e;
    }
  }

  /** Conta da última compra do item (3.1/3.2/3.3); preparo ou item sem compra conta como Alimentos. */
  private async purchaseAccount(tx: Prisma.TransactionClient, tenantId: string, itemId: string) {
    const last = await tx.stockPurchase.findFirst({
      where: { tenantId, cancelledAt: null, items: { array_contains: [{ itemId }] } },
      orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
      select: { accountCode: true },
    });
    return last?.accountCode ?? '3.1';
  }

  /** Relatório de perdas e uso e consumo do período, separado das vendas. */
  async writeOffReport(tenantId: string, from: string, to: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to || daysBetween(from, to) > 366) {
      throw new BadRequestException('Escolha um período de até um ano.');
    }
    const { start, end } = brtRange(from, to);
    const rows = await this.prisma.stockWriteOff.findMany({
      where: { tenantId, createdAt: { gte: start, lt: end } },
      orderBy: { createdAt: 'desc' },
      take: 500,
    });
    const totals = { PERDA: 0, USO_CONSUMO: 0 } as Record<WriteOffKind, number>;
    const byReason = new Map<string, { kind: WriteOffKind; reason: string; label: string; count: number; totalCents: number }>();
    for (const r of rows) {
      const kind = r.kind as WriteOffKind;
      totals[kind] = (totals[kind] ?? 0) + r.totalCents;
      const key = `${kind}:${r.reason}`;
      const g = byReason.get(key) ?? { kind, reason: r.reason, label: writeOffReasonLabel(kind, r.reason), count: 0, totalCents: 0 };
      g.count += 1;
      g.totalCents += r.totalCents;
      byReason.set(key, g);
    }
    const orderIds = rows.map((r) => r.orderId).filter((id): id is string => !!id);
    const numbers = new Map(
      (orderIds.length ? await this.prisma.order.findMany({ where: { tenantId, id: { in: orderIds } }, select: { id: true, number: true } }) : []).map((o) => [o.id, o.number]),
    );
    return {
      totals,
      byReason: [...byReason.values()].sort((a, b) => b.totalCents - a.totalCents),
      rows: rows.map((r) => ({ ...r, reasonLabel: writeOffReasonLabel(r.kind as WriteOffKind, r.reason), orderNumber: r.orderId ? numbers.get(r.orderId) ?? null : null })),
    };
  }

  // ---------- Produção de preparo ----------

  /**
   * Registra uma produção: a matéria-prima ligada ao estoque sai na proporção da receita
   * (ex.: 100 hambúrgueres de uma receita que rende 100 = a receita inteira) e o preparo pronto entra,
   * com o custo de verdade da matéria-prima usada.
   * Se alguém informou o peso real de um corte, sai do estoque o real; o registro guarda previsto x real
   * para o relatório de proporção. Nada vai para o financeiro: a carne já entrou como compra.
   */
  async produce(tenantId: string, userId: string, dto: ProductionDto) {
    const prep = await this.prisma.prep.findFirst({ where: { id: dto.prepId, tenantId } });
    if (!prep) throw new NotFoundException('Preparo não encontrado.');
    const inputs = inputsOf(prep.inputs);
    const used: (number | undefined)[] = [];
    for (const u of dto.used ?? []) {
      if (u.index >= inputs.length) throw new BadRequestException('Essa matéria-prima não está na receita. Atualize a tela e tente de novo.');
      used[u.index] = u.qty;
    }
    const refKey = `producao:${Date.now()}:${Math.random().toString(36).slice(2, 8)}`;
    const result = await this.prisma.$transaction(async (tx) => {
      const stocks = await Promise.all(inputs.map((i) => (i.stockItemId ? tx.stockItem.findFirst({ where: { id: i.stockItemId, tenantId } }) : null)));
      const priced: PrepInput[] = inputs.map((i, k) => (stocks[k] ? { ...i, priceCents: stockUnitCost(stocks[k]!) } : i));
      const lines = productionLines(priced, prep.yieldQty, dto.qty, used);
      let costCents = 0;
      for (const [k, line] of lines.entries()) {
        const milli = toMilli(line.usedQty);
        costCents += costOfMilli(milli, line.priceCents);
        const stock = stocks[k];
        if (stock && milli > 0) await this.move(tx, tenantId, stock.id, 'PRODUCAO_SAIDA', -milli, { unitCents: line.priceCents, refKey, userId, note: prep.name });
      }
      const out = await this.prepStockItem(tx, tenantId, prep);
      const unitCents = roundUnitCost(costCents / dto.qty);
      await this.move(tx, tenantId, out.id, 'PRODUCAO_ENTRADA', toMilli(dto.qty), { unitCents, refKey, userId });
      await this.refreshCosts(tx, tenantId, [out.id]);
      const lot = lotSummary(lines, dto.qty);
      await tx.prepProduction.create({
        data: {
          tenantId,
          prepId: prep.id,
          prepName: prep.name,
          qty: dto.qty,
          unitGrams: prep.blendUnitGrams,
          lines: json(lines),
          plannedCents: lot.plannedCents,
          realCents: lot.realCents,
          hasActual: used.some((u) => typeof u === 'number'),
          refKey,
          userId,
        },
      });
      return { item: await tx.stockItem.findUniqueOrThrow({ where: { id: out.id } }), costCents, unitCostCents: unitCents, lot };
    });
    await this.audit.log({ tenantId, userId, action: 'stock.production', entity: 'prep', entityId: prep.id, after: dto });
    return result;
  }

  /** Relatório de proporção dos preparos: o que a receita pede x o que foi usado de verdade no período. */
  async proportion(tenantId: string, from: string, to: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to || daysBetween(from, to) > 366) {
      throw new BadRequestException('Escolha um período de até um ano.');
    }
    const { start, end } = brtRange(from, to);
    const records = await this.prisma.prepProduction.findMany({ where: { tenantId, createdAt: { gte: start, lt: end } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    return proportionReport(
      records.map((r) => ({ prepId: r.prepId, prepName: r.prepName, qty: r.qty, unitGrams: r.unitGrams, lines: (r.lines as unknown as ProductionLine[]) ?? [], hasActual: r.hasActual })),
    );
  }

  /** Item do estoque do preparo pronto (criado na primeira produção, em unidades). */
  private async prepStockItem(tx: Prisma.TransactionClient, tenantId: string, prep: { id: string; name: string }) {
    const linked = await tx.stockItem.findUnique({ where: { prepId: prep.id } });
    if (linked) return linked;
    const taken = await tx.stockItem.findFirst({ where: { tenantId, name: prep.name }, select: { id: true } });
    return tx.stockItem.create({ data: { tenantId, name: taken ? `${prep.name} (pronto)` : prep.name, unit: 'UN', prepId: prep.id } });
  }

  // ---------- Venda ----------

  /** Quanto de cada item do estoque um conjunto de itens de pedido usa (ficha técnica + combos). */
  private async consumptionOf(db: Db, tenantId: string, lines: SaleLine[]) {
    const total = new Map<string, number>();
    const optionIds = [...new Set(lines.flatMap((l) => l.optionIds ?? []))];
    const options = optionIds.length ? await db.option.findMany({ where: { id: { in: optionIds }, tenantId }, select: { id: true, linkedProductId: true, costItems: true } }) : [];
    const linked = new Map(options.map((o) => [o.id, o.linkedProductId]));
    /** Porção do adicional ligada ao estoque ou a um preparo (ex.: 50 g de bacon). */
    const portions = new Map(options.map((o) => [o.id, items(o.costItems)]));
    const productIds = new Set<string>();
    for (const l of lines) {
      if (l.productId) productIds.add(l.productId);
      for (const o of l.optionIds ?? []) if (linked.get(o)) productIds.add(linked.get(o)!);
    }
    if (!productIds.size) return total;
    const rows = await db.product.findMany({ where: { id: { in: [...productIds] }, tenantId }, select: { id: true, manageStock: true, costItems: true } });
    const products = new Map(rows.map((p) => [p.id, p.manageStock ? items(p.costItems) : []]));
    const managed = new Set(rows.filter((p) => p.manageStock).map((p) => p.id));
    const prepStock = await this.prepStockMap(db, tenantId);
    const addList = (list: CostItem[] | undefined, qty: number) => {
      if (!list?.length) return;
      for (const [id, milli] of productConsumption(list, prepStock)) total.set(id, (total.get(id) ?? 0) + milli * qty);
    };
    for (const l of lines) {
      addList(l.productId ? products.get(l.productId) : undefined, l.quantity);
      for (const o of l.optionIds ?? []) {
        const product = linked.get(o);
        if (product) addList(products.get(product), l.quantity);
        // Adicional com porção: baixa junto com o produto (segue o "Gerenciar estoque" do produto).
        else if (l.productId && managed.has(l.productId)) addList(portions.get(o), l.quantity);
      }
    }
    return total;
  }

  /** Venda: tira do estoque o que a ficha técnica de cada produto usa (uma vez só por pedido). */
  async consumeOrder(tx: Prisma.TransactionClient, tenantId: string, orderId: string) {
    const refKey = `venda:${orderId}`;
    if (await tx.stockMove.findFirst({ where: { tenantId, refKey }, select: { id: true } })) return;
    const order = await tx.order.findFirst({
      where: { id: orderId, tenantId },
      select: { number: true, items: { select: { productId: true, quantity: true, options: { select: { optionId: true } } } } },
    });
    if (!order) return;
    const total = await this.consumptionOf(tx, tenantId, order.items.map(toLine));
    for (const [itemId, milli] of [...total].sort(([a], [b]) => a.localeCompare(b))) {
      const item = await tx.stockItem.findFirst({ where: { id: itemId, tenantId }, select: { id: true } });
      if (!item) continue;
      await this.move(tx, tenantId, itemId, 'VENDA', -milli, { refKey, note: `Pedido #${order.number}` });
    }
  }

  /** Pedido cancelado: devolve ao estoque o que a venda tirou. */
  async returnOrder(tx: Prisma.TransactionClient, tenantId: string, orderId: string) {
    // Reativado e cancelado de novo: devolve o que a reativação tirou.
    const reactivated = await tx.stockMove.findFirst({ where: { tenantId, refKey: `reativa:${orderId}` }, select: { id: true } });
    const refKey = reactivated ? `estorno:${orderId}:2` : `estorno:${orderId}`;
    if (await tx.stockMove.findFirst({ where: { tenantId, refKey }, select: { id: true } })) return;
    for (const m of await tx.stockMove.findMany({ where: { tenantId, refKey: reactivated ? `reativa:${orderId}` : `venda:${orderId}` } })) {
      await this.move(tx, tenantId, m.itemId, 'ESTORNO_VENDA', -m.qtyMilli, { unitCents: m.unitCostCents, refKey, note: m.note ?? undefined });
    }
  }

  /**
   * Pedido cancelado e reativado: tira de novo o que o cancelamento devolveu. Um cancelamento depois disso
   * devolve outra vez (chave `estorno:<id>:2`), já que o pedido só pode ser reativado uma vez.
   */
  async reconsumeOrder(tx: Prisma.TransactionClient, tenantId: string, orderId: string) {
    const refKey = `reativa:${orderId}`;
    if (await tx.stockMove.findFirst({ where: { tenantId, refKey }, select: { id: true } })) return;
    for (const m of await tx.stockMove.findMany({ where: { tenantId, refKey: `estorno:${orderId}` } })) {
      await this.move(tx, tenantId, m.itemId, 'VENDA', -m.qtyMilli, { refKey, note: m.note ?? undefined });
    }
  }

  // ---------- Quanto dá para montar ----------

  async buildable(tenantId: string) {
    const [stock, products, prepStock] = await Promise.all([
      this.prisma.stockItem.findMany({ where: { tenantId }, select: { id: true, name: true, qtyMilli: true } }),
      this.prisma.product.findMany({ where: { tenantId, manageStock: true }, select: { id: true, name: true, active: true, costItems: true }, orderBy: { name: 'asc' } }),
      this.prepStockMap(this.prisma, tenantId),
    ]);
    const balances = new Map(stock.map((s) => [s.id, s.qtyMilli]));
    const names = new Map(stock.map((s) => [s.id, s.name]));
    return products
      .map((p) => {
        const b = buildableUnits(productConsumption(items(p.costItems), prepStock), balances);
        return b ? { productId: p.id, name: p.name, active: p.active, units: b.units, limitedBy: names.get(b.limitingItemId) ?? '' } : null;
      })
      .filter((x) => x !== null);
  }

  // ---------- Custo na ficha técnica ----------

  /**
   * Ficha técnica de um produto ao salvar: item do estoque pega o custo médio × quantidade,
   * preparo pega o custo de 1 unidade × quantidade. Item ou preparo apagado vira item comum.
   */
  async resolveCostItems(tenantId: string, list: CostItem[], db: Db = this.prisma): Promise<CostItem[]> {
    const prepIds = [...new Set(list.map((i) => i.prepId).filter((x): x is string => !!x))];
    const stockIds = [...new Set(list.map((i) => i.stockItemId).filter((x): x is string => !!x))];
    const preps = new Map((prepIds.length ? await db.prep.findMany({ where: { tenantId, id: { in: prepIds } } }) : []).map((p) => [p.id, p]));
    const stock = new Map((stockIds.length ? await db.stockItem.findMany({ where: { tenantId, id: { in: stockIds } } }) : []).map((s) => [s.id, s]));
    return list.map((i) => {
      const plain = { name: i.name, kind: i.kind, costCents: i.costCents };
      if (i.stockItemId) {
        const s = stock.get(i.stockItemId);
        if (!s) return plain;
        const qty = i.stockQty && i.stockQty > 0 ? i.stockQty : 1;
        return { name: i.name?.trim() || s.name, kind: i.kind, costCents: costOfMilli(toMilli(qty), stockUnitCost(s)), stockItemId: s.id, stockQty: qty };
      }
      if (i.prepId) {
        const p = preps.get(i.prepId);
        if (!p) return plain;
        const qty = i.prepQty && i.prepQty > 0 ? i.prepQty : 1;
        return { name: i.name?.trim() || p.name, kind: i.kind, costCents: prepItemCost(p.unitCostCents, qty), prepId: p.id, prepQty: qty };
      }
      return plain;
    });
  }

  /** Matéria-prima de um preparo: a que está no estoque usa o custo médio como preço. */
  async resolvePrepInputs(tenantId: string, inputs: PrepInput[], db: Db = this.prisma): Promise<PrepInput[]> {
    const ids = [...new Set(inputs.map((i) => i.stockItemId).filter((x): x is string => !!x))];
    const stock = new Map((ids.length ? await db.stockItem.findMany({ where: { tenantId, id: { in: ids } } }) : []).map((s) => [s.id, s]));
    return inputs.map(({ stockItemId, ...rest }) => {
      const s = stockItemId ? stock.get(stockItemId) : undefined;
      return s ? { ...rest, priceCents: stockUnitCost(s), stockItemId: s.id } : rest;
    });
  }

  /**
   * O custo de itens do estoque mudou (compra, produção): atualiza os preparos que os usam
   * e a ficha técnica dos produtos que usam os itens ou esses preparos.
   */
  async refreshCosts(db: Db, tenantId: string, stockItemIds: string[], prepIds: string[] = []) {
    const changedStock = new Set(stockItemIds);
    const changedPreps = new Set(prepIds);
    if (changedStock.size) {
      for (const p of await db.prep.findMany({ where: { tenantId } })) {
        const list = inputsOf(p.inputs);
        if (!list.some((i) => i.stockItemId && changedStock.has(i.stockItemId))) continue;
        const inputs = await this.resolvePrepInputs(tenantId, list, db);
        await db.prep.update({ where: { id: p.id }, data: { inputs: json(inputs), unitCostCents: prepSummary(inputs, p.yieldQty).unitCostCents } });
        changedPreps.add(p.id);
      }
    }
    if (!changedStock.size && !changedPreps.size) return;
    for (const p of await db.product.findMany({ where: { tenantId }, select: { id: true, costItems: true } })) {
      const list = items(p.costItems);
      if (!list.some((i) => (i.stockItemId && changedStock.has(i.stockItemId)) || (i.prepId && changedPreps.has(i.prepId)))) continue;
      await db.product.update({ where: { id: p.id }, data: { costItems: json(await this.resolveCostItems(tenantId, list, db)) } });
    }
    // Adicionais com porção do estoque ou do preparo: o custo acompanha.
    for (const o of await db.option.findMany({ where: { tenantId, NOT: { costItems: { equals: [] } } }, select: { id: true, costItems: true } })) {
      const list = items(o.costItems);
      if (!list.some((i) => (i.stockItemId && changedStock.has(i.stockItemId)) || (i.prepId && changedPreps.has(i.prepId)))) continue;
      const resolved = await this.resolveCostItems(tenantId, list, db);
      await db.option.update({ where: { id: o.id }, data: { costItems: json(resolved), costCents: resolved.reduce((sum, i) => sum + i.costCents, 0) } });
    }
  }

  // ---------- Auxiliares ----------

  /** Custo da ficha de cada produto ativo (para o alerta de preço do insumo). */
  private async productCosts(db: Db, tenantId: string) {
    const list = await db.product.findMany({ where: { tenantId, active: true }, select: { id: true, name: true, priceCents: true, costItems: true } });
    return list.map((p) => ({ id: p.id, name: p.name, priceCents: p.priceCents, cost: unitCost(items(p.costItems)) }));
  }

  private async prepStockMap(db: Db, tenantId: string) {
    const linked = await db.stockItem.findMany({ where: { tenantId, prepId: { not: null } }, select: { id: true, prepId: true } });
    return new Map(linked.map((s) => [s.prepId!, s.id]));
  }

  private async item(tenantId: string, id: string) {
    const item = await this.prisma.stockItem.findFirst({ where: { id, tenantId } });
    if (!item) throw new NotFoundException('Item do estoque não encontrado.');
    return item;
  }

  private async lockItem(tx: Prisma.TransactionClient, tenantId: string, id: string) {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM stock_items WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid FOR UPDATE`;
    if (!rows.length) throw new NotFoundException('Item do estoque não encontrado.');
    return tx.stockItem.findUniqueOrThrow({ where: { id } });
  }

  /** Movimento + saldo (+ custo médio, quando entra com custo). O saldo pode ficar negativo: a venda nunca trava. */
  private async move(
    tx: Prisma.TransactionClient,
    tenantId: string,
    itemId: string,
    kind: StockMoveKind,
    qtyMilli: number,
    o: { unitCents?: number; refKey?: string; userId?: string; note?: string; /** Saída que desfaz uma entrada: tira este custo da média. */ undoUnitCents?: number },
  ) {
    const item = await this.lockItem(tx, tenantId, itemId);
    const entersWithCost = qtyMilli > 0 && (kind === 'COMPRA' || kind === 'PRODUCAO_ENTRADA') && o.unitCents !== undefined;
    const avgCostCents = entersWithCost
      ? weightedAvgCost(item.qtyMilli, item.avgCostCents, qtyMilli, o.unitCents!)
      : qtyMilli < 0 && o.undoUnitCents !== undefined
        ? avgCostWithout(item.qtyMilli, item.avgCostCents, -qtyMilli, o.undoUnitCents)
        : item.avgCostCents;
    const balanceAfterMilli = item.qtyMilli + qtyMilli;
    const alert = qtyMilli < 0 ? stockAlert({ ...item, qtyMilli: balanceAfterMilli }) : null;
    await tx.stockMove.create({
      data: { tenantId, itemId, kind, qtyMilli, unitCostCents: o.unitCents ?? stockUnitCost(item), refKey: o.refKey ?? null, userId: o.userId ?? null, note: o.note ?? null, balanceAfterMilli, alert },
    });
    await tx.stockItem.update({ where: { id: itemId }, data: { qtyMilli: { increment: qtyMilli }, avgCostCents } });
  }
}
