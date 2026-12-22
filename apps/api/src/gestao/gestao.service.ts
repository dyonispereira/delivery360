import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { EntryStatus, EntryType, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { GROUPS, fromDbDate, localDate, toDbDate } from './chart';
import { buildDre } from './dre';
import { GestaoSyncService } from './gestao-sync.service';
import { CHANNEL_LABELS, paymentFeeBps, SALES_CHANNELS, type SalesChannel } from '@delivery360/shared';
import { AccountDto, EntryDto, FinanceSettingsDto, UpdateAccountDto, UpdateEntryDto } from './gestao.dto';

const addMonths = (day: string, n: number) => {
  const [y, m, d] = day.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
};

const entryInclude = { account: { select: { id: true, code: true, name: true, group: true } } } satisfies Prisma.FinancialEntryInclude;

type EntryRow = Prisma.FinancialEntryGetPayload<{ include: typeof entryInclude }>;
const view = (e: EntryRow) => ({
  ...e,
  competenceDate: fromDbDate(e.competenceDate),
  dueDate: fromDbDate(e.dueDate),
  paidAt: e.paidAt ? fromDbDate(e.paidAt) : null,
});

/** Lançamentos por página em Contas a pagar e a receber. */
const ENTRIES_PAGE = 500;

@Injectable()
export class GestaoService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly sync: GestaoSyncService,
  ) {}

  /** Antes de mostrar números, garante plano de contas e lançamentos automáticos em dia. */
  private async fresh(tenantId: string) {
    await this.sync.ensureChart(tenantId);
    await this.sync.processPending(tenantId);
  }

  // ---------- Plano de contas ----------

  async accounts(tenantId: string) {
    await this.sync.ensureChart(tenantId);
    const list = await this.prisma.account.findMany({ where: { tenantId } });
    list.sort((a, b) => a.code.localeCompare(b.code, 'pt-BR', { numeric: true }));
    return GROUPS.map((g) => ({ ...g, accounts: list.filter((a) => a.group === g.group) }));
  }

  async createAccount(tenantId: string, userId: string, dto: AccountDto) {
    await this.sync.ensureChart(tenantId);
    const group = GROUPS.find((g) => g.group === dto.group)!;
    const codes = await this.prisma.account.findMany({ where: { tenantId, group: dto.group }, select: { code: true } });
    const next = Math.max(0, ...codes.map((c) => Number(c.code.split('.')[1]) || 0)) + 1;
    const account = await this.prisma.account.create({
      data: { tenantId, group: dto.group, code: `${dto.group}.${next}`, name: dto.name.trim(), kind: group.kind },
    });
    await this.audit.log({ tenantId, userId, action: 'account.create', entity: 'account', entityId: account.id, after: account });
    return account;
  }

  async updateAccount(tenantId: string, userId: string, id: string, dto: UpdateAccountDto) {
    const before = await this.prisma.account.findFirst({ where: { id, tenantId } });
    if (!before) throw new NotFoundException('Conta não encontrada.');
    if (dto.active === false && before.system) throw new BadRequestException('Contas padrão não podem ser desativadas (os lançamentos automáticos usam). Você pode renomear.');
    const after = await this.prisma.account.update({ where: { id }, data: { name: dto.name?.trim(), active: dto.active } });
    await this.audit.log({ tenantId, userId, action: 'account.update', entity: 'account', entityId: id, before, after });
    return after;
  }

  // ---------- Contas a pagar e a receber ----------

  async entries(tenantId: string, q: { type?: EntryType; status?: EntryStatus | 'OVERDUE'; from?: string; to?: string; accountId?: string; search?: string; page?: number }) {
    await this.fresh(tenantId);
    const today = toDbDate(localDate(new Date()));
    const where: Prisma.FinancialEntryWhereInput = {
      tenantId,
      // Preço cheio e descontos (memo) são só do DRE: aqui aparece o dinheiro de verdade.
      memo: false,
      type: q.type,
      accountId: q.accountId,
      ...(q.status === 'OVERDUE' ? { status: 'OPEN', dueDate: { lt: today } } : q.status ? { status: q.status } : { status: { not: 'CANCELLED' } }),
      ...(q.from || q.to ? { dueDate: { ...(q.from ? { gte: toDbDate(q.from) } : {}), ...(q.to ? { lte: toDbDate(q.to) } : {}), ...(q.status === 'OVERDUE' ? { lt: today } : {}) } } : {}),
      ...(q.search ? { OR: [{ description: { contains: q.search, mode: 'insensitive' } }, { counterparty: { contains: q.search, mode: 'insensitive' } }] } : {}),
    };
    // Totais somados no banco: valem para o filtro inteiro, não só para a página da lista.
    const [byStatus, overdue] = await Promise.all([
      this.prisma.financialEntry.groupBy({ by: ['status'], where, _sum: { amountCents: true }, _count: true }),
      this.prisma.financialEntry.aggregate({ where: { AND: [where, { status: 'OPEN', dueDate: { lt: today } }] }, _sum: { amountCents: true } }),
    ]);
    const count = byStatus.reduce((s, g) => s + g._count, 0);
    // Página que deixou de existir (ex.: pagou a última conta dela): mostra a última que tem lançamento.
    const pages = Math.max(1, Math.ceil(count / ENTRIES_PAGE));
    const page = Math.min(Math.max(1, q.page ?? 1), pages);
    const rows = await this.prisma.financialEntry.findMany({
      where, include: entryInclude, orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], skip: (page - 1) * ENTRIES_PAGE, take: ENTRIES_PAGE,
    });
    const total = (st: EntryStatus) => byStatus.find((g) => g.status === st)?._sum.amountCents ?? 0;
    return {
      items: rows.map(view),
      totals: { openCents: total('OPEN'), overdueCents: overdue._sum.amountCents ?? 0, paidCents: total('PAID') },
      count,
      page,
      pageSize: ENTRIES_PAGE,
    };
  }

  async createEntry(tenantId: string, userId: string, dto: EntryDto) {
    const account = await this.prisma.account.findFirst({ where: { id: dto.accountId, tenantId, active: true } });
    if (!account) throw new BadRequestException('Escolha uma conta do plano de contas.');
    const months = dto.repeatMonths ?? 1;
    const created = await this.prisma.$transaction(async (tx) => {
      const out = [];
      for (let i = 0; i < months; i++) {
        const suffix = months > 1 ? ` (${i + 1}/${months})` : '';
        const paid = i === 0 && dto.paidAt;
        out.push(
          await tx.financialEntry.create({
            data: {
              tenantId,
              type: dto.type,
              accountId: account.id,
              description: `${dto.description.trim()}${suffix}`,
              counterparty: dto.counterparty?.trim() || null,
              amountCents: dto.amountCents,
              competenceDate: toDbDate(addMonths(dto.competenceDate, i)),
              dueDate: toDbDate(addMonths(dto.dueDate, i)),
              notes: dto.notes?.trim() || null,
              status: paid ? 'PAID' : 'OPEN',
              paidAt: paid ? toDbDate(dto.paidAt!) : null,
              createdBy: userId,
            },
            include: entryInclude,
          }),
        );
      }
      await this.audit.log({ tenantId, userId, action: 'entry.create', entity: 'financial_entry', entityId: out[0].id, after: { ...dto, count: months } }, tx);
      return out;
    });
    return created.map(view);
  }

  async updateEntry(tenantId: string, userId: string, id: string, dto: UpdateEntryDto) {
    const before = await this.own(tenantId, id);
    if (before.status === 'CANCELLED') throw new ConflictException('Lançamento cancelado não pode ser alterado.');
    // Valores gerados pelos pedidos e entregas vêm da operação: só a descrição e as observações mudam.
    if (before.source !== 'manual' && (dto.amountCents !== undefined || dto.competenceDate !== undefined || dto.accountId !== undefined)) {
      throw new BadRequestException('Este lançamento foi gerado automaticamente pela operação: valor, conta e competência não podem ser alterados.');
    }
    if (dto.accountId) {
      const acc = await this.prisma.account.findFirst({ where: { id: dto.accountId, tenantId } });
      if (!acc) throw new BadRequestException('Conta inválida.');
    }
    const after = await this.prisma.financialEntry.update({
      where: { id },
      data: {
        accountId: dto.accountId,
        description: dto.description?.trim(),
        counterparty: dto.counterparty === undefined ? undefined : dto.counterparty.trim() || null,
        amountCents: dto.amountCents,
        competenceDate: dto.competenceDate ? toDbDate(dto.competenceDate) : undefined,
        dueDate: dto.dueDate ? toDbDate(dto.dueDate) : undefined,
        notes: dto.notes === undefined ? undefined : dto.notes.trim() || null,
      },
      include: entryInclude,
    });
    await this.audit.log({ tenantId, userId, action: 'entry.update', entity: 'financial_entry', entityId: id, before, after });
    return view(after);
  }

  /** Dar baixa (pago ou recebido). */
  /** Baixa: data, forma, conta e quem deu a baixa ficam registrados (e saem ao desfazer). */
  async pay(tenantId: string, userId: string, ids: string[], opts: { paidAt?: string; method?: string; account?: string } = {}) {
    const day = opts.paidAt ?? localDate(new Date());
    if (day > addDays(localDate(new Date()), 1)) throw new BadRequestException('A data do pagamento não pode ser no futuro.');
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    const { count } = await this.prisma.financialEntry.updateMany({
      where: { tenantId, id: { in: ids }, status: 'OPEN', memo: false },
      data: {
        status: 'PAID',
        paidAt: toDbDate(day),
        settleMethod: opts.method ?? null,
        settleAccount: opts.account?.trim() || null,
        paidByName: user?.name.trim().split(/\s+/).slice(0, 2).join(' ') || null,
      },
    });
    if (count === 0) throw new ConflictException('Nada para dar baixa: os lançamentos já estão pagos ou cancelados.');
    await this.audit.log({ tenantId, userId, action: 'entry.pay', entity: 'financial_entry', entityId: ids[0], after: { ids, paidAt: day, method: opts.method, account: opts.account } });
    return { count };
  }

  /** Desfaz a baixa (pagamento lançado por engano). */
  async reopen(tenantId: string, userId: string, id: string) {
    const e = await this.own(tenantId, id);
    if (e.status !== 'PAID') throw new ConflictException('Só dá para reabrir um lançamento pago.');
    await this.prisma.financialEntry.update({ where: { id }, data: { status: 'OPEN', paidAt: null, settleMethod: null, settleAccount: null, paidByName: null } });
    await this.audit.log({ tenantId, userId, action: 'entry.reopen', entity: 'financial_entry', entityId: id, before: { paidAt: e.paidAt, settleMethod: e.settleMethod, settleAccount: e.settleAccount, paidByName: e.paidByName } });
    return { ok: true };
  }

  async cancel(tenantId: string, userId: string, id: string) {
    const e = await this.own(tenantId, id);
    if (e.status === 'CANCELLED') return { ok: true };
    await this.prisma.financialEntry.update({ where: { id }, data: { status: 'CANCELLED' } });
    await this.audit.log({ tenantId, userId, action: 'entry.cancel', entity: 'financial_entry', entityId: id, before: e });
    return { ok: true };
  }

  // ---------- Impostos e taxas ----------

  settings(tenantId: string) {
    return this.sync.rates(this.prisma, tenantId);
  }

  async updateSettings(tenantId: string, userId: string, dto: FinanceSettingsDto) {
    const before = await this.sync.rates(this.prisma, tenantId);
    const target = dto.cmvTargetBps ?? before.cmvTargetBps;
    const alert = dto.cmvAlertBps ?? before.cmvAlertBps;
    if (alert < target) throw new BadRequestException('O CMV aceitável (alerta) precisa ser igual ou maior que o CMV-alvo.');
    const op = [dto.opMonthlyCents, dto.opWorkDays, dto.opUnitsPerDay].map((v, i) => (v !== undefined ? v : [before.opMonthlyCents, before.opWorkDays, before.opUnitsPerDay][i]));
    if (op.some((v) => v == null) && op.some((v) => v != null)) {
      throw new BadRequestException('Custo operacional: preencha despesas do mês, dias trabalhados e unidades por dia, ou deixe os três vazios.');
    }
    const after = await this.prisma.financeSettings.upsert({ where: { tenantId }, create: { tenantId, ...dto }, update: dto });
    await this.audit.log({ tenantId, userId, action: 'finance_settings.update', entity: 'finance_settings', entityId: tenantId, before, after });
    return after;
  }

  // ---------- Margem por produto (ficha técnica x vendas) ----------

  /** Itens vendidos (pedidos entregues/retirados) no período, com o custo gravado na venda. */
  private async soldItems(tenantId: string, from: string, to: string, channel?: SalesChannel) {
    const start = new Date(`${from}T03:00:00Z`);
    const end = new Date(new Date(`${to}T03:00:00Z`).getTime() + 86_400_000);
    return this.prisma.orderItem.findMany({
      where: { order: { tenantId, status: 'COMPLETED', createdAt: { gte: start, lt: end }, ...(channel ? { channel } : {}) } },
      select: { productId: true, name: true, quantity: true, totalCents: true, unitCostCents: true, order: { select: { paymentMethod: true, channel: true } } },
    });
  }

  /** Percentual que sai de cada venda: imposto + taxa do pagamento + comissão do app (se for de app). */
  private async variableBps(tenantId: string) {
    const [rates, channels] = await Promise.all([this.sync.rates(this.prisma, tenantId), this.prisma.channelSetting.findMany({ where: { tenantId } })]);
    return (channel: SalesChannel, method: string) => {
      const cfg = channels.find((c) => c.channel === channel);
      const fee = method === 'APP_ONLINE' ? (cfg?.paymentFeeBps ?? 0) : paymentFeeBps(rates, method);
      return rates.salesTaxBps + fee + (channel === 'LOJA' ? 0 : (cfg?.commissionBps ?? 0));
    };
  }

  async productsMargin(tenantId: string, from: string, to: string, channel?: SalesChannel) {
    if (from > to) throw new BadRequestException('A data inicial é depois da final.');
    const [items, bpsOf, rates] = await Promise.all([this.soldItems(tenantId, from, to, channel), this.variableBps(tenantId), this.sync.rates(this.prisma, tenantId)]);
    const map = new Map<string, { productId: string | null; name: string; quantity: number; revenueCents: number; cmvCents: number; variableCents: number; withoutCost: number }>();
    for (const i of items) {
      const key = i.productId ?? i.name;
      const row = map.get(key) ?? { productId: i.productId, name: i.name, quantity: 0, revenueCents: 0, cmvCents: 0, variableCents: 0, withoutCost: 0 };
      row.quantity += i.quantity;
      row.revenueCents += i.totalCents;
      row.cmvCents += i.unitCostCents * i.quantity;
      row.variableCents += Math.round((i.totalCents * bpsOf(i.order.channel, i.order.paymentMethod)) / 10_000);
      if (i.unitCostCents === 0) row.withoutCost += i.quantity;
      map.set(key, row);
    }
    const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
    const rows = [...map.values()]
      .map((r) => {
        const profitCents = r.revenueCents - r.cmvCents - r.variableCents;
        // Sem ficha em nenhuma venda: CMV desconhecido (não é 0%).
        const unknown = r.withoutCost === r.quantity;
        return { ...r, profitCents, cmvPct: unknown ? null : pct(r.cmvCents, r.revenueCents), resultPct: unknown ? null : pct(profitCents, r.revenueCents) };
      })
      .sort((a, b) => b.profitCents - a.profitCents);
    const total = rows.reduce(
      (t, r) => ({
        quantity: t.quantity + r.quantity,
        revenueCents: t.revenueCents + r.revenueCents,
        cmvCents: t.cmvCents + r.cmvCents,
        variableCents: t.variableCents + r.variableCents,
        profitCents: t.profitCents + r.profitCents,
      }),
      { quantity: 0, revenueCents: 0, cmvCents: 0, variableCents: 0, profitCents: 0 },
    );
    return {
      from,
      to,
      rows,
      total: { ...total, cmvPct: pct(total.cmvCents, total.revenueCents), resultPct: pct(total.profitCents, total.revenueCents) },
      // Faixas do CMV da loja (cores da coluna CMV %).
      cmvTargetBps: rates.cmvTargetBps,
      cmvAlertBps: rates.cmvAlertBps,
      // Produtos vendidos sem ficha técnica: o CMV deles aparece como zero.
      missingCost: rows.filter((r) => r.withoutCost > 0).map((r) => r.name),
    };
  }

  // ---------- Canais de venda ----------

  /**
   * Resultado de cada canal no período (por competência): receita, comissão, taxas, imposto, CMV e o que sobra.
   * Mais o que cada app ainda tem para repassar (vendas pagas no app em aberto).
   */
  async channels(tenantId: string, from: string, to: string) {
    if (from > to) throw new BadRequestException('A data inicial é depois da final.');
    await this.fresh(tenantId);
    const [entries, open, items, settings] = await Promise.all([
      this.prisma.financialEntry.findMany({
        where: { tenantId, channel: { not: null }, status: { not: 'CANCELLED' }, competenceDate: { gte: toDbDate(from), lte: toDbDate(to) }, source: 'cardapio' },
        select: { channel: true, externalKey: true, amountCents: true },
      }),
      this.prisma.financialEntry.findMany({
        where: { tenantId, channel: { not: null }, status: 'OPEN', paymentMethod: 'APP_ONLINE', memo: false },
        select: { channel: true, externalKey: true, amountCents: true, dueDate: true },
      }),
      // CMV dos pedidos que geraram receita no período (todos menos cancelados e PIX não pago).
      this.prisma.orderItem.findMany({
        where: {
          order: {
            tenantId,
            status: { notIn: ['CANCELLED', 'AWAITING_PAYMENT'] },
            createdAt: { gte: new Date(`${from}T03:00:00Z`), lt: new Date(new Date(`${to}T03:00:00Z`).getTime() + 86_400_000) },
          },
        },
        select: { quantity: true, unitCostCents: true, order: { select: { channel: true } } },
      }),
      this.prisma.channelSetting.findMany({ where: { tenantId } }),
    ]);
    const kind = (key: string | null) => key?.split(':')[2] ?? '';
    const sumOf = (rows: { channel: SalesChannel | null; externalKey: string | null; amountCents: number }[], c: SalesChannel, k: string) =>
      rows.filter((e) => e.channel === c && kind(e.externalKey) === k).reduce((t, e) => t + e.amountCents, 0);
    const rows = SALES_CHANNELS.map((channel) => {
      const sales = entries.filter((e) => e.channel === channel && kind(e.externalKey) === 'sale');
      const revenueCents = sales.reduce((t, e) => t + e.amountCents, 0);
      // Comissão do app (iFood, 99, Keeta) ou, na loja própria, a taxa da plataforma Restora360.
      const commissionCents = sumOf(entries, channel, 'commission') + sumOf(entries, channel, 'platform');
      const feeCents = sumOf(entries, channel, 'fee');
      const taxCents = sumOf(entries, channel, 'tax');
      const refundCents = sumOf(entries, channel, 'refund');
      const cmvCents = items.filter((i) => i.order.channel === channel).reduce((t, i) => t + i.unitCostCents * i.quantity, 0);
      const netCents = revenueCents - refundCents - commissionCents - feeCents - taxCents;
      const openSales = open.filter((e) => e.channel === channel && kind(e.externalKey) === 'sale');
      const toReceiveCents = openSales.reduce((t, e) => t + e.amountCents, 0) - sumOf(open, channel, 'commission') - sumOf(open, channel, 'fee');
      const nextPayout = openSales.map((e) => fromDbDate(e.dueDate)).sort()[0] ?? null;
      const cfg = settings.find((x) => x.channel === channel);
      return {
        channel,
        label: CHANNEL_LABELS[channel],
        active: channel === 'LOJA' || !!cfg?.active,
        orders: sales.length,
        revenueCents,
        commissionCents,
        feeCents,
        taxCents,
        netCents,
        cmvCents,
        // Margem de contribuição do canal (antes das despesas fixas).
        resultCents: netCents - cmvCents,
        ticketCents: sales.length ? Math.round(revenueCents / sales.length) : 0,
        toReceive: { count: openSales.length, netCents: toReceiveCents, nextPayout },
      };
    });
    return { from, to, rows };
  }

  /** Repasse do app caiu na conta: baixa das vendas pagas no app com repasse até a data, e da comissão e taxa descontadas. */
  async registerPayout(tenantId: string, userId: string, channel: SalesChannel, until?: string, paidAt?: string) {
    if (channel === 'LOJA') throw new BadRequestException('A loja própria não tem repasse de app.');
    await this.fresh(tenantId);
    const limit = until ?? localDate(new Date());
    const day = paidAt ?? localDate(new Date());
    const rows = await this.prisma.financialEntry.findMany({
      where: { tenantId, channel, status: 'OPEN', paymentMethod: 'APP_ONLINE', memo: false, dueDate: { lte: toDbDate(limit) } },
      select: { id: true, type: true, amountCents: true },
    });
    if (rows.length === 0) throw new ConflictException(`Nada a receber do ${CHANNEL_LABELS[channel]} até ${limit.split('-').reverse().join('/')}.`);
    await this.prisma.financialEntry.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { status: 'PAID', paidAt: toDbDate(day) } });
    const gross = rows.filter((r) => r.type === 'RECEIVABLE').reduce((t, r) => t + r.amountCents, 0);
    const deductions = rows.filter((r) => r.type === 'PAYABLE').reduce((t, r) => t + r.amountCents, 0);
    await this.audit.log({ tenantId, userId, action: 'channel.payout', entity: 'financial_entry', entityId: rows[0].id, after: { channel, until: limit, paidAt: day, gross, deductions } });
    return { count: rows.length, grossCents: gross, deductionsCents: deductions, netCents: gross - deductions };
  }

  // ---------- DRE e resumo ----------

  /** DRE por competência no período (não conta cancelados). */
  async dre(tenantId: string, from: string, to: string) {
    if (from > to) throw new BadRequestException('A data inicial é depois da final.');
    await this.fresh(tenantId);
    const grouped = await this.prisma.financialEntry.groupBy({
      by: ['accountId', 'type'],
      where: { tenantId, status: { not: 'CANCELLED' }, competenceDate: { gte: toDbDate(from), lte: toDbDate(to) } },
      _sum: { amountCents: true },
    });
    const accounts = await this.prisma.account.findMany({ where: { tenantId, id: { in: grouped.map((g) => g.accountId) } } });
    const byId = new Map(accounts.map((a) => [a.id, a]));
    const lines = buildDre(
      grouped.map((g) => {
        const a = byId.get(g.accountId)!;
        return { code: a.code, name: a.name, group: a.group, kind: a.kind, type: g.type, amountCents: g._sum.amountCents ?? 0 };
      }),
    );
    const orders = await this.prisma.order.aggregate({
      where: { tenantId, status: 'COMPLETED', createdAt: { gte: new Date(`${from}T03:00:00Z`), lt: new Date(new Date(`${to}T03:00:00Z`).getTime() + 86_400_000) } },
      _count: true,
      _sum: { totalCents: true },
    });
    // CMV teórico (fichas técnicas das vendas) x CMV real (compras lançadas no grupo 3): a diferença
    // aponta desperdício, porção maior que a ficha, roubo ou ficha desatualizada.
    const sold = await this.soldItems(tenantId, from, to);
    const salesCents = sold.reduce((s, i) => s + i.totalCents, 0);
    const theoreticalCents = sold.reduce((s, i) => s + i.unitCostCents * i.quantity, 0);
    const actualCents = -(lines.find((l) => l.key === 'g3')?.valueCents ?? 0);
    return {
      from,
      to,
      lines,
      orders: { count: orders._count, ticketCents: orders._count ? Math.round((orders._sum.totalCents ?? 0) / orders._count) : 0 },
      cmv: {
        salesCents,
        theoreticalCents,
        theoreticalPct: salesCents ? Math.round((theoreticalCents / salesCents) * 1000) / 10 : null,
        actualCents,
        actualPct: salesCents ? Math.round((actualCents / salesCents) * 1000) / 10 : null,
        missingCostItems: sold.filter((i) => i.unitCostCents === 0).reduce((s, i) => s + i.quantity, 0),
      },
    };
  }

  /**
   * Custo operacional apurado (CMV-01): despesas operacionais da DRE (grupos 4 a 8, sem CMV) de um mês
   * e as unidades vendidas nele (pedidos concluídos). Padrão: o mês passado (Brasília).
   * Serve para preencher o rateio com números reais; não lança nada.
   */
  async opCostFromDre(tenantId: string, month?: string) {
    const today = localDate(new Date());
    const ym = month ?? addMonths(`${today.slice(0, 8)}01`, -1).slice(0, 7);
    if (ym > today.slice(0, 7)) throw new BadRequestException('Escolha um mês que já começou.');
    const from = `${ym}-01`;
    const [y, m] = ym.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const to = `${ym}-${String(last).padStart(2, '0')}`;
    const dre = await this.dre(tenantId, from, to);
    const expensesCents = -dre.lines.filter((l) => ['g4', 'g5', 'g6', 'g7', 'g8'].includes(l.key)).reduce((s, l) => s + l.valueCents, 0);
    const sold = await this.soldItems(tenantId, from, to);
    const units = sold.reduce((s, i) => s + i.quantity, 0);
    const days = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT COUNT(DISTINCT (created_at - interval '3 hours')::date)::int AS n FROM orders
      WHERE tenant_id = ${tenantId}::uuid AND status = 'COMPLETED'
        AND created_at >= ${new Date(`${from}T03:00:00Z`)} AND created_at < ${new Date(new Date(`${to}T03:00:00Z`).getTime() + 86_400_000)}`;
    const workDays = days[0]?.n ?? 0;
    const unitsPerDay = workDays ? Math.max(1, Math.round(units / workDays)) : 0;
    return {
      month: ym,
      from,
      to,
      expensesCents,
      units,
      workDays,
      unitsPerDay,
      // Direto: despesas ÷ unidades do mês (o rateio salvo usa dias × média por dia, que dá quase o mesmo).
      unitCostCents: units > 0 && expensesCents > 0 ? Math.round(expensesCents / units) : null,
    };
  }

  /** Painel da Gestão: contas vencidas e a vencer, e o mês até agora. */
  async summary(tenantId: string) {
    await this.fresh(tenantId);
    const todayStr = localDate(new Date());
    const today = toDbDate(todayStr);
    const in7 = toDbDate(addDays(todayStr, 7));
    const monthStart = `${todayStr.slice(0, 8)}01`;
    const open = await this.prisma.financialEntry.findMany({
      where: { tenantId, status: 'OPEN', memo: false },
      select: { type: true, dueDate: true, amountCents: true },
    });
    const bucket = (type: EntryType) => {
      const l = open.filter((e) => e.type === type);
      const s = (f: (d: Date) => boolean) => l.filter((e) => f(e.dueDate)).reduce((acc, e) => ({ count: acc.count + 1, cents: acc.cents + e.amountCents }), { count: 0, cents: 0 });
      return {
        overdue: s((d) => d < today),
        today: s((d) => d.getTime() === today.getTime()),
        next7: s((d) => d > today && d <= in7),
        total: s(() => true),
      };
    };
    const cash = await this.prisma.financialEntry.groupBy({
      by: ['type'],
      where: { tenantId, status: 'PAID', memo: false, paidAt: { gte: toDbDate(monthStart), lte: today } },
      _sum: { amountCents: true },
    });
    const cashIn = cash.find((c) => c.type === 'RECEIVABLE')?._sum.amountCents ?? 0;
    const cashOut = cash.find((c) => c.type === 'PAYABLE')?._sum.amountCents ?? 0;
    const month = await this.dre(tenantId, monthStart, todayStr);
    const line = (k: string) => month.lines.find((l) => l.key === k)?.valueCents ?? 0;
    return {
      today: todayStr,
      payable: bucket('PAYABLE'),
      receivable: bucket('RECEIVABLE'),
      month: { from: monthStart, to: todayStr, grossCents: line('g1'), netProfitCents: line('netProfit'), cashInCents: cashIn, cashOutCents: cashOut, orders: month.orders },
    };
  }

  private async own(tenantId: string, id: string) {
    // Lançamento memo (preço cheio/desconto) é automático e só de DRE: não se edita nem se dá baixa.
    const e = await this.prisma.financialEntry.findFirst({ where: { id, tenantId, memo: false } });
    if (!e) throw new NotFoundException('Lançamento não encontrado.');
    return e;
  }
}

function addDays(day: string, n: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
