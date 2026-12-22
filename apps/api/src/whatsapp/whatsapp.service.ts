import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { NOTIFY_NOTES, afterFailure, skipReason } from './status-notify-rules';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { courierAssignedMessage, publicWebUrl, statusMessage, whatsappNumber } from './order-messages';
import { EvolutionProvider, FakeWhatsapp, WhatsappError, type WhatsappProvider } from './whatsapp.provider';
import { scheduleLabel } from '../cardapio/schedule';
import { storeTimezone } from '@delivery360/shared';
import { backgroundJobsEnabled } from '../config/background-jobs';
import { SHARED_BLOCKED_NOTE, isBorrowed, sharedAllows, sharedBlocks, sharedTestNumbers } from './shared-connection';

/** Avisos mais velhos que isso não saem mais (ex.: WhatsApp ficou desconectado por horas). */
/** Resultado do envio do link ao motoboy: enviado, sem telefone válido, loja sem WhatsApp conectado, ou falhou. */
export type CourierNotice = 'SENT' | 'NO_PHONE' | 'NO_WHATSAPP' | 'FAILED';

const MAX_AGE_MS = 2 * 60 * 60_000;
/**
 * Pedidos que recebem aviso de etapa: só da loja própria (quem pediu pelo iFood/99/Keeta é avisado pelo
 * app de lá) e fora do salão e do balcão (o cliente está ali, sem telefone).
 */
const NOTIFIABLE = { channel: 'LOJA', type: { notIn: ['DINE_IN', 'COUNTER'] } } satisfies Prisma.OrderWhereInput;

/**
 * WhatsApp do restaurante (conectado por QR Code) e avisos de status do pedido para o cliente.
 * Os avisos saem de uma fila: cada mudança de status (order_status_history) é enviada uma vez, em ordem.
 */
