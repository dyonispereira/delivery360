import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { OrderStatus, PaymentMethod, Prisma } from '@prisma/client';
import { serviceFee, type SalaoTable, type TabDetail } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { EventsService } from '../core/events.service';
import { BulkTablesDto, CloseTabDto, TabPaymentDto, TableDto, TableOrderDto, UpdateTabDto, UpdateTableDto } from './cardapio.dto';
import { nullIfRepeated, OrdersService, trackingCode } from './orders.service';
import { activeModuleCodes } from '../access/access.rules';
import { SalesLockService } from './sales-lock.service';

/** Cliente único do salão: o pedido de mesa não tem telefone (o "cliente" é a mesa). */
const SALAO_CUSTOMER_KEY = 'salao';
const KITCHEN: OrderStatus[] = ['PAID', 'IN_PREPARATION'];
/** "Ana Beatriz Souza" → "Ana Beatriz": cabe no cartão da mesa e no comprovante. */
const shortName = (name?: string | null) => name?.trim().split(/\s+/).slice(0, 2).join(' ') || null;
/** Código do QR da mesa: aleatório e difícil de adivinhar. */
/** Item da rodada com preço e custo congelados (Pix antecipado do QR). */
export interface FrozenItem {
  productId: string;
  name: string;
  unitPriceCents: number;
  listUnitPriceCents: number;
  unitCostCents: number;
  quantity: number;
  notes: string | null;
  totalCents: number;
  options: { optionId: string; groupName: string; name: string; priceCents: number }[];
}
export interface FrozenRound {
  items: FrozenItem[];
  subtotalCents: number;
  promoDiscountCents: number;
}

export const QR_NEEDS_OPEN_TAB = 'A mesa ainda não foi aberta. Peça ao garçom para abrir a mesa e depois faça o pedido pelo QR Code.';

const newQrToken = () => randomBytes(12).toString('base64url');
const brl = (c: number) => `R$ ${(c / 100).toFixed(2).replace('.', ',')}`;

/**
 * Salão: o garçom lança os itens da mesa pelo celular, cada envio vira um pedido (rodada) que cai
 * na cozinha e na impressora como qualquer outro, e a conta da mesa soma as rodadas até o fechamento.
 *
 * A venda entra no financeiro só no fechamento (conta 1.1 Salão), já paga, com a forma de pagamento
 * escolhida. A taxa de serviço é da equipe: entra e sai do caixa fora da DRE (11.3 / 11.4).
 */
