import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  compareStores,
  mergeDre,
  mergeStock,
  networkTopItems,
  orderOrigin,
  storeTimezone,
  tzOffsetMinutes,
  type CompareLine,
  type ModuleCode,
  type NetworkCustomer,
  type OrderType,
  type SalesChannel,
  type StockUnit,
} from '@delivery360/shared';
import { activeModuleCodes } from '../access/access.rules';
import { GestaoService } from '../gestao/gestao.service';
import { PrismaService } from '../prisma/prisma.service';

const MAX_DAYS = 366;
const CUSTOMERS_LIMIT = 50;

/** Dias de Brasília (UTC−3 fixo), do começo do primeiro ao fim do último. */
function range(from: string, to: string) {
  const start = new Date(`${from}T03:00:00.000Z`);
  const end = new Date(new Date(`${to}T03:00:00.000Z`).getTime() + 86_400_000);
  if (from > to) throw new BadRequestException('A data inicial é depois da final.');
  if (end.getTime() - start.getTime() > MAX_DAYS * 86_400_000) throw new BadRequestException('Escolha um período de até 1 ano.');
  return { start, end };
}

/**
 * Minhas lojas: comparar as lojas num período, resultado (DRE), estoque e clientes de todas juntas.
 * Só entram lojas ativas em que a pessoa é dona ou gerente e com o módulo da tela ligado.
 */
