import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { prepItemCost, prepSummary, type CostItem, type PrepInput } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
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
  ) {}

  async list(tenantId: string) {
    const [preps, products] = await Promise.all([
      this.prisma.prep.findMany({ where: { tenantId }, orderBy: { name: 'asc' } }),
      this.prisma.product.findMany({ where: { tenantId }, select: { costItems: true } }),
    ]);
    const used = new Map<string, number>();
    for (const p of products) {
      const ids = new Set(((p.costItems as unknown as CostItem[]) ?? []).map((i) => i.prepId).filter(Boolean));
      for (const id of ids) used.set(id!, (used.get(id!) ?? 0) + 1);
    }
    return preps.map((p) => ({ ...p, usedBy: used.get(p.id) ?? 0 }));
  }

  async create(tenantId: string, userId: string, dto: PrepDto) {
    const prep = await this.prisma.prep.create({ data: { tenantId, ...this.data(dto) } });
    await this.audit.log({ tenantId, userId, action: 'prep.create', entity: 'prep', entityId: prep.id, after: dto });
    return prep;
  }

  async update(tenantId: string, userId: string, id: string, dto: PrepDto) {
    const before = await this.prisma.prep.findFirst({ where: { id, tenantId } });
    if (!before) throw new NotFoundException('Preparo não encontrado.');
    const prep = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.prep.update({ where: { id }, data: this.data(dto) });
      await this.refreshProducts(tx, tenantId, new Map([[id, saved]]));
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
      await tx.prep.delete({ where: { id } });
    });
    await this.audit.log({ tenantId, userId, action: 'prep.delete', entity: 'prep', entityId: id, before });
  }

  /**
   * Ficha técnica de um produto ao salvar: item com preparo pega nome e custo do preparo
   * (ex.: 2 × hambúrguer de R$ 4,10 = R$ 8,20). Preparo de outra loja ou apagado vira item comum.
   */
  async resolveItems(tenantId: string, items: CostItem[], db: Db = this.prisma): Promise<CostItem[]> {
    const ids = [...new Set(items.map((i) => i.prepId).filter((x): x is string => !!x))];
    if (!ids.length) return items.map(({ prepId: _p, prepQty: _q, ...rest }) => rest);
    const preps = new Map((await db.prep.findMany({ where: { tenantId, id: { in: ids } } })).map((p) => [p.id, p]));
    return items.map((i) => {
      const prep = i.prepId ? preps.get(i.prepId) : undefined;
      if (!prep) return { name: i.name, kind: i.kind, costCents: i.costCents };
      const qty = i.prepQty && i.prepQty > 0 ? i.prepQty : 1;
      return { name: i.name?.trim() || prep.name, kind: i.kind, costCents: prepItemCost(prep.unitCostCents, qty), prepId: prep.id, prepQty: qty };
    });
  }

  private async refreshProducts(db: Db, tenantId: string, preps: Map<string, { unitCostCents: number }>) {
    const products = await db.product.findMany({ where: { tenantId }, select: { id: true, costItems: true } });
    for (const p of products) {
      const items = (p.costItems as unknown as CostItem[]) ?? [];
      if (!items.some((i) => i.prepId && preps.has(i.prepId))) continue;
      const next = items.map((i) => {
        const prep = i.prepId ? preps.get(i.prepId) : undefined;
        return prep ? { ...i, costCents: prepItemCost(prep.unitCostCents, i.prepQty ?? 1) } : i;
      });
      await db.product.update({ where: { id: p.id }, data: { costItems: next as unknown as Prisma.InputJsonValue } });
    }
  }

  private data(dto: PrepDto) {
    const inputs: PrepInput[] = dto.inputs.map((i) => ({ name: i.name.trim(), qty: i.qty, unit: i.unit, priceCents: i.priceCents }));
    if (inputs.some((i) => !i.name)) throw new BadRequestException('Dê um nome a cada matéria-prima.');
    const { unitCostCents } = prepSummary(inputs, dto.yieldQty);
    return {
      name: dto.name.trim(),
      yieldQty: dto.yieldQty,
      yieldLabel: dto.yieldLabel?.trim() || 'unidade',
      inputs: inputs as unknown as Prisma.InputJsonValue,
      unitCostCents,
    };
  }
}
