import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ChannelHubService } from './channel-hub.service';
import { IfoodApiClient, IfoodApiError, ifoodCredentialsFromEnv, polledToHubEvent, type IfoodOrderAction } from './ifood-api';
import { backgroundJobsEnabled } from '../config/background-jobs';

/**
 * Ligação real com o iFood (aplicativo centralizado): busca os eventos a cada 30 s, grava pelo Hub
 * (o mesmo caminho do webhook) e avisa o iFood que recebeu.
 *
 * Liga só com IFOOD_CLIENT_ID + IFOOD_CLIENT_SECRET e IFOOD_POLLING_ENABLED=true. Sem isso, nada roda sozinho;
 * o teste de conexão e as ações do pedido continuam disponíveis quando as chaves existem.
 */
@Injectable()
export class IfoodPollingService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(IfoodPollingService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  /** Última rodada da busca automática (para o dono conferir que ela está rodando). */
  private last?: { at: string; received: number; error?: string };
  private client?: IfoodApiClient | null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly hub: ChannelHubService,
  ) {}

  onModuleInit() {
    if (!backgroundJobsEnabled()) return;
    if (process.env.IFOOD_POLLING_ENABLED !== 'true' || !this.api()) return;
    this.log.log('Polling do iFood ligado (a cada 30 s).');
    this.timer = setInterval(
      () =>
        void this.pollOnce()
          .then((r) => {
            if (!r.skipped) this.last = { at: new Date().toISOString(), received: r.received };
          })
          .catch((e: Error) => {
            this.last = { at: new Date().toISOString(), received: 0, error: e.message };
            this.log.error(e.message);
          }),
      30_000,
    );
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Cliente da API (troca em teste). */
  setClient(client: IfoodApiClient | null) {
    this.client = client;
  }

  private api() {
    if (this.client === undefined) {
      const creds = ifoodCredentialsFromEnv();
      this.client = creds ? new IfoodApiClient(creds) : null;
    }
    return this.client;
  }

  private required() {
    const api = this.api();
    if (!api) throw new ServiceUnavailableException('Ligação com o iFood desligada: faltam IFOOD_CLIENT_ID e IFOOD_CLIENT_SECRET no ambiente.');
    return api;
  }

  /**
   * Uma rodada: busca eventos, grava cada um pelo Hub (PLACED busca o pedido completo antes) e confirma o recebimento.
   * Evento que não deu para gravar (ex.: o iFood fora do ar ao buscar o pedido) não recebe "recebido" e volta na próxima.
   */
  async pollOnce(tenantId?: string) {
    const api = this.required();
    if (this.running) return { received: 0, acknowledged: 0, skipped: true };
    this.running = true;
    try {
      const merchants = await this.prisma.channelMerchant.findMany({ where: { channel: 'IFOOD', ...(tenantId ? { tenantId } : {}) }, select: { merchantId: true } });
      if (merchants.length === 0) return { received: 0, acknowledged: 0 };
      const events = await api.poll(merchants.map((m) => m.merchantId));
      const ack: string[] = [];
      const results: { eventId: string; code?: string; status: string; error?: string | null }[] = [];
      for (const e of events) {
        try {
          const code = (e.fullCode ?? e.code ?? '').toUpperCase();
          const order = (code === 'PLACED' || code === 'PLC') && e.orderId ? await api.order(e.orderId) : undefined;
          const r = await this.hub.ingestIfood(polledToHubEvent(e, order));
          ack.push(e.id);
          results.push({ eventId: e.id, code: e.fullCode ?? e.code, status: r.status, error: 'error' in r ? r.error : null });
        } catch (err) {
          results.push({ eventId: e.id, code: e.fullCode ?? e.code, status: 'NOT_SAVED', error: (err as Error).message });
        }
      }
      await api.acknowledge(ack);
      return { received: events.length, acknowledged: ack.length, results };
    } finally {
      this.running = false;
    }
  }

  /**
   * Traz um pedido pelo ID do iFood, sem depender do evento (ex.: o aviso foi pego por outro sistema com as mesmas chaves).
   * Só entra se o pedido for da loja ligada a este restaurante. Repetir não duplica.
   */
  async importById(tenantId: string, orderId: string) {
    const api = this.required();
    const linked = await this.prisma.channelMerchant.findUnique({ where: { tenantId_channel: { tenantId, channel: 'IFOOD' } } });
    if (!linked) throw new BadRequestException('Salve antes o código da loja do iFood.');
    let order: Record<string, unknown>;
    try {
      order = await api.order(orderId);
    } catch (err) {
      if (err instanceof IfoodApiError) throw new BadRequestException(err.message);
      throw err;
    }
    const merchantId = String((order.merchant as { id?: string } | undefined)?.id ?? '');
    if (merchantId && merchantId !== linked.merchantId) throw new BadRequestException('Este pedido é de outra loja do iFood.');
    return this.hub.ingestIfood({ id: `manual-${orderId}`, fullCode: 'PLACED', orderId, merchantId: linked.merchantId, order });
  }

  /** Teste de conexão para o dono/equipe: login no iFood e lojas que autorizaram o app. */
  async testConnection(tenantId: string) {
    const api = this.required();
    try {
      await api.accessToken();
      const merchants = await api.merchants();
      const linked = await this.prisma.channelMerchant.findUnique({ where: { tenantId_channel: { tenantId, channel: 'IFOOD' } } });
      const mine = linked ? merchants.find((m) => m.id === linked.merchantId) : undefined;
      return {
        login: true,
        merchants: merchants.map((m) => ({ id: m.id, name: m.name ?? null })),
        linkedMerchantId: linked?.merchantId ?? null,
        linkedFound: !!mine,
        storeStatus: mine ? await api.merchantStatus(mine.id).catch((e: Error) => ({ error: e.message })) : null,
        pollingOn: !!this.timer,
        lastAutoPoll: this.last ?? null,
      };
    } catch (err) {
      if (err instanceof IfoodApiError) return { login: false, error: err.message };
      return { login: false, error: `Não foi possível falar com o iFood: ${(err as Error).message}` };
    }
  }

  /** Confirmar, iniciar preparo, pronto ou despachar um pedido do iFood a partir do pedido interno. */
  async orderAction(tenantId: string, orderId: string, action: IfoodOrderAction) {
    const api = this.required();
    const link = await this.prisma.channelOrderLink.findFirst({ where: { tenantId, channel: 'IFOOD', orderId } });
    if (!link) throw new NotFoundException('Este pedido não veio do iFood.');
    if (link.externalStatus === 'CANCELLED') throw new BadRequestException('O pedido foi cancelado no iFood.');
    try {
      await api.orderAction(link.externalId, action);
    } catch (err) {
      if (err instanceof IfoodApiError) throw new BadRequestException(err.message);
      throw err;
    }
    return { ok: true, externalId: link.externalId, action };
  }
}
