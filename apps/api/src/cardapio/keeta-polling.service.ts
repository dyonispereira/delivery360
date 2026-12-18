import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ChannelHubService } from './channel-hub.service';
import { IfoodApiError } from './ifood-api';
import { keetaEventCode } from './keeta';
import { KeetaApiClient, keetaCredentialsFromEnv, type KeetaOrderAction, type KeetaPolledEvent } from './keeta-api';
import { backgroundJobsEnabled } from '../config/background-jobs';

/**
 * Ligação real com a Keeta (Open Delivery). O nosso código da loja na Keeta é o id do restaurante no Restora360;
 * o "Código da loja no app" do card é o número da loja na Keeta (keetaMerchantId).
 * Busca um restaurante por vez: os eventos da Keeta não dizem de qual loja são.
 * Liga com KEETA_CLIENT_ID + KEETA_CLIENT_SECRET e KEETA_POLLING_ENABLED=true.
 */
@Injectable()
export class KeetaPollingService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(KeetaPollingService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private client?: KeetaApiClient | null;
  private last?: { at: string; received: number; error?: string };

  constructor(
    private readonly prisma: PrismaService,
    private readonly hub: ChannelHubService,
  ) {}

  onModuleInit() {
    if (!backgroundJobsEnabled()) return;
    if (process.env.KEETA_POLLING_ENABLED !== 'true' || !this.api()) return;
    this.log.log('Polling da Keeta ligado (a cada 30 s).');
    this.timer = setInterval(
      () =>
        void this.pollAll()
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

  setClient(client: KeetaApiClient | null) {
    this.client = client;
  }

  private api() {
    if (this.client === undefined) {
      const creds = keetaCredentialsFromEnv();
      this.client = creds ? new KeetaApiClient(creds) : null;
    }
    return this.client;
  }

  private required() {
    const api = this.api();
    if (!api) throw new ServiceUnavailableException('Ligação com a Keeta desligada: faltam KEETA_CLIENT_ID e KEETA_CLIENT_SECRET no ambiente.');
    return api;
  }

  private async linked(tenantId: string) {
    const m = await this.prisma.channelMerchant.findUnique({ where: { tenantId_channel: { tenantId, channel: 'KEETA' } } });
    if (!m) throw new BadRequestException('Salve antes o código da loja na Keeta.');
    return m;
  }

  /** Liga a loja na Keeta ao restaurante (merchantOnboarding). Repetir só refaz a ligação. */
  async connect(tenantId: string) {
    const api = this.required();
    const m = await this.linked(tenantId);
    const keetaId = Number(m.merchantId);
    if (!Number.isSafeInteger(keetaId) || keetaId <= 0) throw new BadRequestException('O código da loja na Keeta é um número (veja no portal da Keeta).');
    try {
      await api.onboard(tenantId, keetaId);
    } catch (err) {
      if (err instanceof IfoodApiError) throw new BadRequestException(err.message);
      throw err;
    }
    return { ok: true, ourMerchantId: tenantId, keetaMerchantId: keetaId };
  }

  /** Busca os eventos de todos os restaurantes ligados (um por vez). */
  async pollAll() {
    this.required();
    if (this.running) return { received: 0, skipped: true };
    this.running = true;
    try {
      const merchants = await this.prisma.channelMerchant.findMany({ where: { channel: 'KEETA' }, select: { tenantId: true, merchantId: true } });
      let received = 0;
      for (const m of merchants.filter((x) => /^\d+$/.test(x.merchantId))) received += (await this.pollTenant(m.tenantId, m.merchantId)).received;
      return { received };
    } finally {
      this.running = false;
    }
  }

  /** Uma rodada de um restaurante. Evento que não gravou não recebe "recebido" e volta na próxima. */
  async pollTenant(tenantId: string, keetaMerchantId?: string) {
    const api = this.required();
    const keetaId = keetaMerchantId ?? (await this.linked(tenantId)).merchantId;
    const events = await api.poll([tenantId]);
    const ack: KeetaPolledEvent[] = [];
    const results: { eventId: string; type: string; status: string; error?: string | null }[] = [];
    for (const e of events) {
      try {
        const code = keetaEventCode(e.eventType);
        const order = code === 'PLACED' && e.orderId ? await api.order(e.orderId) : undefined;
        const r = await this.hub.ingestKeeta({ id: e.eventId, fullCode: code, orderId: e.orderId, merchantId: keetaId }, { ...e, ...(order ? { order } : {}) });
        ack.push(e);
        results.push({ eventId: e.eventId, type: e.eventType, status: r.status, error: 'error' in r ? r.error : null });
      } catch (err) {
        results.push({ eventId: e.eventId, type: e.eventType, status: 'NOT_SAVED', error: (err as Error).message });
      }
    }
    await api.acknowledge(ack);
    return { received: events.length, acknowledged: ack.length, results };
  }

  async testConnection(tenantId: string) {
    const api = this.required();
    try {
      await api.accessToken();
    } catch (err) {
      return { login: false, error: err instanceof IfoodApiError ? err.message : `Não foi possível falar com a Keeta: ${(err as Error).message}` };
    }
    const m = await this.prisma.channelMerchant.findUnique({ where: { tenantId_channel: { tenantId, channel: 'KEETA' } } });
    let pollError: string | null = null;
    if (m) {
      // Uma rodada de busca desta loja: confere se a Keeta aceita e já traz o que houver (sem perder evento).
      try {
        await this.pollTenant(tenantId, m.merchantId);
      } catch (err) {
        pollError = (err as Error).message;
      }
    }
    return { login: true, linkedMerchantId: m?.merchantId ?? null, ourMerchantId: tenantId, pollError, pollingOn: !!this.timer, lastAutoPoll: this.last ?? null };
  }

  async orderAction(tenantId: string, orderId: string, action: KeetaOrderAction) {
    const api = this.required();
    const link = await this.prisma.channelOrderLink.findFirst({ where: { tenantId, channel: 'KEETA', orderId }, include: { order: { select: { number: true } } } });
    if (!link) throw new NotFoundException('Este pedido não veio da Keeta.');
    if (link.externalStatus === 'CANCELLED') throw new BadRequestException('O pedido foi cancelado na Keeta.');
    try {
      await api.orderAction(link.externalId, action, link.order ? String(link.order.number) : undefined);
    } catch (err) {
      if (err instanceof IfoodApiError) throw new BadRequestException(err.message);
      throw err;
    }
    return { ok: true, externalId: link.externalId, action };
  }
}