@Injectable()
export class WhatsappService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(WhatsappService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  /** Troca nos testes. */
  provider: WhatsappProvider | null = WhatsappService.providerFromEnv();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  static providerFromEnv(): WhatsappProvider | null {
    const url = process.env.WHATSAPP_API_URL;
    const key = process.env.WHATSAPP_API_KEY;
    if (url && key) return new EvolutionProvider(url, key);
    return process.env.WHATSAPP_FAKE_ENABLED === 'true' ? new FakeWhatsapp() : null;
  }

  onModuleInit() {
    if (!backgroundJobsEnabled() || !this.provider) return;
    void this.applySharedConnections().catch((e) => this.log.error(e));
    this.timer = setInterval(() => void this.processPending().catch((e) => this.log.error(e)), 8_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private need() {
    if (!this.provider) throw new BadRequestException('O WhatsApp ainda não está disponível neste servidor. Fale com a Restora360.');
    return this.provider;
  }

  private wrap(e: unknown): never {
    if (e instanceof WhatsappError) throw new BadRequestException(e.message);
    throw e;
  }

  /**
   * Loja usando o WhatsApp de outra (ex.: teste da Fornalha pelo número da Lobão), sem ler QR Code:
   * WHATSAPP_SHARED_CONNECTIONS={"fornalha":"lobao-burger"} (loja que usa → loja dona do número).
   * Roda ao ligar o servidor. Avisos antigos da loja que passa a usar não saem atrasados.
   * Desfazer: tirar a variável e clicar em Desconectar na loja que usa (isso não derruba a dona).
   */
  async applySharedConnections(raw = process.env.WHATSAPP_SHARED_CONNECTIONS) {
    if (!raw?.trim()) return 0;
    let map: Record<string, string>;
    try {
      map = JSON.parse(raw);
    } catch {
      this.log.warn('WHATSAPP_SHARED_CONNECTIONS inválida (use {"loja-que-usa":"loja-dona"}).');
      return 0;
    }
    let applied = 0;
    for (const [targetSlug, sourceSlug] of Object.entries(map)) {
      const [target, source] = await Promise.all([
        this.prisma.store.findFirst({ where: { slug: targetSlug }, select: { tenantId: true } }),
        this.prisma.store.findFirst({ where: { slug: String(sourceSlug) }, select: { tenantId: true } }),
      ]);
      const from = source && (await this.prisma.whatsappAccount.findUnique({ where: { tenantId: source.tenantId } }));
      if (!target || !from || target.tenantId === source!.tenantId) {
        this.log.warn(`WhatsApp compartilhado ${targetSlug} → ${sourceSlug}: loja ou conexão não encontrada.`);
        continue;
      }
      const current = await this.prisma.whatsappAccount.findUnique({ where: { tenantId: target.tenantId } });
      if (current?.instanceName === from.instanceName) continue;
      // createdAt de agora: a loja que usa fica sempre mais nova que a dona, mesmo se a variável for retirada depois.
      const data = { instanceName: from.instanceName, status: from.status, phone: from.phone, connectedAt: from.connectedAt ?? new Date(), createdAt: new Date() };
      await this.prisma.$transaction([
        this.prisma.orderStatusHistory.updateMany({ where: { notifiedAt: null, order: { tenantId: target.tenantId } }, data: { notifiedAt: new Date() } }),
        current
          ? this.prisma.whatsappAccount.update({ where: { id: current.id }, data })
          : this.prisma.whatsappAccount.create({ data: { tenantId: target.tenantId, ...data } }),
      ]);
      this.log.log(`WhatsApp compartilhado: ${targetSlug} agora usa a conexão de ${sourceSlug}.`);
      applied++;
    }
    return applied;
  }

  /** Situação para o painel. Enquanto espera o QR, confere no servidor se já conectou. */
  async status(tenantId: string) {
    let a = await this.prisma.whatsappAccount.findUnique({ where: { tenantId } });
    if (a && this.provider && a.status !== 'CONNECTED') a = await this.refresh(a.id, a.instanceName).catch(() => a);
    return {
      available: !!this.provider,
      connected: a?.status === 'CONNECTED',
      status: a?.status ?? null,
      phone: a?.phone ?? null,
      notifyEnabled: a?.notifyEnabled ?? true,
      connectedAt: a?.connectedAt ?? null,
    };
  }

  private async refresh(id: string, instance: string) {
    const provider = this.need();
    const before = await this.prisma.whatsappAccount.findUniqueOrThrow({ where: { id } });
    const state = await provider.state(instance);
    if (state === 'open') {
      const phone = await provider.ownerPhone(instance).catch(() => null);
      const account = await this.prisma.whatsappAccount.update({ where: { id }, data: { status: 'CONNECTED', phone, connectedAt: before.connectedAt && before.status !== 'PENDING' ? before.connectedAt : new Date() } });
      // Conectou pelo QR agora: o que aconteceu antes não vira mensagem atrasada para o cliente.
      // (Se só caiu e voltou sozinho, a fila continua e sai em ordem.)
      if (before.status === 'PENDING') {
        await this.prisma.orderStatusHistory.updateMany({ where: { notifiedAt: null, order: { tenantId: account.tenantId } }, data: { notifiedAt: new Date() } });
      }
      return account;
    }
    // Instância sumiu do servidor ou foi desconectada no celular: precisa ler o QR de novo.
    const status = state === 'connecting' && before.status === 'PENDING' ? 'PENDING' : 'DISCONNECTED';
    return this.prisma.whatsappAccount.update({ where: { id }, data: { status } });
  }

  /** Gera o QR Code para o dono ler no WhatsApp do celular da loja. */
  async connect(tenantId: string, userId: string) {
    const provider = this.need();
    const account =
      (await this.prisma.whatsappAccount.findUnique({ where: { tenantId } })) ??
      (await this.prisma.whatsappAccount.create({ data: { tenantId, instanceName: `d360-${randomBytes(6).toString('hex')}` } }));
    const r = await provider.connect(account.instanceName).catch((e) => this.wrap(e));
    if (r.state === 'open') {
      await this.refresh(account.id, account.instanceName);
      return { ...(await this.status(tenantId)), qr: null, pairingCode: null };
    }
    await this.prisma.whatsappAccount.update({ where: { id: account.id }, data: { status: 'PENDING' } });
    await this.audit.log({ tenantId, userId, action: 'whatsapp.connect', entity: 'whatsapp_account' });
    return { available: true, connected: false, status: 'PENDING', phone: null, notifyEnabled: account.notifyEnabled, connectedAt: null, qr: r.qr ?? null, pairingCode: r.pairingCode ?? null };
  }

  async setNotify(tenantId: string, enabled: boolean) {
    const a = await this.prisma.whatsappAccount.findUnique({ where: { tenantId } });
    if (!a) throw new NotFoundException('Conecte o WhatsApp da loja primeiro.');
    // Religou: o que aconteceu com os avisos desligados não sai atrasado.
    if (enabled && !a.notifyEnabled) {
      await this.prisma.orderStatusHistory.updateMany({ where: { notifiedAt: null, order: { tenantId } }, data: { notifiedAt: new Date() } });
    }
    await this.prisma.whatsappAccount.update({ where: { id: a.id }, data: { notifyEnabled: enabled } });
    return this.status(tenantId);
  }

  async disconnect(tenantId: string, userId: string) {
    const a = await this.prisma.whatsappAccount.findUnique({ where: { tenantId } });
    if (!a) return this.status(tenantId);
    // Conexão emprestada de outra loja: só solta desta loja, sem desligar o WhatsApp da dona.
    const shared = await this.prisma.whatsappAccount.count({ where: { instanceName: a.instanceName, id: { not: a.id } } });
    if (!shared) await this.provider?.remove(a.instanceName).catch(() => undefined);
    await this.prisma.whatsappAccount.delete({ where: { id: a.id } });
    await this.audit.log({ tenantId, userId, action: 'whatsapp.disconnect', entity: 'whatsapp_account' });
    return this.status(tenantId);
  }

  /** Mensagem avulsa pelo WhatsApp da loja (ex.: código de confirmação do cadastro). Erro claro se a loja não está conectada. */
  /**
   * Gerente de lucro: pede ao servidor de WhatsApp para avisar a API das mensagens recebidas no número da loja
   * (PUBLIC_API_URL + WHATSAPP_PILOT_WEBHOOK_TOKEN). Nunca trava quem chama.
   */
  async enableIncoming(tenantId: string): Promise<'ON' | 'NO_WHATSAPP' | 'NOT_CONFIGURED' | 'FAILED'> {
    const api = (process.env.PUBLIC_API_URL ?? '').replace(/\/+$/, '');
    const token = process.env.WHATSAPP_PILOT_WEBHOOK_TOKEN;
    const a = await this.prisma.whatsappAccount.findUnique({ where: { tenantId }, select: { instanceName: true, status: true } });
    if (!a || a.status !== 'CONNECTED') return 'NO_WHATSAPP';
    if (!this.provider?.setIncomingWebhook || !api || !token) return 'NOT_CONFIGURED';
    try {
      await this.provider.setIncomingWebhook(a.instanceName, `${api}/webhooks/whatsapp/evolution`, token);
      return 'ON';
    } catch (e) {
      this.log.warn(`Gerente de lucro: não ligou o recebimento (${e instanceof Error ? e.message : String(e)})`);
      return 'FAILED';
    }
  }

  async sendFromStore(tenantId: string, number: string, text: string) {
    const a = await this.prisma.whatsappAccount.findUnique({ where: { tenantId } });
    if (!this.provider || a?.status !== 'CONNECTED') {
      throw new BadRequestException('A loja não consegue mandar o código pelo WhatsApp agora. Faça o pedido normalmente.');
    }
    if (await sharedBlocks(this.prisma, a, whatsappNumber(number) ?? number)) {
      throw new BadRequestException('A loja não consegue mandar o código pelo WhatsApp agora. Faça o pedido normalmente.');
    }
    await this.provider.sendText(a.instanceName, number, text).catch(() => {
      throw new BadRequestException('Não conseguimos mandar o código agora. Tente de novo em instantes.');
    });
  }

  /**
   * Manda ao motoboy o link do app de entregas quando a loja atribui pedidos a ele.
   * Nunca trava a atribuição: devolve o que aconteceu para o painel mostrar.
   */
  async notifyCourier(tenantId: string, courier: { name: string; phone: string; accessToken: string }, orderNumbers: number[]): Promise<CourierNotice> {
    const number = whatsappNumber(courier.phone);
    if (!number) return 'NO_PHONE';
    const a = await this.prisma.whatsappAccount.findUnique({ where: { tenantId }, include: { tenant: { select: { store: { select: { displayName: true } } } } } });
    if (!this.provider || a?.status !== 'CONNECTED') return 'NO_WHATSAPP';
    if (await sharedBlocks(this.prisma, a, number)) return 'NO_WHATSAPP';
    const web = publicWebUrl();
    if (!web) return 'FAILED';
    const text = courierAssignedMessage({
      courierName: courier.name,
      storeName: a.tenant.store?.displayName ?? 'loja',
      orderNumbers,
      courierUrl: `${web}/entregador/${courier.accessToken}`,
    });
    try {
      await this.provider.sendText(a.instanceName, number, text);
      return 'SENT';
    } catch (e) {
      this.log.warn(`WhatsApp da loja ${a.tenant.store?.displayName}: link do motoboy não saiu (${(e as Error).message})`);
      const state = await this.provider.state(a.instanceName).catch(() => 'open' as const);
      if (state !== 'open') await this.prisma.whatsappAccount.update({ where: { id: a.id }, data: { status: 'DISCONNECTED' } });
      return state !== 'open' ? 'NO_WHATSAPP' : 'FAILED';
    }
  }

  /**
   * Mensagem avulsa da loja para um cliente pelo WhatsApp da loja (ex.: chat da entrega).
   * Nunca lança erro: devolve o resultado para quem chamou registrar.
   */
  async sendStoreText(tenantId: string, phone: string, text: string): Promise<'SENT' | 'NO_PHONE' | 'NO_WHATSAPP' | 'FAILED'> {
    const number = whatsappNumber(phone);
    if (!number) return 'NO_PHONE';
    const a = await this.prisma.whatsappAccount.findUnique({ where: { tenantId } });
    if (!this.provider || a?.status !== 'CONNECTED') return 'NO_WHATSAPP';
    if (await sharedBlocks(this.prisma, a, number)) return 'NO_WHATSAPP';
    try {
      await this.provider.sendText(a.instanceName, number, text);
      return 'SENT';
    } catch (e) {
      this.log.warn(`WhatsApp da loja ${tenantId}: mensagem ao cliente não saiu (${(e as Error).message})`);
      return 'FAILED';
    }
  }

  /**
   * Manda um aviso da loja para os motoboys pelo WhatsApp da loja (um por vez, com intervalo para não parecer spam).
   * Devolve quantos saíram; sem WhatsApp conectado devolve null (o aviso continua no app).
   */
  async sendCourierNotice(tenantId: string, couriers: { name: string; phone: string; accessToken: string }[], text: (c: { name: string; url: string | null }) => string): Promise<number | null> {
    const a = await this.prisma.whatsappAccount.findUnique({ where: { tenantId } });
    if (!this.provider || a?.status !== 'CONNECTED') return null;
    const web = publicWebUrl();
    const borrowed = await isBorrowed(this.prisma, a);
    const testNumbers = sharedTestNumbers();
    let sent = 0;
    for (const [i, c] of couriers.entries()) {
      const number = whatsappNumber(c.phone);
      if (!number || !sharedAllows(borrowed, number, testNumbers)) continue;
      if (i > 0 && process.env.NODE_ENV !== 'test') await new Promise((r) => setTimeout(r, 1500));
      try {
        await this.provider.sendText(a.instanceName, number, text({ name: c.name, url: web ? `${web}/entregador/${c.accessToken}` : null }));
        sent++;
      } catch (e) {
        this.log.warn(`Aviso ao motoboy ${c.name} não saiu: ${(e as Error).message}`);
      }
    }
    return sent;
  }

  /** WhatsApp da loja pronto para mandar avisos (para os painéis alertarem quando não está). */
  async noticeState(tenantId: string) {
    const a = await this.prisma.whatsappAccount.findUnique({ where: { tenantId }, select: { status: true, notifyEnabled: true } });
    return { available: !!this.provider, connected: a?.status === 'CONNECTED', notifyEnabled: a?.notifyEnabled ?? true };
  }

  /** Manda uma mensagem de teste para o próprio WhatsApp da loja. */
  async sendTest(tenantId: string) {
    const provider = this.need();
    const a = await this.prisma.whatsappAccount.findUnique({ where: { tenantId }, include: { tenant: { select: { store: { select: { displayName: true } } } } } });
    if (a?.status !== 'CONNECTED' || !a.phone) throw new BadRequestException('Conecte o WhatsApp da loja primeiro.');
    await provider
      .sendText(a.instanceName, a.phone, `✅ Teste da ${a.tenant.store?.displayName ?? 'loja'}: os avisos de pedido pelo WhatsApp estão funcionando.`)
      .catch((e) => this.wrap(e));
    return { sent: true };
  }

  /**
   * Envia os avisos pendentes. Cada linha do histórico é "reservada" antes de enviar (não sai duas vezes,
   * mesmo com dois servidores); se o envio falha, volta para a fila e tenta de novo.
   */
  async processPending(now = new Date()) {
    if (!this.provider || this.running) return 0;
    this.running = true;
    let sent = 0;
    try {
      const since = new Date(now.getTime() - MAX_AGE_MS);
      // Conexão que caiu pode voltar sozinha (o servidor reconecta): confere de vez em quando.
      for (const a of await this.prisma.whatsappAccount.findMany({ where: { status: 'DISCONNECTED' }, select: { id: true, instanceName: true }, take: 20 })) {
        await this.refresh(a.id, a.instanceName).catch(() => undefined);
      }
      // Fila velha (loja sem WhatsApp, ou fora do ar por horas) é descartada. Nos pedidos que teriam aviso, fica o motivo.
      await this.prisma.orderStatusHistory.updateMany({
        where: { notifiedAt: null, createdAt: { lt: since }, order: NOTIFIABLE },
        data: { notifiedAt: now, notifyResult: 'SKIPPED', notifyNote: NOTIFY_NOTES.EXPIRED },
      });
      await this.prisma.orderStatusHistory.updateMany({ where: { notifiedAt: null, createdAt: { lt: since } }, data: { notifiedAt: now } });
      const rows = await this.prisma.orderStatusHistory.findMany({
        where: { notifiedAt: null, createdAt: { gte: since }, order: { ...NOTIFIABLE, tenant: { whatsappAccount: { status: 'CONNECTED', notifyEnabled: true } } } },
        orderBy: { createdAt: 'asc' },
        take: 50,
        include: {
          order: {
            select: {
              id: true,
              number: true,
              type: true,
              customerName: true,
              customerPhone: true,
              trackingCode: true,
              scheduledFor: true,
              viaPhone: true,
              deliveryCode: true,
              batch: { select: { courier: { select: { name: true } } } },
              tenant: { select: { whatsappAccount: true, store: { select: { displayName: true, estimatedMinutes: true, timezone: true, city: true } } } },
            },
          },
        },
      });
      // Etapa mais nova de cada pedido e etapas já avisadas: aviso velho ou repetido não sai.
      const orderIds = [...new Set(rows.map((r) => r.orderId))];
      const [latest, sentBefore] = orderIds.length
        ? await Promise.all([
            this.prisma.orderStatusHistory.groupBy({ by: ['orderId'], where: { orderId: { in: orderIds } }, _max: { createdAt: true } }),
            this.prisma.orderStatusHistory.findMany({ where: { orderId: { in: orderIds }, notifyResult: 'SENT' }, select: { orderId: true, status: true } }),
          ])
        : [[], []];
      const latestAt = new Map(latest.map((l) => [l.orderId, l._max.createdAt!]));
      const sentKeys = new Set(sentBefore.map((r) => `${r.orderId}:${r.status}`));
      const web = publicWebUrl();
      const failedOrders = new Set<string>();
      const testNumbers = sharedTestNumbers();
      const borrowedByAccount = new Map<string, boolean>();
      for (const row of rows) {
        const o = row.order;
        const account = o.tenant.whatsappAccount!;
        if (!borrowedByAccount.has(account.id)) borrowedByAccount.set(account.id, await isBorrowed(this.prisma, account));
        // Mantém a ordem: se um aviso do pedido falhou, os seguintes esperam.
        if (failedOrders.has(o.id)) continue;
        const number = whatsappNumber(o.customerPhone);
        const text = statusMessage({
          status: row.status,
          type: o.type,
          number: o.number,
          storeName: o.tenant.store?.displayName ?? 'loja',
          customerName: o.customerName,
          trackingUrl: web ? `${web}/pedido/${o.trackingCode}` : null,
          courierName: o.batch?.courier.name,
          estimatedMinutes: o.tenant.store?.estimatedMinutes,
          deliveryCode: o.viaPhone ? o.deliveryCode : null,
          scheduledLabel: o.scheduledFor ? scheduleLabel(o.scheduledFor, storeTimezone(o.tenant.store)) : null,
        });
        const skip = text
          ? (skipReason({ createdAt: row.createdAt, latestAt: latestAt.get(o.id) ?? row.createdAt, alreadySent: sentKeys.has(`${o.id}:${row.status}`), hasNumber: !!number })
            ?? (sharedAllows(borrowedByAccount.get(account.id)!, number, testNumbers) ? null : SHARED_BLOCKED_NOTE))
          : null;
        // Reserva a linha antes de enviar: com dois servidores ou toque duplo, o aviso não sai duas vezes.
        const claimed = await this.prisma.orderStatusHistory.updateMany({
          where: { id: row.id, notifiedAt: null },
          data: { notifiedAt: new Date(), ...(skip ? { notifyResult: 'SKIPPED' as const, notifyNote: skip } : {}) },
        });
        if (claimed.count === 0 || !text || skip) continue;
        try {
          await this.provider.sendText(account.instanceName, number!, text);
          await this.prisma.orderStatusHistory.update({ where: { id: row.id }, data: { notifyResult: 'SENT', notifyNote: null } });
          sentKeys.add(`${o.id}:${row.status}`);
          sent++;
        } catch (e) {
          const giveUp = afterFailure(row.notifyAttempts) === 'GIVE_UP';
          const reason = `Não saiu: ${(e as Error).message}`.slice(0, 300);
          await this.prisma.orderStatusHistory.update({
            where: { id: row.id },
            data: giveUp
              ? { notifyAttempts: { increment: 1 }, notifyResult: 'FAILED', notifyNote: reason }
              : { notifyAttempts: { increment: 1 }, notifiedAt: null, notifyNote: reason },
          });
          if (!giveUp) failedOrders.add(o.id);
          this.log.warn(`WhatsApp da loja ${o.tenant.store?.displayName}: aviso do pedido #${o.number} não saiu (${(e as Error).message})`);
          // Confere se caiu a conexão; se caiu, o painel mostra "desconectado" e a fila espera.
          const state = await this.provider.state(account.instanceName).catch(() => 'open' as const);
          if (state !== 'open') await this.prisma.whatsappAccount.update({ where: { id: account.id }, data: { status: 'DISCONNECTED' } });
        }
      }
    } finally {
      this.running = false;
    }
    return sent;
  }
}
