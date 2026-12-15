import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { applyBlend, blendProblem, prepSummary, type CostItem, type PrepInput } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { StockService } from '../estoque/stock.service';
import { PrepDto } from './cardapio.dto';

type Db = PrismaService | Prisma.TransactionClient;

/**
 * Preparos de produção própria (hambúrguer, molho, massa). A receita (matéria-prima + rendimento)
 * dá o custo de 1 unidade; os produtos que usam o preparo na ficha técnica acompanham esse custo.
 */
@Injectable()
export class PrepsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly stock: StockService,
  ) {}

  async list(tenantId: string) {
    const [preps, products, linked] = await Promise.all([
      this.prisma.prep.findMany({ where: { tenantId }, orderBy: { name: 'asc' } }),
      this.prisma.product.findMany({ where: { tenantId }, select: { costItems: true } }),
      this.prisma.stockItem.findMany({ where: { tenantId, prepId: { not: null } }, select: { id: true, prepId: true } }),
    ]);
    const stockOf = new Map(linked.map((s) => [s.prepId, s.id]));
    const used = new Map<string, number>();
    for (const p of products) {
      const ids = new Set(((p.costItems as unknown as CostItem[]) ?? []).map((i) => i.prepId).filter(Boolean));
      for (const id of ids) used.set(id!, (used.get(id!) ?? 0) + 1);
    }
    return preps.map((p) => ({ ...p, usedBy: used.get(p.id) ?? 0, stockItemId: stockOf.get(p.id) ?? null }));
  }

  async create(tenantId: string, userId: string, dto: PrepDto) {
    const prep = await this.prisma.prep.create({ data: { tenantId, ...(await this.data(tenantId, dto)) } });
    await this.audit.log({ tenantId, userId, action: 'prep.create', entity: 'prep', entityId: prep.id, after: dto });
    return prep;
  }

  async update(tenantId: string, userId: string, id: string, dto: PrepDto) {
    const before = await this.prisma.prep.findFirst({ where: { id, tenantId } });
    if (!before) throw new NotFoundException('Preparo não encontrado.');
    const prep = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.prep.update({ where: { id }, data: await this.data(tenantId, dto, tx) });
      await this.stock.refreshCosts(tx, tenantId, [], [id]);
      return saved;
    });
    await this.audit.log({ tenantId, userId, action: 'prep.update', entity: 'prep', entityId: id, before, after: dto });
    return prep;
  }

  /** Apagar: os produtos que usavam o preparo ficam com o último custo, como item comum. */
  async remove(tenantId: string, userId: string, id: string) {
    const before = await this.prisma.prep.findFirst({ where: { id, tenantId } });
    if (!before) throw new NotFoundException('Preparo não encontrado.');
    await this.prisma.$transaction(async (tx) => {
      const products = await tx.product.findMany({ where: { tenantId }, select: { id: true, costItems: true } });
      for (const p of products) {
        const items = (p.costItems as unknown as CostItem[]) ?? [];
        if (!items.some((i) => i.prepId === id)) continue;
        const next = items.map((i) => (i.prepId === id ? { name: i.name, kind: i.kind, costCents: i.costCents } : i));
        await tx.product.update({ where: { id: p.id }, data: { costItems: next as unknown as Prisma.InputJsonValue } });
      }
      // Adicional que usava o preparo: fica com o último custo, digitado.
      for (const o of await tx.option.findMany({ where: { tenantId }, select: { id: true, costItems: true } })) {
        const items = (o.costItems as unknown as CostItem[]) ?? [];
        if (!items.some((i) => i.prepId === id)) continue;
        await tx.option.update({ where: { id: o.id }, data: { costItems: items.filter((i) => i.prepId !== id) as unknown as Prisma.InputJsonValue } });
      }
      await tx.stockItem.updateMany({ where: { tenantId, prepId: id }, data: { prepId: null } });
      await tx.prep.delete({ where: { id } });
    });
    await this.audit.log({ tenantId, userId, action: 'prep.delete', entity: 'prep', entityId: id, before });
  }

  /** Ficha técnica ao salvar: preparo e item do estoque pegam o custo atual (ver StockService). */
  resolveItems(tenantId: string, items: CostItem[], db: Db = this.prisma): Promise<CostItem[]> {
    return this.stock.resolveCostItems(tenantId, items, db);
  }

  private async data(tenantId: string, dto: PrepDto, db: Db = this.prisma) {
    const blendUnitGrams = dto.blendUnitGrams ?? null;
    const raw: PrepInput[] = dto.inputs.map((i) => ({
      name: i.name.trim(),
      qty: i.qty,
      unit: i.unit,
      priceCents: i.priceCents,
      ...(i.stockItemId ? { stockItemId: i.stockItemId } : {}),
      ...(blendUnitGrams && typeof i.pct === 'number' ? { pct: i.pct } : {}),
    }));
    if (raw.some((i) => !i.name)) throw new BadRequestException('Dê um nome a cada matéria-prima.');
    let inputs = await this.stock.resolvePrepInputs(tenantId, raw, db);
    if (blendUnitGrams) {
      // Blend: a medida do corte vem do estoque; a quantidade do lote é sempre recalculada pelo percentual.
      const problem = blendProblem(inputs, blendUnitGrams);
      if (problem) throw new BadRequestException(problem);
      inputs = applyBlend(inputs, blendUnitGrams, dto.yieldQty);
    }
    const { unitCostCents } = prepSummary(inputs, dto.yieldQty);
    return {
      name: dto.name.trim(),
      yieldQty: dto.yieldQty,
      yieldLabel: dto.yieldLabel?.trim() || 'unidade',
      inputs: inputs as unknown as Prisma.InputJsonValue,
      unitCostCents,
      blendUnitGrams,
    };
  }
}
