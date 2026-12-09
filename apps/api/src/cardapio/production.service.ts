import { ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  isStation,
  printerProfile,
  productionDone,
  resolveComponentStation,
  resolveStation,
  stationsOf,
  type ProductionStation,
} from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { OrdersService } from './orders.service';
import { releaseAt } from './schedule';
import type { ProductionSettingsDto } from './production.dto';

/** Status em que o pedido está liberado para produção (a estação é decidida aqui e fica gravada). */
const LIVE = ['PAID', 'IN_PREPARATION', 'READY'] as const;

/**
 * Produção por estação (cozinha e bar). A regra pura está em `@delivery360/shared` (production.ts).
 * O pedido continua um só: total, pagamentos, estoque e nota fiscal não passam por aqui.
 */
@Injectable()
export class ProductionService {
  private readonly log = new Logger(ProductionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly audit: AuditService,
  ) {}

  // ---------- Configuração ----------

  async settings(tenantId: string) {
    const [store, categories] = await Promise.all([
      this.prisma.store.findUnique({
        where: { tenantId },
        select: {
          productionMode: true,
          kitchenOutput: true,
          barOutput: true,
          kitchenPrinterModel: true,
          kitchenWidthMm: true,
          barPrinterModel: true,
          barWidthMm: true,
          printerSeenAt: true,
        },
      }),
      this.prisma.menuCategory.findMany({
        where: { tenantId },
        orderBy: [{ position: 'asc' }, { name: 'asc' }],
        select: {
          id: true,
          name: true,
          active: true,
          station: true,
          products: { orderBy: [{ position: 'asc' }, { name: 'asc' }], select: { id: true, name: true, active: true, station: true } },
        },
      }),
    ]);
    if (!store) throw new NotFoundException('Loja não encontrada.');
    return { ...store, categories };
  }

  async updateSettings(tenantId: string, userId: string, dto: ProductionSettingsDto) {
    const before = await this.settings(tenantId);
    const data: Prisma.StoreUpdateInput = {
      ...(dto.productionMode !== undefined ? { productionMode: dto.productionMode } : {}),
      ...(dto.kitchenOutput !== undefined ? { kitchenOutput: dto.kitchenOutput } : {}),
      ...(dto.barOutput !== undefined ? { barOutput: dto.barOutput } : {}),
      ...(dto.kitchenWidthMm !== undefined ? { kitchenWidthMm: dto.kitchenWidthMm } : {}),
      ...(dto.barWidthMm !== undefined ? { barWidthMm: dto.barWidthMm } : {}),
    };
    // Modelo da lista pronta: a largura do papel segue o modelo.
    if (dto.kitchenPrinterModel !== undefined) {
      const p = printerProfile(dto.kitchenPrinterModel);
      Object.assign(data, { kitchenPrinterModel: p?.id ?? null }, p ? { kitchenWidthMm: p.widthMm } : {});
    }
    if (dto.barPrinterModel !== undefined) {
      const p = printerProfile(dto.barPrinterModel);
      Object.assign(data, { barPrinterModel: p?.id ?? null }, p ? { barWidthMm: p.widthMm } : {});
    }
    await this.prisma.store.update({ where: { tenantId }, data });
    const { categories: _c, printerSeenAt: _p, ...b } = before;
    await this.audit.log({ tenantId, userId, action: 'producao.config', entity: 'store', entityId: tenantId, before: b, after: dto });
    return this.settings(tenantId);
  }

  /** Estação da categoria (vale para os produtos sem exceção). Vazio = cozinha. */
  async setCategoryStation(tenantId: string, userId: string, id: string, station: ProductionStation | null) {
    const { count } = await this.prisma.menuCategory.updateMany({ where: { id, tenantId }, data: { station } });
    if (!count) throw new NotFoundException('Categoria não encontrada.');
    await this.audit.log({ tenantId, userId, action: 'producao.categoria', entity: 'menu_category', entityId: id, after: { station } });
    return { id, station };
  }

  /** Exceção do produto. Vazio = segue a categoria. */
  async setProductStation(tenantId: string, userId: string, id: string, station: ProductionStation | null) {
    const { count } = await this.prisma.product.updateMany({ where: { id, tenantId }, data: { station } });
    if (!count) throw new NotFoundException('Produto não encontrado.');
    await this.audit.log({ tenantId, userId, action: 'producao.produto', entity: 'product', entityId: id, after: { station } });
    return { id, station };
  }

  // ---------- Encaminhamento ----------

