import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Prisma, TableQrCharge } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { AccountChangedError, PaymentAccountsService } from '../payments/payment-accounts.service';
import { GatewayError } from '../payments/gateway-error';
import { backgroundJobsEnabled } from '../config/background-jobs';
import { normalizeDocument } from './document';
import { OrdersService } from './orders.service';
import { SalaoService, type FrozenItem, type FrozenRound } from './salao.service';
import { SalesLockService } from './sales-lock.service';
import type { TableOrderDto } from './cardapio.dto';

export interface TableQrPixView {
  id: string;
  amountCents: number;
  status: 'PENDING' | 'PAID' | 'EXPIRED';
  pixCopyPaste: string | null;
  pixQrImage: string | null;
  expiresAt: string | null;
  /** Número do pedido na cozinha, depois de pago. */
  orderNumber: number | null;
  /** Pix de teste: dá para simular o pagamento. */
  test: boolean;
}

interface Snapshot {
  frozen: FrozenRound;
  notes?: string | null;
  people?: number | null;
}

/** Só consulta o banco de novo depois deste intervalo (a tela do cliente pergunta a cada poucos segundos). */
const RECHECK_MS = 5_000;
/** A rotina de fundo confere os Pix em aberto destas últimas horas (aviso do banco perdido, cliente fechou a tela). */
const SWEEP_WINDOW_MS = 3 * 60 * 60 * 1000;
/** Pix em aberto por mesa ao mesmo tempo (dentro desta janela). */
const MAX_OPEN_PIX_PER_TABLE = 3;
const OPEN_PIX_WINDOW_MS = 30 * 60 * 1000;

/**
 * Pix antecipado do QR da mesa: com a mesa fechada (ninguém abriu), o cliente paga antes e o pedido só vai
 * para a cozinha quando o Pix cai. A cobrança guarda os itens com o preço do momento; paga, vira uma rodada
 * da conta da mesa com o pagamento já lançado (a taxa de serviço continua no fechamento da conta).
 * Cobrança na conta da própria loja, sem split: salão não paga comissão (decisão de 21/12/2026).
 */
