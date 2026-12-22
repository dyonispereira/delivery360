import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { Prisma, type PointCharge, type StoneAccount } from '@prisma/client';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import type { FetchLike } from '../payments/asaas.client';
import { open, seal } from '../payments/secret-box';
import { StoneClient, StoneError, type StoneOrder } from '../payments/stone.client';
import { readStoneCharge, stoneOutcome, stoneTicket, type StonePayment } from '../payments/stone-rules';
import type { PointChargeDto, StoneMachineDto, StoneSettingsDto } from './cardapio.dto';

/** Com o aviso da Stone funcionando, a consulta é só reserva (a Stone limita consultas). */
const RECHECK_MS = 5_000;
const RECHECK_WITH_WEBHOOK_MS = 15_000;
const WEBHOOK_FRESH_MS = 7 * 86_400_000;
/** Sem resposta na criação: só dá a cobrança como não enviada depois deste tempo sem ela aparecer na Stone. */
const LOST_MS = 60_000;
/** O pedido cancelado pode levar até 1 minuto para sair da máquina: nesse tempo ainda pode ser pago. */
const LATE_PAYMENT_MS = 5 * 60_000;
const WEBHOOK_USER = 'restora360';
const WORKING = ['TESTING', 'ACTIVE'];

const sameText = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/**
 * Maquininha Stone no caixa (Connect 2.0). O sistema cria um pedido aberto que aparece na máquina, confirma o pagamento
 * consultando a conta da loja e fecha o pedido para ele sair da lista. A Stone não tem estorno pela API: é feito na
 * máquina ou no portal, e aqui só conferimos. Venda presencial, sem comissão da Restora360.
 */
@Injectable()
export class PdvStoneService {
  private readonly log = new Logger(PdvStoneService.name);
  private readonly lastCheck = new Map<string, number>();
  /** Trocado nos testes. */
  fetchImpl?: FetchLike;

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private client(a: StoneAccount) {
    return new StoneClient(open(a.secretEncrypted), this.fetchImpl);
  }

  private fail(tenantId: string, what: string, e: unknown): never {
    if (!(e instanceof StoneError)) throw e;
    this.log.warn(`Stone (loja ${tenantId}): ${what} (${e.status}): ${e.detail ?? e.message}`);
    if ([401, 403, 503].includes(e.status)) throw new ConflictException(e.message);
    throw new BadRequestException(`${what}. A Stone não aceitou; confira a conta e a maquininha.`);
  }

  // ---------- Conta e maquininhas ----------

  async settings(tenantId: string, canSeeSecrets: boolean) {
    const [a, machines] = await Promise.all([
      this.prisma.stoneAccount.findUnique({ where: { tenantId } }),
      this.prisma.pointTerminal.findMany({ where: { tenantId, provider: 'stone' }, orderBy: { createdAt: 'asc' } }),
    ]);
    const base = (process.env.PUBLIC_API_URL ?? '').replace(/\/+$/, '');
    return {
      connected: !!a,
      status: a?.status ?? 'DISABLED',
      mode: a?.mode ?? 'LIST',
      stoneCode: a?.stoneCode ?? null,
      keyLast4: a?.secretLast4 ?? null,
      lastWebhookAt: a?.lastWebhookAt?.toISOString() ?? null,
      webhook: a && canSeeSecrets ? { url: `${base}/public/webhooks/stone/${tenantId}`, user: WEBHOOK_USER, password: open(a.webhookEncrypted) } : null,
      machines: machines.map((m) => ({ id: m.id, name: m.name, serial: m.terminalId })),
    };
  }

  private async pendingCount(tenantId: string) {
    return this.prisma.pointCharge.count({ where: { tenantId, provider: 'stone', status: 'PENDING' } });
  }