@Injectable()
export class MyStoresNetworkService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gestao: GestaoService,
  ) {}

  /** Lojas da pessoa com o módulo ligado (`stores`) e as que ficaram de fora por não ter o módulo. */
  async access(userId: string, module: ModuleCode) {
    const rows = await this.prisma.membership.findMany({
      where: { userId, role: { in: ['OWNER', 'MANAGER'] }, tenant: { status: 'ACTIVE' } },
      select: {
        tenant: {
          select: {
            id: true,
            name: true,
            modules: { select: { moduleCode: true, active: true, startsAt: true, endsAt: true } },
            store: { select: { timezone: true, city: true } },
          },
        },
      },
      orderBy: { tenant: { name: 'asc' } },
    });
    if (!rows.length) throw new BadRequestException('Você não é dono nem gerente de nenhuma loja ativa.');
    const on = rows.filter((r) => activeModuleCodes(r.tenant.modules).includes(module));
    return {
      stores: on.map(({ tenant }) => ({ tenantId: tenant.id, name: tenant.name, timezone: storeTimezone(tenant.store) })),
      without: rows.filter((r) => !on.includes(r)).map((r) => r.tenant.name),
    };
  }

  /** Vendas, cancelamentos, origem, horário de pico e mais vendidos de cada loja no período. */
  async compare(userId: string, from: string, to: string) {
    const { start, end } = range(from, to);
    const { stores, without } = await this.access(userId, 'cardapio');
    const ids = stores.map((s) => s.tenantId);
    const [orders, items] = await Promise.all([
      this.prisma.$queryRaw<{ tenant_id: string; type: OrderType; channel: SalesChannel; totem: boolean; phone: boolean; cancelled: boolean; hour: number; orders: number; cents: number }[]>`
        SELECT tenant_id, type::text AS type, channel::text AS channel, totem_id IS NOT NULL AS totem, via_phone AS phone,
               status = 'CANCELLED' AS cancelled, extract(hour FROM created_at)::int AS hour,
               count(*)::int AS orders, COALESCE(sum(total_cents), 0)::float8 AS cents
        FROM orders
        WHERE tenant_id = ANY(${ids}::uuid[]) AND created_at >= ${start} AND created_at < ${end} AND status <> 'AWAITING_PAYMENT'
        GROUP BY 1, 2, 3, 4, 5, 6, 7`,
      this.prisma.$queryRaw<{ tenant_id: string; name: string; quantity: number; cents: number }[]>`
        SELECT o.tenant_id, i.name, sum(i.quantity)::int AS quantity, sum(i.total_cents)::float8 AS cents
        FROM order_items i JOIN orders o ON o.id = i.order_id
        WHERE o.tenant_id = ANY(${ids}::uuid[]) AND o.created_at >= ${start} AND o.created_at < ${end} AND o.status NOT IN ('AWAITING_PAYMENT', 'CANCELLED')
        GROUP BY 1, 2`,
    ]);
    // O banco guarda em UTC; o horário de pico é na hora local de cada loja.
    const offset = new Map(stores.map((s) => [s.tenantId, tzOffsetMinutes(s.timezone) / 60]));
    const lines: CompareLine[] = orders.map((o) => ({
      tenantId: o.tenant_id,
      origin: orderOrigin(o.type, o.channel, o.totem, o.phone),
      hour: (o.hour + offset.get(o.tenant_id)! + 24) % 24,
      cancelled: o.cancelled,
      orders: o.orders,
      cents: o.cents,
    }));
    return {
      from,
      to,
      without,
      ...compareStores(stores.map(({ tenantId, name }) => ({ tenantId, name })), lines),
      topItems: networkTopItems(items.map((i) => ({ tenantId: i.tenant_id, name: i.name, quantity: i.quantity, cents: i.cents }))),
    };
  }

  /** DRE de cada loja lado a lado e somada (só lojas com o módulo Gestão). */
  async result(userId: string, from: string, to: string) {
    range(from, to);
    const { stores, without } = await this.access(userId, 'gestao');
    // Uma de cada vez: a DRE atualiza os lançamentos da loja antes e o banco tem poucas conexões.
    const dres: { tenantId: string; lines: Awaited<ReturnType<GestaoService['dre']>>['lines'] }[] = [];
    for (const s of stores) dres.push({ tenantId: s.tenantId, lines: (await this.gestao.dre(s.tenantId, from, to)).lines });
    return { from, to, without, stores: stores.map(({ tenantId, name }) => ({ tenantId, name })), lines: mergeDre(dres) };
  }

  /** Saldo e custo de cada item em cada loja (o item casa pelo nome). */
  async stock(userId: string) {
    const { stores, without } = await this.access(userId, 'cardapio');
    const items = await this.prisma.stockItem.findMany({
      where: { tenantId: { in: stores.map((s) => s.tenantId) } },
      select: { tenantId: true, name: true, unit: true, qtyMilli: true, avgCostCents: true, minQtyMilli: true },
      orderBy: { name: 'asc' },
    });
    const rows = mergeStock(items.map((i) => ({ ...i, unit: i.unit as StockUnit })));
    return {
      without,
      stores: stores.map(({ tenantId, name }) => ({ tenantId, name })),
      rows,
      total: { items: rows.length, valueCents: rows.reduce((t, r) => t + r.valueCents, 0), alerts: rows.filter((r) => r.alerts).length },
    };
  }

  /**
   * Clientes de todas as lojas: o mesmo celular vira um cliente só, com quanto gastou em cada loja (pedidos concluídos).
   * Só leitura: autorização de ofertas, pontos e fiado continuam separados por loja.
   */
  async customers(userId: string, q: { busca?: string; filtro?: 'varias' }) {
    const { stores, without } = await this.access(userId, 'cardapio');
    const ids = stores.map((s) => s.tenantId);
    const search = q.busca?.trim() ?? '';
    const digits = search.replace(/\D/g, '');
    const like = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
    // Celular de verdade: tira Balcão, Totem e o 0800 dos apps, que juntariam gente diferente.
    const base = Prisma.sql`
      WITH per_store AS (
        SELECT c.phone, c.tenant_id, max(c.name) AS name, count(*)::int AS orders, sum(o.total_cents)::float8 AS cents, max(o.created_at) AS last_at
        FROM customers c JOIN orders o ON o.customer_id = c.id AND o.status = 'COMPLETED'
        WHERE c.tenant_id = ANY(${ids}::uuid[]) AND c.phone ~ '^[1-9][0-9]{9,10}$'
        GROUP BY 1, 2
      ), people AS (
        SELECT phone, (array_agg(name ORDER BY last_at DESC))[1] AS name, count(*)::int AS stores, sum(orders)::int AS orders, sum(cents)::float8 AS cents, max(last_at) AS last_at,
               json_agg(json_build_object('tenantId', tenant_id, 'orders', orders, 'cents', cents) ORDER BY cents DESC) AS by_store
        FROM per_store GROUP BY phone
      )`;
    const filters = [Prisma.sql`TRUE`];
    if (q.filtro === 'varias') filters.push(Prisma.sql`stores > 1`);
    if (search) filters.push(digits.length >= 4 ? Prisma.sql`(name ILIKE ${like} OR phone LIKE ${`%${digits}%`})` : Prisma.sql`name ILIKE ${like}`);
    const [[total], rows] = await Promise.all([
      this.prisma.$queryRaw<{ customers: number; shared: number; shared_cents: number; cents: number }[]>`${base}
        SELECT count(*)::int AS customers, count(*) FILTER (WHERE stores > 1)::int AS shared,
               COALESCE(sum(cents) FILTER (WHERE stores > 1), 0)::float8 AS shared_cents, COALESCE(sum(cents), 0)::float8 AS cents FROM people`,
      this.prisma.$queryRaw<{ phone: string; name: string; orders: number; cents: number; last_at: Date; by_store: NetworkCustomer['byStore'] }[]>`${base}
        SELECT phone, name, orders, cents, last_at, by_store FROM people WHERE ${Prisma.join(filters, ' AND ')} ORDER BY cents DESC, phone LIMIT ${CUSTOMERS_LIMIT}`,
    ]);
    const list: NetworkCustomer[] = rows.map((r) => ({ phone: r.phone, name: r.name, orders: r.orders, spentCents: r.cents, lastOrderAt: r.last_at.toISOString(), byStore: r.by_store }));
    return {
      without,
      stores: stores.map(({ tenantId, name }) => ({ tenantId, name })),
      total: { customers: total.customers, shared: total.shared, sharedCents: total.shared_cents, cents: total.cents },
      limit: CUSTOMERS_LIMIT,
      rows: list,
    };
  }
}