@Injectable()
export class TableQrPixService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(TableQrPixService.name);
  private readonly lastCheck = new Map<string, number>();
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentAccountsService,
    private readonly orders: OrdersService,
    private readonly salao: SalaoService,
    private readonly salesLock: SalesLockService,
    private readonly audit: AuditService,
  ) {
    this.orders.onTableQrPaid((provider, externalId, feeCents) => this.markPaid(provider, externalId, feeCents));
  }

  onModuleInit() {
    if (!backgroundJobsEnabled()) return;
    this.timer = setInterval(() => void this.sweep().catch((e) => this.log.error(e)), 60_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Liga ou desliga o Pix antecipado (dono e gerente). Ligar exige a conta de pagamento conectada. */
  async setPrepaid(tenantId: string, userId: string, prepaid: boolean) {
    if (prepaid && !(await this.payments.gatewayFor(tenantId))) {
      throw new ConflictException('Conecte a conta de pagamento da loja (Pagamento online) para receber o Pix pelo QR da mesa.');
    }
    await this.prisma.store.update({ where: { tenantId }, data: { tableQrPrepaid: prepaid } });
    await this.audit.log({ tenantId, userId, action: 'salao.qr_prepaid', entity: 'store', entityId: tenantId, after: { prepaid } });
    return this.salao.tableQrCodes(tenantId);
  }

  /** O cliente na mesa fechada fecha o pedido: gera o Pix com os itens e preços congelados. */
  async create(token: string, dto: TableOrderDto, rawDocument?: string) {
    if (!dto.items.length) throw new BadRequestException('Escolha pelo menos um item.');
    const t = await this.salao.tableByToken(token);
    const store = t.tenant.store!;
    if (!store.tableQrEnabled || !store.tableQrPrepaid) throw new BadRequestException('Esta loja não recebe Pix pelo QR da mesa. Chame o garçom.');
    const requestKey = dto.requestKey ?? null;
    if (requestKey) {
      const same = await this.prisma.tableQrCharge.findUnique({ where: { tableId_requestKey: { tableId: t.id, requestKey } } });
      if (same) return this.view(same);
    }
    const open = await this.prisma.tableTab.findUnique({ where: { openKey: t.id }, select: { id: true } });
    if (open) throw new ConflictException('A mesa já está aberta: o pedido vai direto para a cozinha e você paga no fim. Atualize a página.');
    await this.salesLock.assertNotOverdue(t.tenantId, 'CUSTOMER');
    // Caixa fechado ou loja fechada: não gera o Pix (depois de pago, a rodada entra mesmo assim).
    await this.salesLock.assertCashOpen(t.tenantId, 'CUSTOMER');
    await this.salesLock.assertStoreOpen(t.tenantId, 'CUSTOMER');
    // Cada Pix vira uma cobrança no banco da loja: poucos em aberto por mesa, para ninguém encher a conta de cobranças.
    const waiting = await this.prisma.tableQrCharge.count({
      where: { tableId: t.id, status: 'PENDING', createdAt: { gt: new Date(Date.now() - OPEN_PIX_WINDOW_MS) }, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    });
    if (waiting >= MAX_OPEN_PIX_PER_TABLE) {
      throw new ConflictException('Já tem Pix esperando pagamento nesta mesa. Pague o que está na tela ou chame o garçom.');
    }

    const { priced, costOf } = await this.orders.priceStaffItems(t.tenantId, dto.items);
    if (priced.subtotalCents <= 0) throw new BadRequestException('O pedido está sem valor. Chame o garçom.');
    const items: FrozenItem[] = priced.items.map((i) => ({
      productId: i.productId,
      name: i.name,
      unitPriceCents: i.unitPriceCents,
      listUnitPriceCents: i.listUnitPriceCents,
      unitCostCents: costOf(i.productId, i.options.map((o) => o.optionId)),
      quantity: i.quantity,
      notes: i.notes ?? null,
      totalCents: i.totalCents,
      options: i.options.map((o) => ({ optionId: o.optionId, groupName: o.groupName, name: o.name, priceCents: o.priceCents })),
    }));
    const snapshot: Snapshot = {
      frozen: { items, subtotalCents: priced.subtotalCents, promoDiscountCents: priced.promoDiscountCents },
      notes: dto.notes?.trim() || null,
      people: dto.people ?? null,
    };

    const gateway = await this.payments.gatewayFor(t.tenantId);
    if (!gateway) throw new ConflictException('Esta loja ainda não recebe Pix pelo QR. Chame o garçom.');
    const tenant = await this.prisma.tenant.findUnique({ where: { id: t.tenantId }, select: { cnpj: true } });
    let document: string | null = null;
    if (rawDocument?.replace(/\D/g, '')) {
      document = normalizeDocument(rawDocument);
      if (!document) throw new BadRequestException('CPF inválido. Confira os números ou deixe em branco.');
    }
    // Sem o CPF do cliente, a cobrança sai no CNPJ da loja (como o Pix do caixa).
    document ??= normalizeDocument(tenant?.cnpj);
    if (gateway.requiresDocument && !document) throw new BadRequestException('Para gerar o Pix, informe o seu CPF.');

    let charge;
    try {
      charge = await gateway.createCharge({
        amountCents: priced.subtotalCents,
        method: 'PIX',
        description: `${t.name} · ${store.displayName}`,
        customer: { name: `Cliente da ${t.name} · ${store.displayName}`, phone: '', document },
      });
    } catch (e) {
      if (e instanceof GatewayError) {
        this.log.warn(`Gateway recusou o Pix da mesa (loja ${t.tenantId}): ${e.detail ?? e.message}`);
        throw new BadRequestException(`Não foi possível gerar o Pix: ${e.message}`);
      }
      throw e;
    }
    if (!charge.pixCopyPaste) throw new BadRequestException('O banco não devolveu o código Pix. Tente de novo.');
    let row: TableQrCharge;
    try {
      row = await this.prisma.$transaction(async (tx) => {
        await this.payments.assertSameAccount(tx, t.tenantId, gateway);
        return tx.tableQrCharge.create({
          data: {
            tenantId: t.tenantId,
            tableId: t.id,
            tableName: t.name,
            requestKey,
            snapshot: snapshot as unknown as Prisma.InputJsonValue,
            amountCents: priced.subtotalCents,
            provider: gateway.name,
            externalId: charge.externalId,
            pixCopyPaste: charge.pixCopyPaste,
            pixQrImage: charge.pixQrImage ?? null,
            expiresAt: charge.expiresAt ?? null,
          },
        });
      });
    } catch (e) {
      // Conta trocada no meio, ou dois toques com a mesma chave: cancela a cobrança que sobrou para ninguém pagar.
      const duplicate = (e as { code?: string }).code === 'P2002';
      if (e instanceof AccountChangedError || duplicate) {
        await gateway.cancelCharge(charge.externalId).catch((err) => this.log.warn(`Pix ${charge.externalId} não cancelado: ${(err as Error).message}`));
      }
      if (duplicate && requestKey) {
        const same = await this.prisma.tableQrCharge.findUnique({ where: { tableId_requestKey: { tableId: t.id, requestKey } } });
        if (same) return this.view(same);
      }
      throw e;
    }
    return this.view(row);
  }

  /** Situação do Pix para a tela do cliente. Se o aviso do banco ainda não chegou, confere direto (no máximo a cada 5 s). */
  async status(token: string, id: string) {
    const t = await this.salao.tableByToken(token);
    let row = await this.find(t.id, id);
    if (row.status === 'PENDING' && row.provider !== 'fake' && Date.now() - (this.lastCheck.get(id) ?? 0) > RECHECK_MS) {
      this.lastCheck.set(id, Date.now());
      await this.check(row);
      row = await this.find(t.id, id);
    }
    // Pago, mas a rodada não entrou (queda no meio): tenta de novo.
    if (row.status === 'PAID' && !row.orderId) {
      await this.settle(row).catch((e) => this.log.error(`Rodada do Pix da mesa ${row.id} não entrou: ${(e as Error).message}`));
      row = await this.find(t.id, id);
    }
    return this.view(row);
  }

  async simulate(token: string, id: string) {
    if (process.env.PAYMENTS_FAKE_ENABLED !== 'true') throw new ForbiddenException('Simulação de pagamento desligada.');
    const t = await this.salao.tableByToken(token);
    const row = await this.find(t.id, id);
    if (row.provider !== 'fake') throw new NotFoundException('Só o Pix de teste pode ser simulado.');
    await this.markPaid('fake', row.externalId);
    return this.view(await this.find(t.id, id));
  }

  /**
   * Aviso de pagamento (webhook, consulta ou rotina). Idempotente. Devolve false se não é um Pix de mesa.
   * Pago depois de vencido também vale: o dinheiro caiu, então o pedido vai para a cozinha.
   */
  async markPaid(provider: string, externalId: string, feeCents = 0) {
    const row = await this.prisma.tableQrCharge.findUnique({ where: { provider_externalId: { provider, externalId } } });
    if (!row) return false;
    await this.prisma.tableQrCharge.updateMany({ where: { id: row.id, status: { not: 'PAID' } }, data: { status: 'PAID', paidAt: new Date(), feeCents } });
    if (row.status === 'EXPIRED') this.log.warn(`Pix da mesa ${externalId} pago depois de vencido: a rodada entra mesmo assim.`);
    await this.settle({ ...row, status: 'PAID' });
    return true;
  }

  /** Rotina: confere os Pix em aberto das últimas horas e lança a rodada dos pagos que ficaram sem rodada. */
  async sweep() {
    // Esquece as consultas antigas (a tela do cliente já fechou).
    for (const [id, at] of this.lastCheck) if (Date.now() - at > 10 * 60 * 1000) this.lastCheck.delete(id);
    const since = new Date(Date.now() - SWEEP_WINDOW_MS);
    const pending = await this.prisma.tableQrCharge.findMany({ where: { status: 'PENDING', createdAt: { gt: since }, provider: { not: 'fake' } }, take: 50 });
    for (const row of pending) await this.check(row);
    const orphan = await this.prisma.tableQrCharge.findMany({ where: { status: 'PAID', orderId: null }, take: 50 });
    for (const row of orphan) await this.settle(row).catch((e) => this.log.error(`Rodada do Pix da mesa ${row.id} não entrou: ${(e as Error).message}`));
  }

  private async check(row: TableQrCharge) {
    try {
      const gateway = await this.payments.gatewayFor(row.tenantId);
      const st = gateway && gateway.name === row.provider ? await gateway.chargeStatus(row.externalId) : null;
      if (st?.paid) await this.markPaid(row.provider, row.externalId, st.feeCents ?? 0);
    } catch (e) {
      this.log.warn(`Consulta do Pix da mesa ${row.externalId} falhou: ${(e as Error).message}`);
    }
  }

  private async settle(row: TableQrCharge) {
    if (row.orderId) return;
    await this.salao.roundFromQrPix({ ...row, snapshot: row.snapshot as unknown as Snapshot });
  }

  private async find(tableId: string, id: string) {
    const row = await this.prisma.tableQrCharge.findFirst({ where: { id, tableId } });
    if (!row) throw new NotFoundException('Pix não encontrado.');
    return row;
  }

  private async view(r: TableQrCharge): Promise<TableQrPixView> {
    const expired = r.status === 'EXPIRED' || (r.status === 'PENDING' && !!r.expiresAt && r.expiresAt.getTime() < Date.now());
    const order = r.orderId ? await this.prisma.order.findUnique({ where: { id: r.orderId }, select: { number: true } }) : null;
    return {
      id: r.id,
      amountCents: r.amountCents,
      status: r.status === 'PAID' ? 'PAID' : expired ? 'EXPIRED' : 'PENDING',
      pixCopyPaste: r.status === 'PAID' ? null : r.pixCopyPaste,
      pixQrImage: r.status === 'PAID' ? null : r.pixQrImage,
      expiresAt: r.expiresAt?.toISOString() ?? null,
      orderNumber: order?.number ?? null,
      test: r.provider === 'fake',
    };
  }
}
