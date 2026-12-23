import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { localDay, storeTimezone } from '@delivery360/shared';
import { activeModuleCodes } from '../access/access.rules';
import { CommissionBillingService } from '../comissao/commission-billing.service';
import { PrismaService } from '../prisma/prisma.service';
import { openState } from './opening-hours';

/** O dia do caixa vira às 6h da loja: o turno da noite que passa da meia-noite fecha com calma. */
export const CASH_DAY_STARTS_AT_HOUR = 6;

/** Caixa aberto num dia que já acabou, no fuso da loja. Trava a venda até alguém fechar e abrir o de hoje. */
export const isStaleCash = (openedAt: Date, tz: string, now = new Date()) =>
  localDay(openedAt, tz) < localDay(new Date(now.getTime() - CASH_DAY_STARTS_AT_HOUR * 3_600_000), tz);

/** Quem lê o erro: a equipe da loja sabe da fatura; o cliente, não. */
export type LockAudience = 'STAFF' | 'CUSTOMER';

type Db = Prisma.TransactionClient | PrismaService;

/**
 * As travas de venda (decisões do Talles, 22 e 23/12/2026):
 * - loja fechada (horário ou botão "Loja aberta"): nenhum pedido novo da própria loja; mesa já aberta segue com o garçom.
 *   Os apps (iFood, 99Food, Keeta) seguem o horário de cada app;
 * - caixa fechado: a loja não lança pedido (balcão, telefone, mesa, QR da mesa e totem). Site e apps não entram aqui;
 * - caixa de outro dia: nada entra nele até fechar e abrir o de hoje;
 * - fatura da Restora360 em atraso (se o bloqueio está ligado no admin): nenhum pedido novo, em canal nenhum, nem dos apps
 *   (iFood, 99Food, Keeta: o evento fica com erro e o dono reprocessa depois de pagar; o pedido no app não é cancelado por nós).
 *   Pedido que já existia continua: a cozinha termina, o caixa recebe e a mesa fecha a conta.
 */
@Injectable()
export class SalesLockService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: CommissionBillingService,
  ) {}

  /** Chame depois de conferir a repetição: o pedido aceito antes do bloqueio devolve o mesmo. */
  async assertNotOverdue(tenantId: string, audience: LockAudience) {
    if (!(await this.billing.isBlocked(tenantId))) return;
    throw new BadRequestException(
      audience === 'CUSTOMER'
        ? 'Esta loja não está recebendo pedidos no momento. Fale direto com o restaurante.'
        : 'Pedidos bloqueados: há fatura da Restora360 em atraso. O dono paga em Faturas e a loja volta a vender.',
    );
  }

  /** Loja aberta agora? Pelo horário de funcionamento ou, sem ele, pelo botão "Loja aberta". */
  async storeIsClosed(tenantId: string, db: Db = this.prisma) {
    const store = await db.store.findUnique({ where: { tenantId } });
    return !!store && !openState(store).open;
  }

  /** Pedido novo só com a loja aberta. Chame depois de conferir a repetição. Dentro de uma transação, passe o `tx`. */
  async assertStoreOpen(tenantId: string, audience: LockAudience, db: Db = this.prisma) {
    if (!(await this.storeIsClosed(tenantId, db))) return;
    if (audience === 'CUSTOMER') throw new BadRequestException('A loja está fechada no momento.');
    throw new ConflictException('A loja está fechada. Abra em Loja online > Dados da loja, ou ajuste o horário, para receber pedidos.');
  }

  /** Recusa se o caixa aberto é de outro dia. Sem caixa aberto, passa (quem precisa de caixa confere à parte). */
  async assertCashOfToday(db: Db, tenantId: string) {
    const [session, store] = await Promise.all([
      db.cashSession.findUnique({ where: { openKey: tenantId }, select: { openedAt: true } }),
      db.store.findUnique({ where: { tenantId }, select: { timezone: true, city: true } }),
    ]);
    const tz = storeTimezone(store);
    if (!session || !isStaleCash(session.openedAt, tz)) return;
    const day = localDay(session.openedAt, tz).split('-').reverse().join('/');
    throw new ConflictException(`O caixa aberto é de ${day}. Feche esse caixa (Balcão > Caixa) e abra o de hoje para continuar.`);
  }

  /** Loja sem o PDV contratado não tem caixa para abrir: a trava do caixa fechado não vale para ela. */
  private async cashState(db: Db, tenantId: string): Promise<'OPEN' | 'CLOSED' | 'STALE'> {
    const [session, store, pdv] = await Promise.all([
      db.cashSession.findUnique({ where: { openKey: tenantId }, select: { openedAt: true } }),
      db.store.findUnique({ where: { tenantId }, select: { timezone: true, city: true } }),
      db.tenantModule.findUnique({ where: { tenantId_moduleCode: { tenantId, moduleCode: 'pdv' } } }),
    ]);
    if (!pdv || !activeModuleCodes([pdv]).includes('pdv')) return 'OPEN';
    if (!session) return 'CLOSED';
    return isStaleCash(session.openedAt, storeTimezone(store)) ? 'STALE' : 'OPEN';
  }

  /** Para a tela avisar antes de montar o pedido. */
  async cashBlocksOrders(tenantId: string) {
    return (await this.cashState(this.prisma, tenantId)) !== 'OPEN';
  }

  /** Pedido novo lançado na loja: só com o caixa de hoje aberto. Chame depois de conferir a repetição. */
  async assertCashOpen(tenantId: string, audience: LockAudience, db: Db = this.prisma) {
    const state = await this.cashState(db, tenantId);
    if (state === 'OPEN') return;
    if (audience === 'CUSTOMER') throw new ConflictException('Esta loja não está recebendo pedidos no momento. Chame a equipe.');
    if (state === 'STALE') await this.assertCashOfToday(db, tenantId);
    throw new ConflictException('O caixa está fechado. Abra o caixa (Balcão > Caixa) para lançar pedidos.');
  }

  /**
   * De novo dentro da transação que grava o pedido: segura o caixa aberto (vários pedidos ao mesmo tempo passam,
   * o fechamento espera), para nenhum pedido entrar depois de o caixa fechar no mesmo instante.
   */
  async holdCashOpen(tx: Prisma.TransactionClient, tenantId: string, audience: LockAudience) {
    await tx.$queryRaw`SELECT id FROM cash_sessions WHERE open_key = ${tenantId}::uuid FOR SHARE`;
    await this.assertCashOpen(tenantId, audience, tx);
  }

  /**
   * Antes de cobrar o cliente no caixa (Pix na tela ou maquininha): se a venda não vai poder ser gravada, não cobra.
   * `totemOrderId`: recebendo um pedido do totem que já existia, que a fatura em atraso não trava.
   */
  async assertCanCharge(tenantId: string, totemOrderId?: string) {
    await this.assertCashOpen(tenantId, 'STAFF');
    const existing = totemOrderId
      ? await this.prisma.order.count({ where: { id: totemOrderId, tenantId, totemId: { not: null }, status: 'AWAITING_PAYMENT' } })
      : 0;
    if (existing) return;
    await this.assertNotOverdue(tenantId, 'STAFF');
    await this.assertStoreOpen(tenantId, 'STAFF');
  }
}
