import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { catalogDiff, networkName, type CatalogDiffRow, type CostItem, type NetworkProduct } from '@delivery360/shared';
import { AuditService } from '../core/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { CatalogCopyDto } from './my-stores.dto';
import { MyStoresNetworkService } from './my-stores-network.service';

type Db = PrismaService | Prisma.TransactionClient;

const include = {
  category: { select: { name: true, station: true, active: true } },
  optionGroups: { orderBy: { position: 'asc' }, include: { options: { orderBy: { position: 'asc' } } } },
} satisfies Prisma.ProductInclude;
type FullProduct = Prisma.ProductGetPayload<{ include: typeof include }>;

const view = (p: FullProduct): NetworkProduct => ({
  id: p.id,
  name: p.name,
  category: p.category.name,
  pdvCode: p.pdvCode,
  priceCents: p.priceCents,
  promoPriceCents: p.promoPriceCents,
  isCombo: p.isCombo,
  groups: p.optionGroups.map((g) => ({ name: g.name, options: g.options.map((o) => ({ id: o.id, name: o.name, priceCents: o.priceCents })) })),
});

/** Ficha técnica na outra loja: leva nome e custo, sem a ligação com o estoque e os preparos (que são de cada loja). */
const plainCosts = (v: Prisma.JsonValue) =>
  ((v as unknown as CostItem[]) ?? []).map(({ name, kind, costCents }) => ({ name, kind, costCents })) as unknown as Prisma.InputJsonValue;

