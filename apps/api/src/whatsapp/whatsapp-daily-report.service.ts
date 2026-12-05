import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { IndicadoresService } from '../gestao/indicadores.service';
import { addDays, brtParts } from '../gestao/indicators';
import { PrismaService } from '../prisma/prisma.service';
import { dailyReportPng } from './daily-report-image';
import { whatsappNumber } from './order-messages';
import { WhatsappService } from './whatsapp.service';

@Injectable()
export class WhatsappDailyReportService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(WhatsappDailyReportService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly recipients = new Map<string, string>();
  private readonly hour = Number(process.env.WHATSAPP_DAILY_REPORT_HOUR_BRT ?? 9);

  constructor(
    private readonly prisma: PrismaService,
    private readonly whatsapp: WhatsappService,
    private readonly indicadores: IndicadoresService,
  ) {}

  onModuleInit() {
    const raw = process.env.WHATSAPP_DAILY_REPORT_RECIPIENTS;
    if (!raw || process.env.NODE_ENV === 'test' || !this.whatsapp.provider?.sendImage) return;
    if (!Number.isInteger(this.hour) || this.hour < 0 || this.hour > 23) {
      this.log.error('Horário inválido para o informe diário de WhatsApp.');
      return;
    }
    try {
      const config: unknown = JSON.parse(raw);
      if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error();
      for (const [slug, phone] of Object.entries(config)) {
        const number = typeof phone === 'string' ? whatsappNumber(phone) : null;
        if (!slug || !number) throw new Error();
        this.recipients.set(slug, number);
      }
    } catch {
      this.log.error('Configure os destinatários do informe com um objeto JSON de loja e telefone.');
      return;
    }
    if (!this.recipients.size) return;
    const run = () => void this.tick(new Date()).catch(() => this.log.error('Falha ao consultar a fila de informes diários.'));
    this.timer = setInterval(run, 60_000);
    run();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async tick(now: Date) {
    const { day, hour } = brtParts(now);
    const provider = this.whatsapp.provider;
    if (this.running || hour < this.hour || !provider?.sendImage) return;
    this.running = true;
    try {
      const yesterday = addDays(day, -1);
      const date = new Date(`${yesterday}T00:00:00Z`);
      const accounts = await this.prisma.whatsappAccount.findMany({
        where: {
          status: 'CONNECTED', dailyReports: { none: { date } },
          tenant: { store: { slug: { in: [...this.recipients.keys()] } } },
        },
        select: { id: true, tenantId: true, instanceName: true, tenant: { select: { store: { select: { slug: true, displayName: true } } } } },
      });
      for (const account of accounts) {
        const store = account.tenant.store;
        const recipient = store && this.recipients.get(store.slug);
        if (!store || !recipient) continue;
        try {
          const [report, catalog] = await Promise.all([
            this.indicadores.indicators(account.tenantId, yesterday, yesterday),
            this.prisma.product.findMany({
              where: { tenantId: account.tenantId, active: true, available: true },
              select: { id: true, name: true },
            }),
          ]);
          const sold = new Map(report.abc.rows.map((p) => [p.key, p]));
          const top = [...sold.values()].sort((a, b) => b.quantity - a.quantity || b.revenueCents - a.revenueCents || a.name.localeCompare(b.name, 'pt-BR')).slice(0, 10);
          const bottom = catalog.map((p) => ({
            name: p.name,
            quantity: sold.get(p.id)?.quantity ?? 0,
            revenueCents: sold.get(p.id)?.revenueCents ?? 0,
          })).sort((a, b) => a.quantity - b.quantity || a.revenueCents - b.revenueCents || a.name.localeCompare(b.name, 'pt-BR')).slice(0, 10);
          const png = dailyReportPng({
            store: store.displayName, date: yesterday, revenueCents: report.sales.revenueCents,
            orders: report.sales.orders, netProfitCents: report.result.netProfitCents, top, bottom,
          });
          const claim = await this.prisma.whatsappDailyReport.createMany({ data: { accountId: account.id, date }, skipDuplicates: true });
          if (!claim.count) continue;
          // Uma falha após a chamada ao provedor pode ter entregue a imagem. A reserva evita duplicar o envio.
          await provider.sendImage(account.instanceName, recipient, png, `Informe diário · ${store.displayName} · ${yesterday.split('-').reverse().join('/')}`);
          await this.prisma.whatsappDailyReport.update({
            where: { accountId_date: { accountId: account.id, date } },
            data: { sentAt: new Date() },
          });
        } catch {
          this.log.error(`Falha no informe diário da loja ${store.slug} para ${yesterday}.`);
        }
      }
    } finally {
      this.running = false;
    }
  }
}
