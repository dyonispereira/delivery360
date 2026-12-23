import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type PointCharge } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { isGeoPoint, ufOfCity, type SettledPayment } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { PaymentAccountsService } from '../payments/payment-accounts.service';
import { MercadoPagoError, type MpOrder } from '../payments/mercadopago.client';
import { canMovePoint, POINT_EXPIRATION, pointMessage, readPointOrder, UF_NAMES } from '../payments/point-rules';
import { stoneTicket } from '../payments/stone-rules';
import { PdvStoneService } from './pdv-stone.service';
import { SharedLocationService } from './shared-location.service';
import type { PointChargeDto, PointRegisterDto } from './cardapio.dto';
import { SalesLockService } from './sales-lock.service';

export interface PointChargeView {
  id: string;
  provider: string;
  amountCents: number;
  /** Stone: já recebido de um pagamento em partes. */
  receivedCents: number;
  /** Stone: nome do pedido na lista da máquina. */
  ticket: string | null;
  /** Stone: outras passadas de cartão do mesmo pedido, ainda sem venda. */
  extra: { id: string; amountCents: number; kind: string }[];
  /** O que falta conferir quando a cobrança já tem venda. */
  alert: PointAlert | null;
  saleNumber: number | null;
  kind: string;
  status: string;
  message: string;
  machineName: string | null;
  cardBrand: string | null;
  installments: number | null;
  createdAt: string;
}

/** Venda cancelada com cartão por estornar na Stone; ou estornado (todo ou em parte) na máquina com a venda valendo. */
export type PointAlert = 'REFUND_ON_MACHINE' | 'REFUNDED_SALE_OPEN' | 'PARTIAL_REFUND';

/** Só consulta o Mercado Pago de novo depois deste intervalo (o aviso costuma chegar antes). */
const RECHECK_MS = 4_000;
/** Cobrança sem venda aparece no caixa por este tempo. */
const LOOSE_HOURS = 24;
/** Pendência de estorno na Stone fica à vista por mais tempo. */
const ALERT_DAYS = 7;
const NOT_CONNECTED = 'Conecte a conta Mercado Pago da loja em Loja online (Conta de pagamento) para usar a maquininha.';
const nodash = (id: string) => id.replace(/-/g, '');
/** "NEWLAND_N950__N950NCB123" → modelo e número de série. */
const serial = (terminalId: string) => terminalId.split('__').pop() ?? terminalId;
const model = (terminalId: string) => (terminalId.includes('__') ? terminalId.split('__')[0].replace(/_/g, ' ') : 'Point');

/**
 * Maquininha Point (Mercado Pago) no caixa: o sistema cria a loja e o caixa na conta do restaurante, liga a máquina
 * no modo PDV e manda a cobrança para a tela dela. O dinheiro cai na conta da loja; venda presencial não paga
 * comissão da Restora360.
 */
