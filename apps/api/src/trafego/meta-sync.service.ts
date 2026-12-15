import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TrafegoService } from './trafego.service';

/** Puxa os números da Meta das lojas ligadas a cada 3 horas (últimos 7 dias, para pegar ajustes da Meta). */
@Injectable()
export class MetaSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(MetaSyncService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly prisma: PrismaService, private readonly trafego: TrafegoService) {}

  onModuleInit() {
    if (!process.env.META_ADS_ACCESS_TOKEN || process.env.NODE_ENV === 'test') return;
    const run = () => void this.runAll().catch(() => this.log.error('Falha ao sincronizar as contas da Meta.'));
    this.timer = setInterval(run, 3 * 60 * 60_000);
    setTimeout(run, 60_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  async runAll() {
    if (this.running) return;
    this.running = true;
    try {
      const accounts = await this.prisma.metaAdAccount.findMany({ select: { tenantId: true } });
      for (const a of accounts) {
        await this.trafego.syncMeta(a.tenantId).catch((e: Error) => this.log.warn(`Meta: loja ${a.tenantId} não sincronizou (${e.message}).`));
      }
    } finally {
      this.running = false;
    }
  }
}