  async save(tenantId: string, userId: string, dto: StoneSettingsDto) {
    const current = await this.prisma.stoneAccount.findUnique({ where: { tenantId } });
    const key = dto.secretKey?.trim();
    if (!current && !key) throw new BadRequestException('Cole a chave secreta da conta Stone da loja.');
    if (key) {
      if (current && open(current.secretEncrypted) !== key && (await this.pendingCount(tenantId))) throw new ConflictException('Há cobrança em andamento na maquininha. Termine ou cancele antes de trocar a chave.');
      try {
        await new StoneClient(key, this.fetchImpl).check();
      } catch (e) {
        this.fail(tenantId, 'Não foi possível conferir a chave', e);
      }
    }
    const machines = await this.prisma.pointTerminal.count({ where: { tenantId, provider: 'stone' } });
    if (dto.status && dto.status !== 'DISABLED' && !machines) throw new BadRequestException('Cadastre a maquininha antes de ligar a Stone no PDV.');
    const data = {
      ...(key ? { secretEncrypted: seal(key), secretLast4: key.slice(-4) } : {}),
      ...(dto.stoneCode !== undefined ? { stoneCode: dto.stoneCode.trim() || null } : {}),
      ...(dto.mode ? { mode: dto.mode } : {}),
      ...(dto.status ? { status: dto.status } : {}),
    };
    await this.prisma.stoneAccount.upsert({
      where: { tenantId },
      update: data,
      create: { ...data, tenantId, secretEncrypted: seal(key ?? ''), secretLast4: (key ?? '').slice(-4), webhookEncrypted: seal(randomBytes(24).toString('hex')) },
    });
    await this.audit.log({ tenantId, userId, action: 'stone.settings', entity: 'stone_account', entityId: tenantId, before: current ? { status: current.status, mode: current.mode, stoneCode: current.stoneCode, key: current.secretLast4 } : undefined, after: { status: dto.status, mode: dto.mode, stoneCode: dto.stoneCode, keyChanged: !!key } });
  }

  /** Esquece a chave. As cobranças já feitas continuam no histórico. */
  async disconnect(tenantId: string, userId: string) {
    if (await this.pendingCount(tenantId)) throw new ConflictException('Há cobrança em andamento na maquininha. Termine ou cancele antes de desconectar.');
    const { count } = await this.prisma.stoneAccount.deleteMany({ where: { tenantId } });
    if (count) await this.audit.log({ tenantId, userId, action: 'stone.disconnect', entity: 'stone_account', entityId: tenantId });
  }

  async addMachine(tenantId: string, userId: string, dto: StoneMachineDto) {
    const terminalId = dto.serial.trim().toUpperCase();
    if (await this.prisma.pointTerminal.count({ where: { tenantId, terminalId } })) throw new ConflictException('Esta maquininha já está cadastrada.');
    const row = await this.prisma.pointTerminal.create({ data: { tenantId, provider: 'stone', accountId: 'stone', terminalId, name: dto.name.trim() } });
    await this.audit.log({ tenantId, userId, action: 'stone.machine_add', entity: 'point_terminal', entityId: row.id, after: { name: row.name, serial: terminalId } });
  }

  async removeMachine(tenantId: string, userId: string, id: string) {
    const row = await this.prisma.pointTerminal.findFirst({ where: { id, tenantId, provider: 'stone' } });
    if (!row) throw new NotFoundException('Maquininha não encontrada.');
    if (await this.prisma.pointCharge.count({ where: { terminalId: id, status: 'PENDING' } })) throw new ConflictException('Esta maquininha está com uma cobrança em andamento. Termine ou cancele antes.');
    await this.prisma.pointTerminal.delete({ where: { id } });
    if (!(await this.prisma.pointTerminal.count({ where: { tenantId, provider: 'stone' } }))) await this.prisma.stoneAccount.updateMany({ where: { tenantId }, data: { status: 'DISABLED' } });
    await this.audit.log({ tenantId, userId, action: 'stone.machine_remove', entity: 'point_terminal', entityId: id, before: { name: row.name, serial: row.terminalId } });
  }