@Injectable()
export class SalaoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
    private readonly events: EventsService,
    private readonly audit: AuditService,
    private readonly salesLock: SalesLockService,
  ) {}

  // ---------- Mesas ----------

  async listTables(tenantId: string, includeInactive = false): Promise<{ tables: SalaoTable[]; serviceFeeBps: number; cashClosed: boolean; storeClosed: boolean }> {
    const [cashClosed, storeClosed, tables, store] = await Promise.all([
      this.salesLock.cashBlocksOrders(tenantId),
      this.salesLock.storeIsClosed(tenantId),
      this.prisma.diningTable.findMany({
        where: { tenantId, ...(includeInactive ? {} : { active: true }) },
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        include: {
          tabs: {
            where: { status: 'OPEN' },
            take: 1,
            include: {
              orders: {
                select: {
                  status: true,
                  totalCents: true,
                  updatedAt: true,
                  statusHistory: { where: { status: 'READY' }, orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true } },
                },
              },
              payments: { select: { amountCents: true, createdAt: true } },
            },
          },
        },
      }),
      this.prisma.store.findUnique({ where: { tenantId }, select: { serviceFeeBps: true } }),
    ]);
    return {
      /** Caixa fechado (ou de outro dia): a mesa não recebe pedido novo; a tela avisa. */
      cashClosed,
      /** Loja fechada: não abre mesa nova. */
      storeClosed,
      serviceFeeBps: store?.serviceFeeBps ?? 0,
      tables: tables.map((t) => {
        const tab = t.tabs[0];
        const live = tab?.orders.filter((o) => o.status !== 'CANCELLED') ?? [];
        return {
          id: t.id,
          name: t.name,
          position: t.position,
          active: t.active,
          capacity: t.capacity,
          tab: tab
            ? {
                id: tab.id,
                openedAt: tab.openedAt.toISOString(),
                people: tab.people,
                subtotalCents: live.reduce((s, o) => s + o.totalCents, 0),
                totalCents: (() => {
                  const sub = live.reduce((s, o) => s + o.totalCents, 0);
                  return sub + (tab.serviceFee ? serviceFee(sub, store?.serviceFeeBps ?? 0) : 0);
                })(),
                paidCents: tab.payments.reduce((s, p) => s + p.amountCents, 0),
                rounds: live.length,
                readyCount: live.filter((o) => o.status === 'READY').length,
                kitchenCount: live.filter((o) => KITCHEN.includes(o.status)).length,
                // Espera do garçom: desde que a rodada pronta mais antiga ficou pronta.
                readySince:
                  live
                    .filter((o) => o.status === 'READY')
                    .map((o) => (o.statusHistory[0]?.createdAt ?? o.updatedAt).getTime())
                    .sort((a, b) => a - b)
                    .map((ms) => new Date(ms).toISOString())[0] ?? null,
                lastPaymentAt:
                  tab.payments
                    .map((p) => p.createdAt.getTime())
                    .sort((a, b) => b - a)
                    .map((ms) => new Date(ms).toISOString())[0] ?? null,
                waiterId: tab.waiterId,
                waiterName: tab.waiterName,
              }
            : null,
        };
      }),
    };
  }

  async createTable(tenantId: string, dto: TableDto) {
    const name = dto.name.trim();
    const last = await this.prisma.diningTable.aggregate({ where: { tenantId }, _max: { position: true } });
    try {
      return await this.prisma.diningTable.create({ data: { tenantId, name, capacity: dto.capacity ?? null, position: dto.position ?? (last._max.position ?? -1) + 1 } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException(`Já existe a mesa "${name}".`);
      throw e;
    }
  }

  /** "Mesa 1" até "Mesa N", em ordem; as que já existem ficam como estão. */
  async createTables(tenantId: string, dto: BulkTablesDto) {
    const prefix = (dto.prefix ?? 'Mesa').trim();
    const last = await this.prisma.diningTable.aggregate({ where: { tenantId }, _max: { position: true } });
    const start = (last._max.position ?? -1) + 1;
    await this.prisma.diningTable.createMany({
      data: Array.from({ length: dto.count }, (_, i) => ({ tenantId, name: `${prefix} ${i + 1}`, position: start + i })),
      skipDuplicates: true,
    });
    return this.listTables(tenantId, true);
  }

  async updateTable(tenantId: string, id: string, dto: UpdateTableDto) {
    const table = await this.prisma.diningTable.findFirst({ where: { id, tenantId }, include: { tabs: { where: { status: 'OPEN' }, take: 1 } } });
    if (!table) throw new NotFoundException('Mesa não encontrada.');
    if (dto.active === false && table.tabs.length) throw new ConflictException(`A ${table.name} está com a conta aberta. Feche a conta antes.`);
    try {
      return await this.prisma.diningTable.update({
        where: { id },
        data: { name: dto.name?.trim(), position: dto.position, active: dto.active, capacity: dto.capacity },
      });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException(`Já existe a mesa "${dto.name?.trim()}".`);
      throw e;
    }
  }

  /** Mesa sem histórico é apagada; com contas antigas só sai da tela (o histórico fica). */
  async deleteTable(tenantId: string, id: string) {
    const table = await this.prisma.diningTable.findFirst({ where: { id, tenantId }, include: { _count: { select: { tabs: true } }, tabs: { where: { status: 'OPEN' }, take: 1 } } });
    if (!table) throw new NotFoundException('Mesa não encontrada.');
    if (table.tabs.length) throw new ConflictException(`A ${table.name} está com a conta aberta. Feche a conta antes.`);
    if (table._count.tabs > 0) {
      await this.prisma.diningTable.update({ where: { id }, data: { active: false } });
      return { deleted: false, archived: true };
    }
    await this.prisma.diningTable.delete({ where: { id } });
    return { deleted: true, archived: false };
  }

  async setServiceFee(tenantId: string, bps: number) {
    await this.prisma.store.update({ where: { tenantId }, data: { serviceFeeBps: bps } });
    return { serviceFeeBps: bps };
  }

  // ---------- Pedido da mesa (rodada) ----------

  /** Lança uma rodada na mesa: abre a conta se for a primeira e manda o pedido para a cozinha. */
  async addOrder(tenantId: string, userId: string, tableId: string, dto: TableOrderDto) {
    if (!dto.items.length) throw new BadRequestException('Escolha pelo menos um item.');
    const table = await this.prisma.diningTable.findFirst({ where: { id: tableId, tenantId, active: true } });
    if (!table) throw new NotFoundException('Mesa não encontrada.');
    const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { tenantId: true } });
    if (!store) throw new BadRequestException('Configure a loja em Cardápio e pedidos antes de usar o salão.');

    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    const waiterName = shortName(user?.name);
    return this.createRound(tenantId, table, dto, { userId, waiterName, roundBy: waiterName });
  }

  /**
   * Cria a rodada na conta da mesa (abre a conta se precisar). Pelo garçom (userId) ou pelo cliente no QR Code
   * (sem userId: a conta fica sem garçom até alguém assumir e a comanda sai como "Cliente (QR)").
   */
  private async createRound(
    tenantId: string,
    table: { id: string; name: string },
    dto: TableOrderDto,
    actor: { userId: string | null; waiterName: string | null; roundBy: string | null; fromQr?: boolean },
    /** Pix antecipado do QR já pago: itens e preços congelados na cobrança e o pagamento lançado junto na conta. */
    prepaid?: { chargeId: string; frozen: FrozenRound },
  ) {
    const { userId, waiterName } = actor;
    // Rodada mandada de novo (resposta perdida, toque duplo): devolve a mesma, sem mandar outra para a cozinha.
    const requestKey = prepaid ? `qrpix:${prepaid.chargeId}` : dto.requestKey ? `mesa:${table.id}:${dto.requestKey}` : null;
    const repeated = await this.orders.orderByRequestKey(tenantId, requestKey);
    if (repeated) return { orderId: repeated.id, number: repeated.number, tab: await this.tabDetail(tenantId, repeated.tabId!) };
    // O cliente já pagou o Pix do QR: a rodada entra mesmo com fatura atrasada ou caixa fechado (as travas valeram ao gerar o Pix).
    if (!prepaid) {
      await this.salesLock.assertNotOverdue(tenantId, userId ? 'STAFF' : 'CUSTOMER');
      await this.salesLock.assertCashOpen(tenantId, userId ? 'STAFF' : 'CUSTOMER');
    }
    const { priced, costOf } = prepaid
      ? { priced: prepaid.frozen, costOf: () => 0 }
      : await this.orders.priceStaffItems(tenantId, dto.items);

    const order = await this.orders.withOrderNumber(tenantId, async (tx, number) => {
      // Uma conta aberta por mesa (open_key único): dois garçons ao mesmo tempo caem na mesma conta.
      // A trava é a mesma do fechamento: se o caixa está fechando a conta agora, a rodada espera e cai numa conta nova.
      const [open] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM table_tabs WHERE open_key = ${table.id}::uuid FOR UPDATE`;
      let tab = open ? await tx.tableTab.findUniqueOrThrow({ where: { id: open.id } }) : null;
      // Pelo QR Code só entra pedido em mesa já aberta pelo garçom: o QR fica colado na mesa e quem
      // tirou foto dele não pode mandar pedido de longe para a cozinha.
      if (!tab && actor.fromQr) throw new ConflictException(QR_NEEDS_OPEN_TAB);
      // Loja fechada: não abre mesa nem recebe pelo QR; a mesa já aberta segue com o garçom.
      // Pix do QR já pago não para aqui: o dinheiro caiu, então a rodada entra (as travas valeram ao gerar o Pix).
      if (!prepaid) {
        if (!tab || actor.fromQr) await this.salesLock.assertStoreOpen(tenantId, userId ? 'STAFF' : 'CUSTOMER', tx);
        // Depois da trava da mesa, na mesma ordem do recebimento (mesa e depois caixa).
        await this.salesLock.holdCashOpen(tx, tenantId, userId ? 'STAFF' : 'CUSTOMER');
      }
      if (!tab) {
        tab = await tx.tableTab.create({
          data: { tenantId, tableId: table.id, tableName: table.name, openKey: table.id, people: dto.people ?? null, openedById: userId, waiterId: userId, waiterName },
        });
      } else if (dto.people && dto.people !== tab.people) {
        tab = await tx.tableTab.update({ where: { id: tab.id }, data: { people: dto.people } });
      }
      const customer = await tx.customer.upsert({
        where: { tenantId_phone: { tenantId, phone: SALAO_CUSTOMER_KEY } },
        update: {},
        create: { tenantId, phone: SALAO_CUSTOMER_KEY, name: 'Salão' },
      });
      const created = await tx.order.create({
        data: {
          tenantId,
          number,
          trackingCode: trackingCode(),
          requestKey,
          customerId: customer.id,
          type: 'DINE_IN',
          status: 'PAID',
          channel: 'LOJA',
          customerName: tab.tableName,
          customerPhone: '',
          tabId: tab.id,
          tableName: tab.tableName,
          waiterName: actor.roundBy,
          notes: dto.notes?.trim() || null,
          subtotalCents: priced.subtotalCents,
          promoDiscountCents: priced.promoDiscountCents,
          deliveryFeeCents: 0,
          totalCents: priced.subtotalCents,
          // Provisório: a forma de pagamento de verdade é gravada no fechamento da conta.
          paymentMethod: 'CASH_ON_DELIVERY',
          items: {
            create: priced.items.map((i) => ({
              productId: i.productId,
              name: i.name,
              unitPriceCents: i.unitPriceCents,
              listUnitPriceCents: i.listUnitPriceCents,
              unitCostCents: 'unitCostCents' in i ? (i as FrozenItem).unitCostCents : costOf(i.productId, i.options.map((o) => o.optionId)),
              quantity: i.quantity,
              notes: i.notes,
              totalCents: i.totalCents,
              options: { create: i.options.map((o) => ({ optionId: o.optionId, groupName: o.groupName, name: o.name, priceCents: o.priceCents })) },
            })),
          },
          statusHistory: { create: { status: 'PAID', userId, note: `${tab.tableName}${actor.roundBy ? ` · ${actor.roundBy}` : ''}` } },
        },
      });
      if (prepaid) {
        // O Pix já caiu: entra como pagamento da conta, e a cobrança fica presa a esta rodada (uma só).
        await tx.tabPayment.create({ data: { tenantId, tabId: tab.id, method: 'PIX', amountCents: priced.subtotalCents, label: 'Pix pago no QR' } });
        const { count } = await tx.tableQrCharge.updateMany({ where: { id: prepaid.chargeId, orderId: null }, data: { orderId: created.id } });
        if (!count) throw new ConflictException('Este Pix já virou uma rodada.');
      }
      return created;
    }).catch(nullIfRepeated) ?? (await this.orders.firstByRequestKey(tenantId, requestKey));
    return { orderId: order.id, number: order.number, tab: await this.tabDetail(tenantId, order.tabId!) };
  }

  /**
   * Rodadas prontas na cozinha: o painel "prontos para servir" do garçom. Inclui mesa já liberada
   * com pedido que ficou na cozinha (o garçom entrega e marca como servido).
   */
  async readyRounds(tenantId: string) {
    const orders = await this.prisma.order.findMany({
      where: { tenantId, type: 'DINE_IN', status: 'READY', tabId: { not: null } },
      orderBy: { updatedAt: 'asc' },
      take: 50,
      include: {
        items: { select: { id: true, name: true, quantity: true, notes: true, options: { select: { name: true } } } },
        statusHistory: { where: { status: 'READY' }, orderBy: { createdAt: 'desc' }, take: 1, select: { createdAt: true } },
        tab: { select: { tableId: true, waiterId: true, waiterName: true } },
      },
    });
    return orders.map((o) => ({
      id: o.id,
      number: o.number,
      tableId: o.tab?.tableId ?? null,
      tableName: o.tableName,
      waiterName: o.waiterName,
      tabWaiterId: o.tab?.waiterId ?? null,
      tabWaiterName: o.tab?.waiterName ?? null,
      readyAt: (o.statusHistory[0]?.createdAt ?? o.updatedAt).toISOString(),
      items: o.items.map((i) => ({ id: i.id, name: i.name, quantity: i.quantity, notes: i.notes, options: i.options.map((x) => x.name) })),
    }));
  }

  /** O garçom levou à mesa: a rodada sai da tela (pronto → servido). */
  async markServed(tenantId: string, userId: string, orderId: string) {
    const order = await this.prisma.order.findFirst({ where: { id: orderId, tenantId, type: 'DINE_IN' }, select: { status: true } });
    if (!order) throw new NotFoundException('Pedido não encontrado.');
    if (order.status !== 'READY') throw new ConflictException('Só dá para marcar como servido quando a cozinha deixar pronto.');
    await this.orders.updateStatus(tenantId, userId, orderId, 'COMPLETED', 'Servido na mesa');
    return { ok: true };
  }

  /** Outro garçom passa a cuidar da mesa (troca de turno, ajuda): os avisos de prato pronto vão para ele. */
  async assumeTab(tenantId: string, userId: string, tabId: string) {
    const tab = await this.prisma.tableTab.findFirst({ where: { id: tabId, tenantId, status: 'OPEN' }, select: { id: true, tableName: true, waiterName: true } });
    if (!tab) throw new NotFoundException('Conta aberta não encontrada.');
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    const waiterName = shortName(user?.name);
    await this.prisma.tableTab.update({ where: { id: tab.id }, data: { waiterId: userId, waiterName } });
    await this.audit.log({ tenantId, userId, action: 'tab.assumed', entity: 'table_tab', entityId: tab.id, before: { waiterName: tab.waiterName }, after: { waiterName } });
    return this.tabDetail(tenantId, tab.id);
  }

  // ---------- QR Code da mesa ----------

  /** Liga ou desliga o pedido pelo QR Code (e garante o código de cada mesa). */
  async setTableQr(tenantId: string, enabled: boolean) {
    await this.prisma.store.update({ where: { tenantId }, data: { tableQrEnabled: enabled } });
    return this.tableQrCodes(tenantId);
  }

  /** Mesas com o link do QR Code, para imprimir. Cria o código de quem ainda não tem. */
  async tableQrCodes(tenantId: string) {
    const missing = await this.prisma.diningTable.findMany({ where: { tenantId, qrToken: null }, select: { id: true } });
    for (const t of missing) await this.prisma.diningTable.update({ where: { id: t.id }, data: { qrToken: newQrToken() } });
    const [tables, store] = await Promise.all([
      this.prisma.diningTable.findMany({ where: { tenantId, active: true }, orderBy: [{ position: 'asc' }, { createdAt: 'asc' }], select: { id: true, name: true, qrToken: true } }),
      this.prisma.store.findUnique({ where: { tenantId }, select: { tableQrEnabled: true, tableQrPrepaid: true, displayName: true } }),
    ]);
    return { enabled: !!store?.tableQrEnabled, prepaid: !!store?.tableQrPrepaid, storeName: store?.displayName ?? '', tables: tables.map((t) => ({ id: t.id, name: t.name, token: t.qrToken! })) };
  }

  /** Troca o código de uma mesa (ex.: o adesivo foi copiado): o QR antigo para de funcionar. */
  async resetTableQr(tenantId: string, tableId: string) {
    const t = await this.prisma.diningTable.findFirst({ where: { id: tableId, tenantId } });
    if (!t) throw new NotFoundException('Mesa não encontrada.');
    await this.prisma.diningTable.update({ where: { id: t.id }, data: { qrToken: newQrToken() } });
    return this.tableQrCodes(tenantId);
  }

  async tableByToken(token: string) {
    const t = await this.prisma.diningTable.findUnique({
      where: { qrToken: token },
      include: {
        tenant: {
          select: {
            status: true,
            modules: { select: { moduleCode: true, active: true, startsAt: true, endsAt: true } },
            store: { select: { slug: true, displayName: true, logoUrl: true, tableQrEnabled: true, tableQrPrepaid: true } },
          },
        },
      },
    });
    const modules = t ? activeModuleCodes(t.tenant.modules) : [];
    if (!t || !t.active || t.tenant.status !== 'ACTIVE' || !t.tenant.store || !modules.includes('salao') || !modules.includes('cardapio')) throw new NotFoundException('Mesa não encontrada. Chame o garçom.');
    return t;
  }

  /** O que o cliente vê ao ler o QR: a loja, a mesa e a conta até agora. */
  async publicTable(token: string) {
    const t = await this.tableByToken(token);
    const store = t.tenant.store!;
    const tab = await this.prisma.tableTab.findUnique({ where: { openKey: t.id }, select: { id: true } });
    const detail = tab ? await this.tabDetail(t.tenantId, tab.id) : null;
    const storeClosed = await this.salesLock.storeIsClosed(t.tenantId);
    const calls = await this.prisma.tableCall.findMany({ where: { tableId: t.id, resolvedAt: null, reason: 'BILL' }, select: { reason: true } });
    return {
      slug: store.slug,
      storeName: store.displayName,
      tableName: t.name,
      enabled: store.tableQrEnabled,
      /**
       * Mesa aberta pelo garçom: o cliente pede e paga no fim. Fechada: só com o Pix antecipado, se a loja ligou.
       * Nos dois casos, só com o caixa da loja aberto e a loja aberta.
       */
      canOrder: store.tableQrEnabled && (!!tab || store.tableQrPrepaid) && !(await this.salesLock.cashBlocksOrders(t.tenantId)) && !storeClosed,
      /** Mesa fechada com o Pix antecipado ligado: o pedido só vai para a cozinha depois que o Pix cai. */
      payFirst: store.tableQrEnabled && store.tableQrPrepaid && !tab,
      storeClosed,
      pendingCalls: calls.map((c) => c.reason),
      tab: detail
        ? {
            items: detail.rounds.filter((r) => r.status !== 'CANCELLED').flatMap((r) => r.items.map((i) => ({ name: i.name, quantity: i.quantity, totalCents: i.totalCents }))),
            subtotalCents: detail.subtotalCents,
            serviceFeeCents: detail.serviceFeeCents,
            totalCents: detail.totalCents,
            paidCents: detail.paidCents,
          }
        : null,
    };
  }

  /** Pedido do cliente pelo QR: vira uma rodada da mesa e vai direto para a cozinha. */
  async publicOrder(token: string, dto: TableOrderDto) {
    if (!dto.items.length) throw new BadRequestException('Escolha pelo menos um item.');
    const t = await this.tableByToken(token);
    if (!t.tenant.store!.tableQrEnabled) throw new BadRequestException('Esta loja não recebe pedido pelo QR Code. Chame o garçom.');
    const r = await this.createRound(t.tenantId, t, dto, { userId: null, waiterName: null, roundBy: 'Cliente (QR)', fromQr: true });
    return { number: r.number, table: await this.publicTable(token) };
  }

  /**
   * Pix antecipado do QR pago: vira a rodada da mesa (abre a conta se ninguém abriu) com o pagamento lançado.
   * Idempotente pela cobrança: aviso repetido do banco devolve a mesma rodada.
   */
  async roundFromQrPix(charge: { id: string; tenantId: string; tableId: string; tableName: string; snapshot: { frozen: FrozenRound; notes?: string | null; people?: number | null } }) {
    const { frozen, notes, people } = charge.snapshot;
    return this.createRound(
      charge.tenantId,
      { id: charge.tableId, name: charge.tableName },
      { items: [], notes: notes ?? undefined, people: people ?? undefined },
      { userId: null, waiterName: null, roundBy: 'Cliente (QR · Pix pago)' },
      { chargeId: charge.id, frozen },
    );
  }

  /** Cliente chama o garçom ou pede a conta. Um chamado aberto por motivo (apertar de novo não repete). */
  async callWaiter(token: string, reason: 'BILL') {
    const t = await this.tableByToken(token);
    if (!t.tenant.store!.tableQrEnabled) throw new BadRequestException('Chame o garçom pessoalmente.');
    const open = await this.prisma.tableCall.findFirst({ where: { tableId: t.id, reason, resolvedAt: null } });
    if (!open) await this.prisma.tableCall.create({ data: { tenantId: t.tenantId, tableId: t.id, tableName: t.name, reason } });
    return this.publicTable(token);
  }

  /** Chamados abertos, do mais antigo para o mais novo (tela do garçom). */
  async openCalls(tenantId: string) {
    const calls = await this.prisma.tableCall.findMany({ where: { tenantId, resolvedAt: null, reason: 'BILL' }, orderBy: { createdAt: 'asc' }, take: 50 });
    return calls.map((c) => ({ id: c.id, tableId: c.tableId, tableName: c.tableName, reason: c.reason, createdAt: c.createdAt.toISOString() }));
  }

  async resolveCall(tenantId: string, userId: string, id: string) {
    const r = await this.prisma.tableCall.updateMany({ where: { id, tenantId, resolvedAt: null }, data: { resolvedAt: new Date(), resolvedById: userId } });
    if (!r.count) throw new NotFoundException('Chamado não encontrado.');
    return this.openCalls(tenantId);
  }

  // ---------- Conta ----------

  async openTabOf(tenantId: string, tableId: string) {
    const tab = await this.prisma.tableTab.findFirst({ where: { tenantId, openKey: tableId }, select: { id: true } });
    return tab ? this.tabDetail(tenantId, tab.id) : null;
  }

  /** Conta com o consumo, a taxa de serviço, os pagamentos já feitos e quanto falta. */
  private async loadTab(db: Prisma.TransactionClient | PrismaService, tenantId: string, tabId: string) {
    const [tab, store] = await Promise.all([
      db.tableTab.findFirst({
        where: { id: tabId, tenantId },
        include: {
          orders: { orderBy: { createdAt: 'asc' }, include: { items: { include: { options: true } } } },
          payments: { orderBy: { createdAt: 'asc' } },
        },
      }),
      db.store.findUnique({ where: { tenantId }, select: { serviceFeeBps: true } }),
    ]);
    if (!tab) throw new NotFoundException('Conta não encontrada.');
    const feeBps = store?.serviceFeeBps ?? 0;
    const open = tab.status === 'OPEN';
    const subtotalCents = open ? tab.orders.filter((o) => o.status !== 'CANCELLED').reduce((s, o) => s + o.totalCents, 0) : tab.subtotalCents;
    const serviceFeeCents = open ? (tab.serviceFee ? serviceFee(subtotalCents, feeBps) : 0) : tab.serviceFeeCents;
    const totalCents = subtotalCents + serviceFeeCents;
    const paidCents = tab.payments.reduce((s, p) => s + p.amountCents, 0);
    return { tab, feeBps, subtotalCents, serviceFeeCents, totalCents, paidCents, remainingCents: totalCents - paidCents };
  }

  async tabDetail(tenantId: string, tabId: string): Promise<TabDetail> {
    const { tab, feeBps, subtotalCents, serviceFeeCents, totalCents, paidCents, remainingCents } = await this.loadTab(this.prisma, tenantId, tabId);
    const qrCreditCents = await this.qrPixCreditCents(this.prisma, tab.orders);
    return {
      id: tab.id,
      tableId: tab.tableId,
      tableName: tab.tableName,
      status: tab.status,
      people: tab.people,
      waiterId: tab.waiterId,
      waiterName: tab.waiterName,
      openedAt: tab.openedAt.toISOString(),
      closedAt: tab.closedAt?.toISOString() ?? null,
      rounds: tab.orders.map((o) => ({
        id: o.id,
        number: o.number,
        status: o.status,
        waiterName: o.waiterName,
        createdAt: o.createdAt.toISOString(),
        notes: o.notes,
        totalCents: o.totalCents,
        items: o.items.map((i) => ({ id: i.id, name: i.name, quantity: i.quantity, totalCents: i.totalCents, notes: i.notes, options: i.options.map((x) => ({ name: x.name })) })),
      })),
      subtotalCents,
      serviceFeeBps: feeBps,
      serviceFee: tab.serviceFee,
      serviceFeeCents,
      totalCents,
      payments: tab.payments.map((p) => ({ id: p.id, method: p.method, amountCents: p.amountCents, label: p.label, createdAt: p.createdAt.toISOString() })),
      paidCents,
      remainingCents,
      qrCreditCents,
      paymentMethod: tab.paymentMethod,
    };
  }

  private async lockOpenTab(tx: Prisma.TransactionClient, tenantId: string, tabId: string) {
    // Trava a conta enquanto mexe nos pagamentos: dois celulares ao mesmo tempo não passam do total.
    const rows = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM table_tabs WHERE id = ${tabId}::uuid AND tenant_id = ${tenantId}::uuid FOR UPDATE`;
    if (!rows.length) throw new NotFoundException('Conta não encontrada.');
    if (rows[0].status !== 'OPEN') throw new ConflictException('Esta conta já foi fechada.');
  }

  /** Taxa de serviço sim ou não nesta conta (o cliente pode recusar). */
  async updateTab(tenantId: string, userId: string, tabId: string, dto: UpdateTabDto) {
    await this.prisma.$transaction(async (tx) => {
      await this.lockOpenTab(tx, tenantId, tabId);
      if (dto.people !== undefined) {
        // Quantidade real de pessoas (pode passar dos lugares da mesa). Não mexe em valores.
        const before = await tx.tableTab.findUnique({ where: { id: tabId }, select: { people: true } });
        await tx.tableTab.update({ where: { id: tabId }, data: { people: dto.people } });
        await this.audit.log({ tenantId, userId, action: 'tab.people', entity: 'table_tab', entityId: tabId, before: { people: before?.people ?? null }, after: { people: dto.people } }, tx);
      }
      if (dto.serviceFee === undefined) return;
      await tx.tableTab.update({ where: { id: tabId }, data: { serviceFee: dto.serviceFee } });
      const { tab, paidCents, totalCents } = await this.loadTab(tx, tenantId, tabId);
      // O crédito do Pix do QR (rodada paga e cancelada) pode passar do total: sai como devolução no fechamento.
      if (paidCents > totalCents && paidCents - totalCents > (await this.qrPixCreditCents(tx, tab.orders))) {
        throw new ConflictException(`Já foram pagos ${brl(paidCents)}, mais que o novo total (${brl(totalCents)}). Estorne um pagamento antes.`);
      }
      await this.audit.log({ tenantId, userId, action: 'tab.service_fee', entity: 'table_tab', entityId: tabId, after: { serviceFee: dto.serviceFee } }, tx);
    });
    return this.tabDetail(tenantId, tabId);
  }

  /** Registra um pagamento (um cartão, um Pix, dinheiro): dá baixa na conta, mas a mesa só fecha quitada. */
  async addPayment(tenantId: string, userId: string, tabId: string, dto: TabPaymentDto) {
    await this.prisma.$transaction(async (tx) => {
      await this.lockOpenTab(tx, tenantId, tabId);
      const { remainingCents } = await this.loadTab(tx, tenantId, tabId);
      if (remainingCents <= 0) throw new ConflictException('A conta já está paga. É só liberar a mesa.');
      if (dto.amountCents > remainingCents) throw new BadRequestException(`Falta só ${brl(remainingCents)} nesta conta.`);
      if (dto.method === 'CASH_ON_DELIVERY') await this.requireCashDrawer(tx, tenantId);
      const p = await tx.tabPayment.create({
        data: { tenantId, tabId, method: dto.method, amountCents: dto.amountCents, label: dto.label?.trim() || null, userId },
      });
      await this.audit.log({ tenantId, userId, action: 'tab.payment', entity: 'table_tab', entityId: tabId, after: { paymentId: p.id, method: p.method, amountCents: p.amountCents } }, tx);
    });
    return this.tabDetail(tenantId, tabId);
  }

  /**
   * Dinheiro no salão entra na gaveta do caixa do PDV (o resumo do caixa soma os pagamentos da mesa no horário dele).
   * Com o PDV contratado, receber em dinheiro exige caixa aberto e de hoje; sem isso o dinheiro não entraria
   * em caixa nenhum e não apareceria na conferência. A trava (FOR UPDATE) impede fechar o caixa no meio.
   */
  private async requireCashDrawer(tx: Prisma.TransactionClient, tenantId: string) {
    const pdv = await tx.tenantModule.findUnique({ where: { tenantId_moduleCode: { tenantId, moduleCode: 'pdv' } } });
    if (!pdv || !activeModuleCodes([pdv]).includes('pdv')) return;
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM cash_sessions WHERE open_key = ${tenantId}::uuid FOR UPDATE`;
    if (!rows.length) throw new ConflictException('Abra o caixa (Balcão > Caixa) antes de receber em dinheiro na mesa.');
    await this.salesLock.assertCashOfToday(tx, tenantId);
  }

  /** Desfaz um pagamento lançado errado (só com a conta aberta). */
  async removePayment(tenantId: string, userId: string, tabId: string, paymentId: string) {
    await this.prisma.$transaction(async (tx) => {
      await this.lockOpenTab(tx, tenantId, tabId);
      const p = await tx.tabPayment.findFirst({ where: { id: paymentId, tabId, tenantId } });
      if (!p) throw new NotFoundException('Pagamento não encontrado.');
      await tx.tabPayment.delete({ where: { id: p.id } });
      await this.audit.log({ tenantId, userId, action: 'tab.payment_removed', entity: 'table_tab', entityId: tabId, before: { paymentId: p.id, method: p.method, amountCents: p.amountCents } }, tx);
    });
    return this.tabDetail(tenantId, tabId);
  }

  /**
   * Libera a mesa: só com a conta quitada (os pagamentos somam o total). Atalho: com `paymentMethod`
   * e nada pago ainda, registra o total de uma vez nessa forma (um pagamento só).
   * Finaliza o que ainda estava aberto (o cliente já está indo embora) e manda a venda para o financeiro.
   */
  async closeTab(tenantId: string, userId: string, tabId: string, dto: CloseTabDto) {
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await this.lockOpenTab(tx, tenantId, tabId);
      if (dto.serviceFee !== undefined) await tx.tableTab.update({ where: { id: tabId }, data: { serviceFee: dto.serviceFee } });
      let state = await this.loadTab(tx, tenantId, tabId);
      if (dto.external && state.remainingCents > 0) {
        // Recebimento externo: a maquininha passou por fora do sistema. Registra o que falta como cartão e conclui.
        await tx.tabPayment.create({ data: { tenantId, tabId, method: 'CARD_ON_DELIVERY', amountCents: state.remainingCents, label: 'Recebimento externo', userId } });
        state = await this.loadTab(tx, tenantId, tabId);
      } else if (dto.paymentMethod && state.paidCents === 0 && state.remainingCents > 0) {
        if (dto.paymentMethod === 'CASH_ON_DELIVERY') await this.requireCashDrawer(tx, tenantId);
        await tx.tabPayment.create({ data: { tenantId, tabId, method: dto.paymentMethod, amountCents: state.remainingCents, userId } });
        state = await this.loadTab(tx, tenantId, tabId);
      }
      const { tab, subtotalCents, serviceFeeCents, totalCents, paidCents, remainingCents } = state;
      if (remainingCents > 0) throw new ConflictException(`Ainda falta receber ${brl(remainingCents)} para liberar a mesa.`);
      if (remainingCents < 0) {
        // Rodada paga pelo Pix do QR e depois cancelada: o valor ficou de crédito na mesa. Na saída, o que sobrou
        // vira devolução ao cliente (Contas a pagar), só até o valor dessas rodadas canceladas.
        const credit = await this.qrPixCreditCents(tx, tab.orders);
        if (!credit || -remainingCents > credit) {
          throw new ConflictException(`Os pagamentos passam do total em ${brl(-remainingCents)}. Estorne o pagamento a mais antes de liberar.`);
        }
        if (!dto.refundExcess) {
          throw new ConflictException(`Sobrou ${brl(-remainingCents)} do Pix pago no QR (rodada cancelada). Devolva ao cliente e confirme para liberar a mesa.`);
        }
      }

      // Pagamento e produção são coisas separadas: com pedido ainda na cozinha, a equipe decide o que fazer.
      const inKitchen = tab.orders.filter((o) => o.status === 'PAID' || o.status === 'IN_PREPARATION');
      // Recebimento externo não trava: com pedido na cozinha, a cozinha termina (fluxo do PR #99).
      if (dto.external && !dto.kitchen) dto.kitchen = 'KEEP';
      if (inKitchen.length && !dto.kitchen) {
        throw new ConflictException(
          `${inKitchen.length === 1 ? `O pedido #${inKitchen[0].number} ainda está` : `Os pedidos ${inKitchen.map((o) => `#${o.number}`).join(', ')} ainda estão`} na cozinha. ` +
            'Escolha se finaliza junto ou se deixa a cozinha terminar.',
        );
      }
      const keep = dto.kitchen === 'KEEP' ? new Set(inKitchen.map((o) => o.id)) : new Set<string>();

      const payments = await tx.tabPayment.findMany({ where: { tabId }, orderBy: { createdAt: 'asc' } });
      // Forma de pagamento "principal" (a de maior valor), para relatórios por pedido.
      const byMethod = new Map<string, number>();
      for (const p of payments) byMethod.set(p.method, (byMethod.get(p.method) ?? 0) + p.amountCents);
      const main = ([...byMethod.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'CASH_ON_DELIVERY') as PaymentMethod;

      await tx.tableTab.update({
        where: { id: tabId },
        data: { status: 'CLOSED', openKey: null, closedAt: now, closedById: userId, paymentMethod: payments.length ? main : null, subtotalCents, serviceFeeCents, totalCents },
      });
      for (const o of tab.orders.filter((x) => x.status !== 'CANCELLED')) {
        if (keep.has(o.id)) {
          // Fica na cozinha com a conta paga; o garçom marca como servido/entregue depois.
          await tx.order.update({ where: { id: o.id }, data: { paymentMethod: main } });
          await tx.orderStatusHistory.create({ data: { orderId: o.id, status: o.status, userId, note: 'Mesa liberada com o pedido na cozinha' } });
          await this.orders.publishReceived(tx, o.id, tenantId, o.totalCents, main);
          continue;
        }
        await tx.order.update({ where: { id: o.id }, data: { paymentMethod: main, status: 'COMPLETED', deliveredAt: o.deliveredAt ?? now } });
        if (o.status !== 'COMPLETED') {
          await tx.orderStatusHistory.create({ data: { orderId: o.id, status: 'COMPLETED', userId, note: 'Conta da mesa fechada' } });
          await this.events.publish(tenantId, 'pedido.status', { orderId: o.id, from: o.status, to: 'COMPLETED', totalCents: o.totalCents }, tx);
        }
        // Venda por pedido: só imposto e descontos (o dinheiro entra pelos pagamentos da conta, abaixo).
        await this.orders.publishReceived(tx, o.id, tenantId, o.totalCents, main);
      }
      // Mesa liberada: chamados abertos dela (garçom, conta) ficam atendidos.
      await tx.tableCall.updateMany({ where: { tenantId, tableId: tab.tableId, resolvedAt: null }, data: { resolvedAt: now, resolvedById: userId } });
      // Cada pagamento entra no caixa com a sua forma (cartão 1, cartão 2, Pix...), com a parte da taxa de serviço.
      if (paidCents > 0) await this.events.publish(tenantId, 'salao.conta_fechada', { tabId }, tx);
      await this.audit.log(
        { tenantId, userId, action: 'tab.close', entity: 'table_tab', entityId: tabId, after: { subtotalCents, serviceFeeCents, payments: payments.map((p) => [p.method, p.amountCents]) } },
        tx,
      );
    });
    return this.tabDetail(tenantId, tabId);
  }

  /** Quanto das rodadas canceladas desta conta o cliente já tinha pago pelo Pix do QR (vira crédito na mesa). */
  private async qrPixCreditCents(db: Prisma.TransactionClient | PrismaService, orders: { id: string; status: string }[]) {
    const cancelled = orders.filter((o) => o.status === 'CANCELLED').map((o) => o.id);
    if (!cancelled.length) return 0;
    const r = await db.tableQrCharge.aggregate({ where: { orderId: { in: cancelled }, status: 'PAID' }, _sum: { amountCents: true } });
    return r._sum.amountCents ?? 0;
  }

  /** Contas fechadas hoje (para o caixa conferir). */
  async closedToday(tenantId: string) {
    const start = new Date();
    start.setHours(start.getHours() - 16);
    const tabs = await this.prisma.tableTab.findMany({
      where: { tenantId, status: 'CLOSED', closedAt: { gte: start } },
      orderBy: { closedAt: 'desc' },
      take: 100,
      select: { id: true, tableName: true, closedAt: true, totalCents: true, serviceFeeCents: true, paymentMethod: true, people: true },
    });
    return tabs.map((t) => ({ ...t, closedAt: t.closedAt?.toISOString() ?? null }));
  }
}