  /**
   * Decide a estação dos itens dos pedidos que acabaram de ser liberados para produção (todos os canais:
   * loja online, salão, PDV, totem e apps) e grava a decisão. Pedido já decidido não muda, mesmo que a
   * regra mude depois. Agendado só é decidido quando chega a hora de começar.
   */
  async assignPending(tenantId: string, now = Date.now()) {
    const pending = await this.prisma.order.findMany({
      where: { tenantId, status: { in: [...LIVE] }, stations: { none: {} } },
      select: {
        id: true,
        status: true,
        scheduledFor: true,
        items: { select: { id: true, name: true, quantity: true, productId: true, station: true, options: { select: { id: true, name: true, optionId: true, station: true } } } },
      },
      take: 100,
    });
    if (!pending.length) return 0;
    const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { productionMode: true, estimatedMinutes: true } });
    const mode = store?.productionMode ?? 'KITCHEN_ONLY';
    const ready = pending.filter((o) => {
      if (o.status !== 'PAID' || !o.scheduledFor) return true;
      return releaseAt(o.scheduledFor, store?.estimatedMinutes ?? 40).getTime() <= now;
    });
    if (!ready.length) return 0;

    // Produtos (e produtos das opções de combo) com a regra da categoria.
    const optionIds = [...new Set(ready.flatMap((o) => o.items.flatMap((i) => i.options.map((x) => x.optionId)).filter((x): x is string => !!x)))];
    const links = optionIds.length
      ? await this.prisma.option.findMany({ where: { id: { in: optionIds }, tenantId }, select: { id: true, linkedProductId: true } })
      : [];
    const linkOf = new Map(links.map((l) => [l.id, l.linkedProductId]));
    const productIds = [
      ...new Set([...ready.flatMap((o) => o.items.map((i) => i.productId)), ...links.map((l) => l.linkedProductId)].filter((x): x is string => !!x)),
    ];
    const products = productIds.length
      ? await this.prisma.product.findMany({ where: { id: { in: productIds }, tenantId }, select: { id: true, station: true, category: { select: { station: true } } } })
      : [];
    const rule = new Map(products.map((p) => [p.id, { station: p.station, categoryStation: p.category.station }]));

    let done = 0;
    for (const o of ready) {
      const items = o.items.map((i) => {
        const main = isStation(i.station) ? i.station : resolveStation(mode, i.productId ? rule.get(i.productId) : null);
        return {
          ...i,
          station: main,
          options: i.options.map((x) => {
            const linked = x.optionId ? linkOf.get(x.optionId) : null;
            return { ...x, station: isStation(x.station) ? x.station : resolveComponentStation(mode, main, linked ? rule.get(linked) : null) };
          }),
        };
      });
      const stations = stationsOf(items);
      try {
        await this.prisma.$transaction(async (tx) => {
          // Outra tela pode ter decidido ao mesmo tempo: quem cria as partes primeiro vale.
          const created = await tx.orderStation.createMany({
            data: (stations.length ? stations : (['KITCHEN'] as ProductionStation[])).map((station) => ({
              tenantId,
              orderId: o.id,
              station,
              // Pedido que já estava em preparo ou pronto antes da divisão segue igual.
              startedAt: o.status !== 'PAID' ? new Date() : null,
              readyAt: o.status === 'READY' ? new Date() : null,
            })),
            skipDuplicates: true,
          });
          if (!created.count) return;
          for (const i of items) {
            await tx.orderItem.updateMany({ where: { id: i.id, station: null }, data: { station: i.station } });
            for (const x of i.options) {
              if (x.station !== i.station) await tx.orderItemOption.updateMany({ where: { id: x.id, station: null }, data: { station: x.station } });
            }
          }
          done++;
        });
      } catch (e) {
        this.log.warn(`Não consegui separar a produção do pedido ${o.id}: ${(e as Error).message}`);
      }
    }
    return done;
  }

  /** Sinal da tela que imprime para a estação (no máximo uma gravação por minuto). */
  async heartbeat(tenantId: string, stations: ProductionStation[]) {
    if (!stations.length) return;
    const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { printerSeenAt: true } });
    const seen = (store?.printerSeenAt ?? {}) as Record<string, string>;
    const now = Date.now();
    if (stations.every((s) => seen[s] && now - Date.parse(seen[s]) < 60_000)) return;
    const next = { ...seen };
    for (const s of stations) next[s] = new Date(now).toISOString();
    await this.prisma.store.update({ where: { tenantId }, data: { printerSeenAt: next } });
  }

  // ---------- Preparo por estação ----------

  private async part(tenantId: string, orderId: string, station: ProductionStation) {
    const find = () =>
      this.prisma.orderStation.findFirst({
        where: { tenantId, orderId, station },
        include: { order: { select: { id: true, status: true, type: true } } },
      });
    let part = await find();
    // Pedido que acabou de chegar e nenhuma tela ainda dividiu: divide agora.
    if (!part && (await this.assignPending(tenantId))) part = await find();
    if (!part) throw new NotFoundException('Esta estação não tem itens neste pedido.');
    return part;
  }

  /** A estação começou: o pedido passa para "em preparo" (se ainda estava novo). */
  async start(tenantId: string, userId: string, orderId: string, station: ProductionStation) {
    const part = await this.part(tenantId, orderId, station);
    await this.prisma.orderStation.updateMany({ where: { id: part.id, startedAt: null }, data: { startedAt: new Date() } });
    if (part.order.status === 'PAID') await this.safeMove(tenantId, userId, orderId, 'IN_PREPARATION');
    return this.state(orderId);
  }

  /**
   * A estação terminou os itens dela. O pedido inteiro só fica "pronto" quando todas as estações
   * terminarem; até lá continua "em preparo".
   */
  async ready(tenantId: string, userId: string, orderId: string, station: ProductionStation) {
    const part = await this.part(tenantId, orderId, station);
    if (!['PAID', 'IN_PREPARATION', 'READY'].includes(part.order.status)) throw new ConflictException('Este pedido já saiu da produção.');
    const now = new Date();
    await this.prisma.orderStation.updateMany({ where: { id: part.id, readyAt: null }, data: { readyAt: now, startedAt: part.startedAt ?? now } });
    const all = await this.prisma.orderStation.findMany({ where: { orderId }, select: { station: true, readyAt: true } });
    if (productionDone(all)) {
      if (part.order.status === 'PAID') await this.safeMove(tenantId, userId, orderId, 'IN_PREPARATION');
      await this.safeMove(tenantId, userId, orderId, 'READY');
    } else if (part.order.status === 'PAID') {
      await this.safeMove(tenantId, userId, orderId, 'IN_PREPARATION');
    }
    return this.state(orderId);
  }

  /** Marcou pronto sem querer: volta enquanto o pedido inteiro ainda não ficou pronto. */
  async undoReady(tenantId: string, orderId: string, station: ProductionStation) {
    const part = await this.part(tenantId, orderId, station);
    if (part.order.status !== 'PAID' && part.order.status !== 'IN_PREPARATION') {
      throw new ConflictException('O pedido inteiro já está pronto. Volte o status pelo painel, se precisar.');
    }
    await this.prisma.orderStation.update({ where: { id: part.id }, data: { readyAt: null } });
    return this.state(orderId);
  }

  private async safeMove(tenantId: string, userId: string, orderId: string, to: 'IN_PREPARATION' | 'READY') {
    try {
      await this.orders.updateStatus(tenantId, userId, orderId, to);
    } catch (e) {
      // Outra tela mudou o status ao mesmo tempo (ex.: a outra estação terminou junto): o resultado é o mesmo.
      if (!(e instanceof ConflictException)) throw e;
    }
  }

  private state(orderId: string) {
    return this.prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      select: { id: true, status: true, stations: { select: { station: true, startedAt: true, readyAt: true, printedAt: true, printCount: true, printError: true } } },
    });
  }

  // ---------- Comandas por estação ----------

  /**
   * Comanda da estação. Automática: só a primeira tela que pedir imprime (idempotente por pedido e estação).
   * Reimpressão: sempre imprime e a comanda sai marcada como REIMPRESSÃO.
   */
  async claimPrint(tenantId: string, orderId: string, station: ProductionStation, reprint: boolean) {
    const part = await this.part(tenantId, orderId, station);
    if (reprint) {
      const p = await this.prisma.orderStation.update({
        where: { id: part.id },
        data: { printedAt: part.printedAt ?? new Date(), printCount: { increment: 1 }, printError: null },
      });
      return { print: true, reprint: p.printCount > 1, printCount: p.printCount };
    }
    const { count } = await this.prisma.orderStation.updateMany({
      where: { id: part.id, printedAt: null },
      data: { printedAt: new Date(), printCount: { increment: 1 }, printError: null },
    });
    const p = await this.prisma.orderStation.findUniqueOrThrow({ where: { id: part.id }, select: { printCount: true } });
    return { print: count === 1, reprint: count === 1 && p.printCount > 1, printCount: p.printCount };
  }

  /** O operador avisou que a comanda não saiu: fica pendente e a tela da estação tenta de novo. */
  async printFailed(tenantId: string, orderId: string, station: ProductionStation, reason?: string) {
    const part = await this.part(tenantId, orderId, station);
    await this.prisma.orderStation.update({
      where: { id: part.id },
      data: { printedAt: null, printError: reason?.trim().slice(0, 200) || 'A comanda não saiu na impressora' },
    });
    return this.state(orderId);
  }

  /** Pedido cancelado depois da comanda impressa: avisa só as estações que já tinham recebido a comanda. */
  async claimCancelNotice(tenantId: string, orderId: string, station: ProductionStation) {
    const part = await this.part(tenantId, orderId, station);
    if (part.order.status !== 'CANCELLED' || !part.printedAt) return { print: false };
    const { count } = await this.prisma.orderStation.updateMany({ where: { id: part.id, cancelNoticeAt: null }, data: { cancelNoticeAt: new Date() } });
    return { print: count === 1 };
  }
}