  /** Maquininhas que o PDV oferece: só com a Stone ligada na loja. */
  async ready(tenantId: string) {
    if (!(await this.prisma.stoneAccount.count({ where: { tenantId, status: { in: WORKING } } }))) return [];
    return this.prisma.pointTerminal.findMany({ where: { tenantId, provider: 'stone' }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true, provider: true } });
  }

  // ---------- Cobrança ----------

  async create(tenantId: string, userId: string, machine: { id: string; terminalId: string | null }, dto: PointChargeDto): Promise<string> {
    const account = await this.prisma.stoneAccount.findUnique({ where: { tenantId } });
    if (!account || !WORKING.includes(account.status) || !machine.terminalId) throw new ConflictException('A maquininha Stone está desligada no PDV. Ligue em Nota fiscal, impressoras e maquininha.');
    // Pedido pago que não saiu da lista da máquina ocupa lugar (a Stone aceita até 30 abertos).
    await this.closeLeftovers(tenantId);
    const row = await this.prisma.pointCharge.create({
      data: { tenantId, provider: 'stone', terminalId: machine.id, amountCents: dto.amountCents, kind: dto.kind, detail: 'verifying', createdById: userId, requestKey: dto.requestKey ?? null },
    });
    const client = this.client(account);
    const direct = account.mode === 'DIRECT';
    const send = () =>
      client.createOrder(
        {
          code: row.id,
          items: [{ amount: dto.amountCents, description: 'Venda no balcão', quantity: 1, code: 'pdv' }],
          customer: { name: 'Cliente balcão' },
          closed: false,
          poi_payment_settings: {
            visible: true,
            display_name: stoneTicket(row.id),
            print_order_receipt: false,
            devices_serial_number: [machine.terminalId!],
            ...(direct ? { payment_setup: { type: dto.kind === 'DEBIT' ? 'debit' : 'credit', installments: 1, installment_type: 'merchant' } } : {}),
          },
        },
        row.id,
      );
    // 5xx, 409 (a primeira ainda em andamento) ou sem resposta: não dá para saber se saiu.
    const unsure = (e: unknown) => e instanceof StoneError && (e.status >= 500 || e.status === 409);
    try {
      const order = await send().catch((e) => (unsure(e) ? send() : Promise.reject(e)));
      await this.prisma.pointCharge.updateMany({ where: { id: row.id, externalId: null }, data: { externalId: order.id, detail: direct ? 'stone_direct' : 'stone_list' } });
    } catch (e) {
      if (unsure(e)) {
        // Fica "verificando" até a Stone responder: nunca libera outra cobrança por cima.
        this.log.warn(`Stone (loja ${tenantId}): criação da cobrança ${row.id} sem resposta certa (${(e as StoneError).status}).`);
        await this.refresh(row, true);
      } else {
        await this.prisma.pointCharge.updateMany({ where: { id: row.id, status: 'PENDING' }, data: { status: 'FAILED', detail: 'not_sent' } });
        this.fail(tenantId, 'A maquininha não recebeu a cobrança', e);
      }
    }
    await this.audit.log({ tenantId, userId, action: 'pdv.stone', entity: 'point_charge', entityId: row.id, after: { amountCents: dto.amountCents, kind: dto.kind } });
    return row.id;
  }

  /** Tira o pedido da máquina. Se já entrou uma parte, encerra e fica com o que foi pago. */
  async cancel(tenantId: string, row: PointCharge) {
    const account = await this.prisma.stoneAccount.findUnique({ where: { tenantId } });
    if (!account) throw new ConflictException('A conta Stone da loja não está conectada.');
    const client = this.client(account);
    try {
      const before = row.externalId ? await client.getOrder(row.externalId) : await client.findByCode(row.id);
      if (!before) {
        await this.refresh(row, true);
        const now = await this.prisma.pointCharge.findUniqueOrThrow({ where: { id: row.id } });
        if (now.status === 'PENDING') throw new ConflictException('Ainda estamos verificando se a cobrança chegou à Stone. Espere um minuto e tente de novo.');
        return;
      }
      await this.apply(row.id, before);
      const now = await this.prisma.pointCharge.findUniqueOrThrow({ where: { id: row.id } });
      if (now.status !== 'PENDING') return void (await this.close(now, client));
      await client.closeOrder(before.id, now.receivedCents > 0 ? 'paid' : 'canceled');
      await this.prisma.pointCharge.update({ where: { id: row.id }, data: { closedAt: new Date() } });
      // Pode ter sido paga neste instante: vale o que a Stone disser depois de fechar.
      await this.apply(row.id, { ...(await client.getOrder(before.id)), closed: true });
    } catch (e) {
      this.fail(tenantId, 'Não foi possível cancelar', e);
    }
  }

  /** Confere na Stone. `force` ignora o intervalo mínimo e olha também cobrança já paga (estorno feito na máquina). */
  async refresh(row: PointCharge, force = false) {
    // As passadas extras são conferidas pelo pedido delas.
    const main = row.parentId ? await this.prisma.pointCharge.findUnique({ where: { id: row.parentId } }) : row;
    if (!main || (!force && main.status !== 'PENDING')) return;
    const account = await this.prisma.stoneAccount.findUnique({ where: { tenantId: main.tenantId } });
    if (!account) return;
    const wait = account.lastWebhookAt && Date.now() - account.lastWebhookAt.getTime() < WEBHOOK_FRESH_MS ? RECHECK_WITH_WEBHOOK_MS : RECHECK_MS;
    if (!force && Date.now() - (this.lastCheck.get(main.id) ?? 0) < wait) return;
    this.lastCheck.set(main.id, Date.now());
    const client = this.client(account);
    try {
      const order = main.externalId ? await client.getOrder(main.externalId) : await client.findByCode(main.id);
      if (order) await this.apply(main.id, order);
      else if (Date.now() - main.createdAt.getTime() > LOST_MS) await this.prisma.pointCharge.updateMany({ where: { id: main.id, status: 'PENDING', externalId: null }, data: { status: 'FAILED', detail: 'not_sent' } });
      const now = await this.prisma.pointCharge.findUniqueOrThrow({ where: { id: main.id } });
      if (now.status !== 'PENDING') this.lastCheck.delete(main.id);
      await this.close(now, client);
    } catch (e) {
      this.log.warn(`Stone: consulta da cobrança ${main.id} falhou: ${(e as Error).message}`);
    }
  }

  /** Cobranças que ainda podem mudar sem o caixa ver: canceladas há pouco (pagas no último instante). */
  async recheckLate(tenantId: string) {
    const rows = await this.prisma.pointCharge.findMany({ where: { tenantId, provider: 'stone', status: 'CANCELLED', parentId: null, externalId: { not: null }, updatedAt: { gte: new Date(Date.now() - LATE_PAYMENT_MS) } }, take: 5 });
    for (const r of rows) if (Date.now() - (this.lastCheck.get(r.id) ?? 0) >= RECHECK_WITH_WEBHOOK_MS) {
      await this.refresh(r, true);
      this.lastCheck.set(r.id, Date.now());
    }
    await this.closeLeftovers(tenantId);
  }

  /** Pedido já resolvido que não saiu da máquina (a Stone falhou na hora de fechar): tenta de novo. */
  private async closeLeftovers(tenantId: string) {
    const rows = await this.prisma.pointCharge.findMany({ where: { tenantId, provider: 'stone', status: { in: ['PAID', 'REFUNDED'] }, parentId: null, closedAt: null, externalId: { not: null } }, take: 5 });
    const account = rows.length ? await this.prisma.stoneAccount.findUnique({ where: { tenantId } }) : null;
    if (account) for (const r of rows) await this.close(r, this.client(account));
  }

  private async close(row: PointCharge, client: StoneClient) {
    if (row.closedAt || !row.externalId || !['PAID', 'REFUNDED'].includes(row.status)) return;
    try {
      await client.closeOrder(row.externalId, 'paid');
      await this.prisma.pointCharge.update({ where: { id: row.id }, data: { closedAt: new Date() } });
    } catch (e) {
      this.log.warn(`Stone: pedido ${row.externalId} pago, mas ainda na lista da máquina: ${(e as Error).message}`);
    }
  }

  /** Aviso da Stone: autentica pela senha da loja e só diz "olhe este pedido"; a situação vem da consulta na conta dela. */
  async webhook(tenantId: string, authorization: string | undefined, body: { type?: string; data?: { id?: string; code?: string; order?: { id?: string; code?: string } } }) {
    const account = await this.prisma.stoneAccount.findUnique({ where: { tenantId } });
    const expected = account ? `Basic ${Buffer.from(`${WEBHOOK_USER}:${open(account.webhookEncrypted)}`).toString('base64')}` : '';
    if (!account || !authorization || !sameText(authorization, expected)) throw new UnauthorizedException('Aviso sem a senha da loja.');
    await this.prisma.stoneAccount.update({ where: { tenantId }, data: { lastWebhookAt: new Date() } });
    const orderId = body?.data?.order?.id ?? (body?.data?.id?.startsWith('or_') ? body.data.id : undefined);
    const code = body?.data?.order?.code ?? body?.data?.code;
    if (typeof orderId !== 'string' || !/^or_[A-Za-z0-9]{4,64}$/.test(orderId)) return;
    const row =
      (await this.prisma.pointCharge.findFirst({ where: { tenantId, provider: 'stone', externalId: orderId } })) ??
      (typeof code === 'string' && /^[0-9a-f-]{36}$/i.test(code) ? await this.prisma.pointCharge.findFirst({ where: { id: code, tenantId, provider: 'stone', externalId: null } }) : null);
    // Venda avulsa, digitada direto na máquina: não é do PDV.
    if (!row) return;
    const client = this.client(account);
    // Erro aqui sobe: a Stone avisa de novo.
    await this.apply(row.id, await client.getOrder(orderId));
    await this.close(await this.prisma.pointCharge.findUniqueOrThrow({ where: { id: row.id } }), client);
  }

  /** Grava o que a Stone disse. Com a linha travada: aviso e consulta juntos não duplicam nem desfazem um ao outro. */
  private async apply(id: string, order: StoneOrder) {
    const payments = (order.charges ?? []).map(readStoneCharge).filter((p): p is StonePayment => !!p);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM point_charges WHERE id = ${id}::uuid FOR UPDATE`;
      const row = await tx.pointCharge.findUniqueOrThrow({ where: { id } });
      if (order.code !== row.id || (row.externalId && row.externalId !== order.id)) {
        this.log.warn(`Stone: pedido ${order.id} não confere com a cobrança ${row.id}. Ignorado.`);
        return;
      }
      const base = { externalId: order.id, ...(order.closed && !row.closedAt ? { closedAt: new Date() } : {}) };
      if (!row.externalChargeId) {
        const outcome = stoneOutcome(row.amountCents, order, payments);
        const alive = payments.filter((p) => p.refund !== 'FULL');
        if (outcome.status !== 'PAID') {
          const detail = outcome.status === 'CANCELLED' ? 'canceled' : outcome.receivedCents > 0 ? 'stone_partial' : ['verifying', 'stone_partial'].includes(row.detail ?? '') ? 'stone_list' : row.detail;
          // Cancelada ou não enviada não volta a "esperando" por resposta atrasada.
          await tx.pointCharge.update({ where: { id }, data: { ...base, ...(row.status === 'PENDING' ? { status: outcome.status, detail, receivedCents: outcome.receivedCents } : {}) } });
          return;
        }
        if (row.status !== 'PENDING') this.log.warn(`Stone: pedido ${order.id} pago depois de ${row.status}. Aparece no caixa como pago sem venda.`);
        const [first, ...rest] = alive;
        await tx.pointCharge.update({ where: { id }, data: { ...base, ...paidData(first, row.kind), receivedCents: outcome.receivedCents } });
        for (const p of rest) await this.addPart(tx, row, p);
        return;
      }
      // Já paga: procura estorno e passada nova no mesmo pedido.
      const family = await tx.pointCharge.findMany({ where: { OR: [{ id }, { parentId: id }] } });
      await tx.pointCharge.update({ where: { id }, data: base });
      for (const p of payments) {
        const known = family.find((f) => f.externalChargeId === p.chargeId);
        if (!known) {
          if (p.refund !== 'FULL') await this.addPart(tx, row, p);
        } else if (known.status === 'PAID' && p.refund === 'FULL') {
          await tx.pointCharge.update({ where: { id: known.id }, data: { status: 'REFUNDED', detail: 'refunded' } });
          await this.audit.log({ tenantId: row.tenantId, action: 'pdv.stone_refunded', entity: 'point_charge', entityId: known.id, after: { amountCents: known.amountCents, orderId: known.orderId } }, tx);
        } else if (known.status === 'PAID' && p.refund === 'PARTIAL' && known.detail !== 'partial_refund') {
          await tx.pointCharge.update({ where: { id: known.id }, data: { detail: 'partial_refund' } });
        }
      }
    });
  }

  private addPart(tx: Prisma.TransactionClient, main: PointCharge, p: StonePayment) {
    return tx.pointCharge.create({ data: { tenantId: main.tenantId, provider: 'stone', terminalId: main.terminalId, createdById: main.createdById, parentId: main.id, ...paidData(p, main.kind) } });
  }
}

const paidData = (p: StonePayment, chosen: string) => ({
  status: 'PAID',
  detail: p.refund === 'PARTIAL' ? 'partial_refund' : 'paid',
  amountCents: p.amountCents,
  kind: p.kind ?? chosen,
  cardBrand: p.brand,
  installments: p.installments,
  nsu: p.nsu,
  authCode: p.authCode,
  externalChargeId: p.chargeId,
  paidAt: new Date(),
});