@Injectable()
export class PdvPointService {
  private readonly log = new Logger(PdvPointService.name);
  private readonly lastCheck = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly payments: PaymentAccountsService,
    private readonly audit: AuditService,
    private readonly locations: SharedLocationService,
    private readonly stone: PdvStoneService,
    private readonly salesLock: SalesLockService,
  ) {}

  private async account(tenantId: string) {
    const a = await this.payments.mercadoPagoClient(tenantId);
    if (!a) throw new ConflictException(NOT_CONNECTED);
    return a;
  }

  /** Erro do Mercado Pago vira texto simples; o original fica no log. */
  private async run<T>(tenantId: string, what: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (e) {
      if (!(e instanceof MercadoPagoError)) throw e;
      this.log.warn(`Maquininha (loja ${tenantId}): ${what} recusado (${e.status}): ${e.detail ?? e.message}`);
      const raw = `${e.detail ?? ''} ${e.message}`;
      if (raw.includes('already_queued_order_for_terminal')) throw new ConflictException('A maquininha ainda está com outra cobrança. Cancele nela ou espere terminar e tente de novo.');
      if (raw.includes('cannot_cancel_order')) throw new ConflictException('Não dá para cancelar por aqui agora. Cancele na própria maquininha.');
      if (raw.includes('forbidden_checking_terminal_owner')) throw new ConflictException('Esta maquininha não é da conta Mercado Pago da loja.');
      throw new BadRequestException(`${what}: ${e.message}`);
    }
  }

  // ---------- Cadastro ----------

  /** Maquininhas prontas para cobrar (o PDV usa para mostrar o botão). */
  async ready(tenantId: string) {
    const [a, stone] = await Promise.all([this.payments.mercadoPagoClient(tenantId), this.stone.ready(tenantId)]);
    if (!a) return stone;
    const point = await this.prisma.pointTerminal.findMany({ where: { tenantId, accountId: a.accountId, terminalId: { not: null } }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true, provider: true } });
    return [...point, ...stone];
  }

  async settings(tenantId: string) {
    const a = await this.payments.mercadoPagoClient(tenantId);
    const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { displayName: true, city: true, storeLat: true, storeLng: true } });
    const rows = a ? await this.prisma.pointTerminal.findMany({ where: { tenantId, accountId: a.accountId }, orderBy: { createdAt: 'asc' } }) : [];
    const uf = ufOfCity(store?.city);
    return {
      connected: !!a,
      accountName: a?.accountName ?? null,
      storeName: store?.displayName ?? '',
      /** O endereço só é pedido uma vez, para criar a loja no Mercado Pago. */
      needsAddress: !rows.some((r) => r.storeId),
      hasLocation: isGeoPoint({ lat: store?.storeLat ?? NaN, lng: store?.storeLng ?? NaN }),
      city: uf ? store!.city!.replace(/[\s,/-]+[A-Za-z]{2}\s*$/, '') : (store?.city ?? ''),
      uf,
      machines: rows.map((r) => ({ id: r.id, name: r.name, linked: !!r.terminalId, ready: !!r.posId, serial: r.terminalId ? serial(r.terminalId) : null })),
    };
  }

  /** Cria a loja (primeira vez) e um caixa. Falhou no meio: a próxima tentativa continua de onde parou. */
  async createRegister(tenantId: string, userId: string, dto: PointRegisterDto) {
    const { client, accountId } = await this.account(tenantId);
    const rows = await this.prisma.pointTerminal.findMany({ where: { tenantId, accountId }, orderBy: { createdAt: 'asc' } });
    if (rows.some((r) => r.posId && !r.terminalId)) throw new ConflictException('Já existe um caixa esperando a maquininha. Leia o QR da máquina e escolha esse caixa.');
    let storeId = rows.find((r) => r.storeId)?.storeId ?? null;
    let row = rows.find((r) => !r.posId && !r.terminalId) ?? null;
    if (!storeId) {
      const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { displayName: true, storeLat: true, storeLng: true } });
      if (!store) throw new BadRequestException('Configure a loja em Cardápio e pedidos primeiro.');
      if (!dto.street?.trim() || !dto.number?.trim() || !dto.city?.trim() || !dto.uf || !UF_NAMES[dto.uf]) throw new BadRequestException('Preencha rua, número, cidade e estado da loja.');
      const saved = { lat: store.storeLat ?? NaN, lng: store.storeLng ?? NaN };
      if (!dto.location?.trim() && !isGeoPoint(saved)) throw new BadRequestException('Informe a localização da loja no mapa.');
      const point = dto.location?.trim() ? await this.locations.resolve(tenantId, dto.location) : saved;
      const created = await this.run(tenantId, 'Não foi possível criar a loja no Mercado Pago', () =>
        client.createStore(accountId, {
          name: store.displayName,
          external_id: `R360L${nodash(randomUUID())}`,
          location: { street_name: dto.street!.trim(), street_number: dto.number!.trim(), city_name: dto.city!.trim(), state_name: UF_NAMES[dto.uf!], latitude: point.lat, longitude: point.lng },
        }),
      );
      storeId = String(created.id);
    }
    // Grava a loja antes do caixa: se o caixa falhar, não cria outra loja na próxima vez.
    row = row
      ? await this.prisma.pointTerminal.update({ where: { id: row.id }, data: { name: dto.name.trim(), storeId } })
      : await this.prisma.pointTerminal.create({ data: { tenantId, accountId, storeId, name: dto.name.trim() } });
    const register = row;
    const pos = await this.run(tenantId, 'Não foi possível criar o caixa no Mercado Pago', () =>
      client.createPos({ store_id: storeId!, name: register.name, external_id: `R360C${nodash(register.id)}` }, `caixa-${register.id}`),
    );
    await this.prisma.pointTerminal.update({ where: { id: register.id }, data: { posId: String(pos.id) } });
    await this.audit.log({ tenantId, userId, action: 'point.register', entity: 'point_terminal', entityId: register.id, after: { name: register.name } });
    return this.settings(tenantId);
  }

  /** Máquinas que já estão na conta da loja (o dono leu o QR no aplicativo do Mercado Pago). */
  async findTerminals(tenantId: string) {
    const { client, accountId } = await this.account(tenantId);
    const [found, rows] = await Promise.all([
      this.run(tenantId, 'Não foi possível procurar as maquininhas', () => client.terminals()),
      this.prisma.pointTerminal.findMany({ where: { tenantId, accountId } }),
    ]);
    return found.map((t) => ({
      terminalId: t.id,
      model: model(t.id),
      serial: serial(t.id),
      linked: rows.some((r) => r.terminalId === t.id),
      pdv: t.operating_mode === 'PDV',
      /** Caixa nosso que o dono escolheu ao ler o QR. */
      registerName: rows.find((r) => r.posId && r.posId === String(t.pos_id ?? ''))?.name ?? null,
    }));
  }

  /** Liga a máquina no modo PDV: a partir daí ela recebe as cobranças do nosso caixa. */
  async link(tenantId: string, userId: string, terminalId: string) {
    const { client, accountId } = await this.account(tenantId);
    const found = (await this.run(tenantId, 'Não foi possível procurar as maquininhas', () => client.terminals())).find((t) => t.id === terminalId);
    if (!found) throw new NotFoundException('Esta maquininha não está na conta Mercado Pago da loja. Leia o QR dela no aplicativo do Mercado Pago.');
    if (found.pos_id == null) throw new BadRequestException('Esta maquininha ainda não tem caixa. Leia o QR dela no aplicativo do Mercado Pago e escolha o caixa.');
    if (found.operating_mode !== 'PDV') await this.run(tenantId, 'Não foi possível ligar o modo PDV', () => client.setTerminalMode(terminalId, 'PDV'));
    const rows = await this.prisma.pointTerminal.findMany({ where: { tenantId, OR: [{ accountId }, { terminalId }] } });
    const posId = String(found.pos_id);
    const row = rows.find((r) => r.terminalId === terminalId) ?? rows.find((r) => r.accountId === accountId && r.posId === posId);
    const data = { accountId, terminalId, posId, storeId: found.store_id != null ? String(found.store_id) : (row?.storeId ?? null) };
    const saved = row
      ? await this.prisma.pointTerminal.update({ where: { id: row.id }, data })
      : await this.prisma.pointTerminal.create({ data: { tenantId, ...data, name: `Maquininha ${serial(terminalId).slice(-4)}` } });
    await this.audit.log({ tenantId, userId, action: 'point.link', entity: 'point_terminal', entityId: saved.id, after: { terminalId } });
    return this.settings(tenantId);
  }

  /** Tira a máquina do nosso caixa: ela volta a funcionar sozinha, digitando o valor nela. O caixa fica livre para outra. */
  async unlink(tenantId: string, userId: string, id: string) {
    const { client, accountId } = await this.account(tenantId);
    const row = await this.prisma.pointTerminal.findFirst({ where: { id, tenantId, accountId, terminalId: { not: null } } });
    if (!row) throw new NotFoundException('Maquininha não encontrada.');
    if (await this.prisma.pointCharge.count({ where: { terminalId: id, status: 'PENDING' } })) throw new ConflictException('Esta maquininha está com uma cobrança em andamento. Termine ou cancele antes.');
    // Máquina que saiu da conta (vendida, trocada): só tira daqui.
    const there = (await this.run(tenantId, 'Não foi possível procurar as maquininhas', () => client.terminals())).some((t) => t.id === row.terminalId);
    if (there) await this.run(tenantId, 'Não foi possível desligar o modo PDV', () => client.setTerminalMode(row.terminalId!, 'STANDALONE'));
    await this.prisma.pointTerminal.update({ where: { id }, data: { terminalId: null } });
    await this.audit.log({ tenantId, userId, action: 'point.unlink', entity: 'point_terminal', entityId: id, before: { terminalId: row.terminalId } });
    return this.settings(tenantId);
  }

  // ---------- Cobrança ----------

  async create(tenantId: string, userId: string, dto: PointChargeDto): Promise<PointChargeView> {
    // A mesma tentativa mandada de novo: devolve a cobrança que já existe.
    const again = () => (dto.requestKey ? this.prisma.pointCharge.findFirst({ where: { tenantId, requestKey: dto.requestKey } }) : null);
    const existing = await again();
    if (existing) return this.view(tenantId, existing.id);
    await this.salesLock.assertCanCharge(tenantId, dto.totemOrderId);
    const stoneMachine = await this.prisma.pointTerminal.findFirst({ where: { id: dto.machineId, tenantId, provider: 'stone' } });
    try {
      return await this.view(tenantId, stoneMachine ? await this.stone.create(tenantId, userId, stoneMachine, dto) : await this.createPoint(tenantId, userId, dto));
    } catch (e) {
      const same = e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' ? await again() : null;
      if (!same) throw e;
      return this.view(tenantId, same.id);
    }
  }

  private async createPoint(tenantId: string, userId: string, dto: PointChargeDto) {
    const { client, accountId } = await this.account(tenantId);
    const machine = await this.prisma.pointTerminal.findFirst({ where: { id: dto.machineId, tenantId, accountId, terminalId: { not: null } } });
    if (!machine) throw new NotFoundException('Maquininha não encontrada. Confira nas configurações do PDV.');
    const row = await this.prisma.pointCharge.create({ data: { tenantId, terminalId: machine.id, amountCents: dto.amountCents, kind: dto.kind, detail: 'created', createdById: userId, requestKey: dto.requestKey ?? null } });
    const send = () =>
      client.createOrder(
        {
          type: 'point',
          // É por ela que o aviso acha a cobrança mesmo se esta resposta se perder.
          external_reference: row.id,
          expiration_time: POINT_EXPIRATION,
          transactions: { payments: [{ amount: (dto.amountCents / 100).toFixed(2) }] },
          config: { point: { terminal_id: machine.terminalId, print_on_terminal: 'seller_ticket' }, payment_method: { default_type: dto.kind === 'DEBIT' ? 'debit_card' : 'credit_card' } },
          description: 'Venda no balcão',
        },
        row.id,
      );
    let order: MpOrder;
    try {
      // Sem resposta: repete com a mesma chave (o Mercado Pago devolve a mesma cobrança, não cria outra).
      order = await this.run(tenantId, 'A maquininha não recebeu a cobrança', () => send().catch((e) => (e instanceof MercadoPagoError && e.status >= 500 ? send() : Promise.reject(e))));
    } catch (e) {
      await this.prisma.pointCharge.updateMany({ where: { id: row.id, status: 'PENDING' }, data: { status: 'FAILED', detail: 'not_sent' } });
      throw e;
    }
    await this.apply(row.id, order);
    await this.audit.log({ tenantId, userId, action: 'pdv.point', entity: 'point_charge', entityId: row.id, after: { amountCents: dto.amountCents, kind: dto.kind } });
    return row.id;
  }

  async status(tenantId: string, id: string) {
    await this.refresh(await this.find(tenantId, id));
    return this.view(tenantId, id);
  }

  /** Confere agora, mesmo já paga (estorno feito na máquina). */
  async recheck(tenantId: string, id: string) {
    const row = await this.find(tenantId, id);
    if (row.provider === 'stone') await this.stone.refresh(row, true);
    else await this.refresh(row, true);
    return this.view(tenantId, id);
  }

  /** Cobranças das últimas horas sem venda: na máquina agora ou já pagas (a tela fechou antes de finalizar). */
  async open(tenantId: string) {
    // O pedido na Stone não vence: continua à vista enquanto estiver na máquina.
    const where: Prisma.PointChargeWhereInput = {
      tenantId,
      orderId: null,
      OR: [{ status: { in: ['PENDING', 'PAID', 'REFUNDING'] }, createdAt: { gte: new Date(Date.now() - LOOSE_HOURS * 3_600_000) } }, { status: 'PENDING', provider: 'stone' }],
    };
    for (const r of await this.prisma.pointCharge.findMany({ where: { ...where, status: 'PENDING' }, take: 10 })) await this.refresh(r, r.provider !== 'stone');
    await this.stone.recheckLate(tenantId);
    const rows = await this.prisma.pointCharge.findMany({ where, orderBy: { createdAt: 'desc' }, take: 20, include: { terminal: { select: { name: true } } } });
    return [...rows.map((r) => toView(r)), ...(await this.stoneAlerts(tenantId))];
  }

  /** A Stone só estorna na máquina ou no portal: mostra o que ficou desencontrado entre a venda e o cartão. */
  private async stoneAlerts(tenantId: string) {
    const rows = await this.prisma.pointCharge.findMany({
      where: { tenantId, provider: 'stone', orderId: { not: null }, updatedAt: { gte: new Date(Date.now() - ALERT_DAYS * 86_400_000) }, status: { in: ['PAID', 'REFUNDED'] } },
      orderBy: { updatedAt: 'desc' },
      include: { terminal: { select: { name: true } } },
    });
    const orders = await this.prisma.order.findMany({ where: { tenantId, id: { in: rows.map((r) => r.orderId!) } }, select: { id: true, number: true, status: true } });
    const sale = new Map(orders.map((o) => [o.id, o]));
    return rows.flatMap((r) => {
      const o = sale.get(r.orderId!);
      const cancelled = o?.status === 'CANCELLED';
      const alert: PointAlert | null = r.status === 'PAID' && cancelled ? 'REFUND_ON_MACHINE' : r.status === 'REFUNDED' && o && !cancelled ? 'REFUNDED_SALE_OPEN' : r.status === 'PAID' && r.detail === 'partial_refund' ? 'PARTIAL_REFUND' : null;
      return alert ? [toView(r, { alert, saleNumber: o?.number ?? null })] : [];
    });
  }

  /** Desistiu: tira a cobrança da máquina. Se ela já está na tela, a confirmação chega em seguida. */
  async cancel(tenantId: string, userId: string, id: string) {
    const row = await this.find(tenantId, id);
    if (row.provider === 'stone') {
      if (row.status !== 'PENDING') return this.view(tenantId, id);
      await this.stone.cancel(tenantId, row);
      await this.audit.log({ tenantId, userId, action: 'pdv.stone_cancel', entity: 'point_charge', entityId: id });
      return this.view(tenantId, id);
    }
    if (row.status !== 'PENDING' || !row.externalId) return this.view(tenantId, id);
    const { client } = await this.account(tenantId);
    try {
      const order = await this.run(tenantId, 'Não foi possível cancelar', () => client.cancelOrder(row.externalId!, randomUUID()));
      if (order?.status) await this.apply(id, order);
    } catch (e) {
      // Pode ter sido paga ou recusada neste instante: vale a situação de verdade.
      await this.refresh(row, true);
      if ((await this.find(tenantId, id)).status === 'PENDING') throw e;
    }
    await this.audit.log({ tenantId, userId, action: 'pdv.point_cancel', entity: 'point_charge', entityId: id });
    return this.view(tenantId, id);
  }

  /** Cobrança paga que não virou venda: devolve o valor ao cartão. */
  async refundLoose(tenantId: string, userId: string, id: string) {
    const row = await this.find(tenantId, id);
    if (row.orderId) throw new ConflictException('Esta cobrança já está numa venda. Cancele a venda para devolver.');
    if (row.provider === 'stone') throw new ConflictException('A Stone só estorna na própria maquininha ou no portal dela. Estorne lá e toque em Conferir.');
    await this.refund(tenantId, userId, row);
    return this.view(tenantId, id);
  }

  /** Devolve tudo o que a venda recebeu pela Point (ao cancelar; na Stone o estorno é na máquina). O que já foi devolvido não repete. */
  async refundOrder(tenantId: string, userId: string, orderId: string) {
    const rows = await this.prisma.pointCharge.findMany({ where: { tenantId, orderId, provider: 'mercadopago', status: { in: ['PAID', 'REFUNDING'] } } });
    for (const r of rows) await this.refund(tenantId, userId, r);
  }

  private async refund(tenantId: string, userId: string, row: PointCharge) {
    if (!row.externalId || !['PAID', 'REFUNDING'].includes(row.status)) throw new ConflictException('Só dá para devolver uma cobrança paga.');
    const { client } = await this.account(tenantId);
    // Reserva antes de chamar: a mesma cobrança não pode entrar numa venda enquanto é devolvida.
    const { count } = await this.prisma.pointCharge.updateMany({ where: { id: row.id, status: { in: ['PAID', 'REFUNDING'] }, orderId: row.orderId }, data: { status: 'REFUNDING' } });
    if (!count) throw new ConflictException('A cobrança acabou de mudar em outra tela. Confira e tente de novo.');
    try {
      // Chave fixa: clicar de novo não devolve duas vezes.
      await this.run(tenantId, 'O Mercado Pago não devolveu o valor', () => client.refundOrder(row.externalId!, `devolver-${row.id}`));
    } catch (e) {
      // Sem resposta, a devolução pode ter saído: confere antes de voltar para "pago".
      const order = await client.getOrder(row.externalId).catch(() => null);
      if (order?.status !== 'refunded') {
        if (order) await this.prisma.pointCharge.updateMany({ where: { id: row.id, status: 'REFUNDING' }, data: { status: 'PAID' } });
        throw e;
      }
    }
    await this.prisma.pointCharge.update({ where: { id: row.id }, data: { status: 'REFUNDED', detail: 'refunded' } });
    await this.audit.log({ tenantId, userId, action: 'pdv.point_refund', entity: 'point_charge', entityId: row.id, after: { amountCents: row.amountCents } });
  }

  /** Aviso do Mercado Pago: só diz "olhe esta cobrança"; a situação vem da consulta na conta da loja. */
  async webhook(externalId: string, reference?: string) {
    const known = await this.prisma.pointCharge.findUnique({ where: { externalId } });
    const row = known ?? (reference && /^[0-9a-f-]{36}$/i.test(reference) ? await this.prisma.pointCharge.findFirst({ where: { id: reference, externalId: null } }) : null);
    const account = row && (await this.payments.mercadoPagoClient(row.tenantId));
    if (!row || !account) return;
    let order: MpOrder;
    try {
      order = await account.client.getOrder(externalId);
    } catch (e) {
      // Cobrança de outra conta (ou aviso falso): ignora. Outros erros sobem, para o Mercado Pago avisar de novo.
      if (e instanceof MercadoPagoError && e.status === 404) return;
      throw e;
    }
    if (order.external_reference === row.id) await this.apply(row.id, order);
  }

  /** Confere a cobrança no Mercado Pago, com intervalo mínimo entre consultas. */
  private async refresh(row: PointCharge, force = false) {
    if (row.provider === 'stone') return this.stone.refresh(row, force);
    if (row.status !== 'PENDING' || !row.externalId || (!force && Date.now() - (this.lastCheck.get(row.id) ?? 0) < RECHECK_MS)) return;
    this.lastCheck.set(row.id, Date.now());
    try {
      const account = await this.payments.mercadoPagoClient(row.tenantId);
      if (account) await this.apply(row.id, await account.client.getOrder(row.externalId));
    } catch (e) {
      this.log.warn(`Consulta da cobrança ${row.externalId} da maquininha falhou: ${(e as Error).message}`);
    }
  }

  private async apply(id: string, order: MpOrder) {
    const next = readPointOrder(order);
    const row = await this.prisma.pointCharge.findUniqueOrThrow({ where: { id } });
    if (!canMovePoint(row.status, next.status)) return;
    if (next.status !== 'PENDING') this.lastCheck.delete(id);
    // Condicional: aviso e consulta juntos não desfazem um ao outro.
    await this.prisma.pointCharge.updateMany({
      where: { id, status: row.status },
      data: {
        externalId: order.id,
        status: next.status,
        detail: next.detail?.slice(0, 60) ?? null,
        ...(next.status === 'PAID' ? { paidAt: new Date(), kind: next.kind ?? row.kind, cardBrand: next.cardBrand, installments: next.installments } : {}),
      },
    });
    if (next.status === 'PAID' && ['CANCELLED', 'FAILED'].includes(row.status)) this.log.warn(`Cobrança ${order.id} da maquininha paga depois de ${row.status}: aparece no caixa como paga sem venda.`);
    if (next.status === 'REFUNDED' && row.orderId) this.log.warn(`Cobrança ${order.id} da maquininha devolvida fora do sistema (pedido ${row.orderId}).`);
  }

  private async find(tenantId: string, id: string) {
    const row = await this.prisma.pointCharge.findFirst({ where: { id, tenantId } });
    if (!row) throw new NotFoundException('Cobrança não encontrada.');
    return row;
  }

  private async view(tenantId: string, id: string) {
    const [row, extra] = await Promise.all([
      this.prisma.pointCharge.findFirstOrThrow({ where: { id, tenantId }, include: { terminal: { select: { name: true } } } }),
      this.prisma.pointCharge.findMany({ where: { tenantId, parentId: id, orderId: null, status: 'PAID' }, orderBy: { createdAt: 'asc' }, select: { id: true, amountCents: true, kind: true } }),
    ]);
    return toView(row, { extra });
  }
}