/** Minhas lojas: copia produtos e preços de uma loja para as outras, sempre com prévia. */
@Injectable()
export class MyStoresCatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly network: MyStoresNetworkService,
    private readonly audit: AuditService,
  ) {}

  private products(db: Db, tenantId: string) {
    return db.product.findMany({ where: { tenantId }, include, orderBy: [{ category: { position: 'asc' } }, { position: 'asc' }, { createdAt: 'asc' }] });
  }

  /** Só o que está à venda na origem é copiado. */
  private async source(db: Db, tenantId: string) {
    return (await this.products(db, tenantId)).filter((p) => p.active && p.category.active);
  }

  /** O que falta em cada loja para ficar igual à de origem. Não grava nada. */
  async diff(userId: string, wanted?: string) {
    const { stores, without } = await this.network.access(userId, 'cardapio');
    const sourceId = (stores.find((s) => s.tenantId === wanted) ?? stores[0])?.tenantId;
    if (!sourceId) return { without, sourceId: null, stores: [], products: 0, targets: [] };
    const source = (await this.source(this.prisma, sourceId)).map(view);
    const targets: { tenantId: string; name: string; rows: CatalogDiffRow[] }[] = [];
    for (const s of stores.filter((x) => x.tenantId !== sourceId)) {
      targets.push({ tenantId: s.tenantId, name: s.name, rows: catalogDiff(source, (await this.products(this.prisma, s.tenantId)).map(view)) });
    }
    return { without, sourceId, stores: stores.map(({ tenantId, name }) => ({ tenantId, name })), products: source.length, targets };
  }

  /**
   * Grava o que a pessoa marcou na prévia, tudo ou nada. Refaz a conta na hora: se algum preço mudou
   * depois da prévia (ou já foi copiado), recusa em vez de gravar algo que a pessoa não viu.
   */
  async copy(userId: string, dto: CatalogCopyDto) {
    const { stores } = await this.network.access(userId, 'cardapio');
    const allowed = new Set(stores.map((s) => s.tenantId));
    const targetIds = [...new Set(dto.itens.map((i) => i.destino))].sort();
    if ([dto.origem, ...targetIds].some((id) => !allowed.has(id))) throw new ForbiddenException('Você não tem acesso ao cardápio de uma destas lojas.');
    if (targetIds.includes(dto.origem)) throw new BadRequestException('A loja de destino precisa ser diferente da loja de origem.');

    const done = await this.prisma.$transaction(
      async (tx) => {
        const source = await this.source(tx, dto.origem);
        const byId = new Map(source.map((p) => [p.id, p]));
        const sourceView = source.map(view);
        const result: { tenantId: string; created: string[]; prices: { name: string; changes: CatalogDiffRow['changes'] }[] }[] = [];
        for (const tenantId of targetIds) {
          // Duas cópias ao mesmo tempo para a mesma loja: a segunda espera e refaz a conta.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`catalog-copy:${tenantId}`}))`;
          const rows = new Map(catalogDiff(sourceView, (await this.products(tx, tenantId)).map(view)).map((r) => [r.productId, r]));
          const chosen = new Map(dto.itens.filter((i) => i.destino === tenantId).map((i) => [i.productId, i.signature]));
          const created: string[] = [];
          const prices: { name: string; changes: CatalogDiffRow['changes'] }[] = [];
          for (const [productId, signature] of chosen) {
            const row = rows.get(productId);
            if (!row || row.signature !== signature) throw new ConflictException('O cardápio mudou depois que você abriu a lista. Confira de novo; nada foi copiado.');
            if (row.blocked) throw new BadRequestException(`${row.name}: ${row.blocked}`);
            if (row.kind === 'NEW') {
              await this.create(tx, tenantId, byId.get(productId)!);
              created.push(row.name);
            } else {
              for (const c of row.changes) {
                if (c.option === null) await tx.product.update({ where: { id: c.targetId }, data: { priceCents: c.toCents } });
                else await tx.option.update({ where: { id: c.targetId }, data: { priceCents: c.toCents } });
              }
              prices.push({ name: row.name, changes: row.changes });
            }
          }
          result.push({ tenantId, created, prices });
        }
        return result;
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
    for (const r of done) {
      await this.audit.log({
        tenantId: r.tenantId,
        userId,
        action: 'catalog.copy_from_store',
        entity: 'store',
        entityId: r.tenantId,
        after: { from: dto.origem, created: r.created, prices: r.prices },
      });
    }
    return { created: done.reduce((t, r) => t + r.created.length, 0), updated: done.reduce((t, r) => t + r.prices.length, 0), stores: done.length };
  }

  /** Produto novo na loja de destino: categoria (cria se faltar), foto, preço, adicionais e custos. Sem promoção nem preço de app. */
  private async create(tx: Prisma.TransactionClient, tenantId: string, p: FullProduct) {
    const categories = await tx.menuCategory.findMany({ where: { tenantId }, select: { id: true, name: true } });
    const categoryId =
      categories.find((c) => networkName(c.name) === networkName(p.category.name))?.id ??
      (await tx.menuCategory.create({ data: { tenantId, name: p.category.name, station: p.category.station, position: categories.length } })).id;
    const position = await tx.product.count({ where: { categoryId } });
    const created = await tx.product.create({
      data: {
        tenantId,
        categoryId,
        position,
        name: p.name,
        description: p.description,
        priceCents: p.priceCents,
        imageUrl: p.imageUrl,
        pdvCode: p.pdvCode,
        manageStock: p.manageStock,
        costItems: plainCosts(p.costItems),
        extraCostBps: p.extraCostBps,
        station: p.station,
        ncm: p.ncm,
        cfop: p.cfop,
      },
    });
    for (const g of p.optionGroups) {
      await tx.optionGroup.create({
        data: {
          tenantId,
          productId: created.id,
          name: g.name,
          minSelect: g.minSelect,
          maxSelect: g.maxSelect,
          position: g.position,
          options: {
            create: g.options.map((o) => ({
              tenantId,
              name: o.name,
              priceCents: o.priceCents,
              costCents: o.costCents,
              pdvCode: o.pdvCode,
              available: o.available,
              position: o.position,
              imageUrl: o.imageUrl,
            })),
          },
        },
      });
    }
  }
}