const toView = (r: PointCharge & { terminal: { name: string } | null }, more: Partial<Pick<PointChargeView, 'extra' | 'alert' | 'saleNumber'>> = {}): PointChargeView => ({
  id: r.id,
  provider: r.provider,
  amountCents: r.amountCents,
  receivedCents: r.receivedCents,
  ticket: r.provider === 'stone' ? stoneTicket(r.parentId ?? r.id) : null,
  extra: more.extra ?? [],
  alert: more.alert ?? null,
  saleNumber: more.saleNumber ?? null,
  kind: r.kind,
  status: r.status,
  message: pointMessage(r.status, r.detail),
  machineName: r.terminal?.name ?? null,
  cardBrand: r.cardBrand,
  installments: r.installments,
  createdAt: r.createdAt.toISOString(),
});

/**
 * Prende as cobranças da maquininha à venda (dentro da transação dela). Cada uma só serve para uma venda, e a soma
 * de cada forma (débito, crédito, Pix) tem que caber no que a venda registrou nessa forma.
 */
export async function attachPointCharges(tx: Prisma.TransactionClient, tenantId: string, orderId: string, ids: string[], settled: Pick<SettledPayment, 'key' | 'amountCents'>[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return;
  const rows = await tx.pointCharge.findMany({ where: { id: { in: unique }, tenantId } });
  if (rows.length !== unique.length) throw new NotFoundException('Cobrança da maquininha não encontrada.');
  if (rows.some((r) => r.status !== 'PAID')) throw new ConflictException('A maquininha ainda não confirmou o pagamento. Espere a confirmação na tela.');
  for (const kind of new Set(rows.map((r) => r.kind))) {
    const charged = rows.filter((r) => r.kind === kind).reduce((s, r) => s + r.amountCents, 0);
    const sold = settled.filter((p) => p.key === kind).reduce((s, p) => s + p.amountCents, 0);
    if (charged > sold) throw new BadRequestException('O valor passado na maquininha é maior que a parte em cartão da venda.');
  }
  const { count } = await tx.pointCharge.updateMany({ where: { id: { in: unique }, tenantId, orderId: null, status: 'PAID' }, data: { orderId } });
  if (count !== unique.length) throw new ConflictException('Esta cobrança da maquininha já foi usada em outra venda.');
}
