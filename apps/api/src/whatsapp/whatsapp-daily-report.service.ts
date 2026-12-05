import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { IndicadoresService } from '../gestao/indicadores.service';
import { addDays, brtParts } from '../gestao/indicators';
import { PrismaService } from '../prisma/prisma.service';
import {
  DAILY_REPORT_MAX_ATTEMPTS, DAILY_REPORT_RETRY_MS, dailyRanking, maskPhone, sendOutcome, type DailyReportStatus,
} from './daily-report';
import { dailyReportPng } from './daily-report-image';
import { whatsappNumber } from './order-messages';
import { WhatsappService } from './whatsapp.service';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Informe diário ao dono: PNG com o fechamento do dia anterior, enviado pelo WhatsApp da própria loja
 * só para o número autorizado em WHATSAPP_DAILY_REPORT_RECIPIENTS ({"slug-da-loja":"5565..."}).
 * Uma linha por loja e dia em whatsapp_daily_reports garante um envio só, mesmo com execução repetida.
 */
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
  ) {
    const raw = process.env.WHATSAPP_DAILY_REPORT_RECIPIENTS;
    if (!raw) return;
    try {
      const config: unknown = JSON.parse(raw);
      if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error();
      for (const [slug, phone] of Object.entries(config)) {
        const number = typeof phone === 'string' ? whatsappNumber(phone) : null;
        if (!slug || !number) throw new Error();
        this.recipients.set(slug, number);
      }
    } catch {
      this.recipients.clear();
      this.log.error('Configure os destinatários do informe com um objeto JSON de loja e telefone.');
    }
  }

  onModuleInit() {
    if (!this.recipients.size || process.env.NODE_ENV === 'test' || !this.whatsapp.provider?.sendImage) return;
    if (!Number.isInteger(this.hour) || this.hour < 0 || this.hour > 23) {
      this.log.error('Horário inválido para o informe diário de WhatsApp.');
      return;
    }
    const run = () => void this.tick(new Date()).catch(() => this.log.error('Falha ao consultar a fila de informes diários.'));
    this.timer = setInterval(run, 60_000);
    run();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Dia anterior no horário de Brasília (competência padrão do informe). */
  yesterday(now = new Date()) {
    return addDays(brtParts(now).day, -1);
  }

  /** Monta o PNG do dia (mesmos números da Gestão > Indicadores para o mesmo dia). */
  async image(tenantId: string, day: string) {
    if (!DAY.test(day)) throw new BadRequestException('Data inválida.');
    const [store, report, catalog] = await Promise.all([
      this.prisma.store.findUnique({ where: { tenantId }, select: { displayName: true } }),
      this.indicadores.indicators(tenantId, day, day),
      this.prisma.product.findMany({ where: { tenantId, active: true, available: true }, select: { id: true, name: true } }),
    ]);
    if (!store) throw new NotFoundException('Loja não encontrada.');
    const { top, bottom } = dailyRanking(report.abc.rows, catalog);
    return dailyReportPng({
      store: store.displayName, date: day, revenueCents: report.sales.revenueCents,
      orders: report.sales.orders, netProfitCents: report.result.netProfitCents, top, bottom,
    });
  }

  /** Situação do informe da loja: número autorizado (mascarado) e últimos envios. */
  async status(tenantId: string) {
    const account = await this.prisma.whatsappAccount.findUnique({
      where: { tenantId },
      select: { status: true, tenant: { select: { store: { select: { slug: true } } } }, dailyReports: { orderBy: { date: 'desc' }, take: 10 } },
    });
    const slug = account?.tenant.store?.slug;
    const recipient = slug ? this.recipients.get(slug) : undefined;
    return {
      recipient: recipient ? maskPhone(recipient) : null,
      whatsappConnected: account?.status === 'CONNECTED',
      hourBrt: this.hour,
      history: (account?.dailyReports ?? []).map((r) => ({
        date: r.date.toISOString().slice(0, 10), status: r.status, attempts: r.attempts, error: r.error, sentAt: r.sentAt,
      })),
    };
  }

  /**
   * Envia o informe de um dia para a loja (uma vez só). Retorna a situação final.
   * Repetir para o mesmo dia não reenvia: só tenta de novo depois de falha confirmada.
   */
  async deliver(tenantId: string, day: string): Promise<{ status: DailyReportStatus | 'SKIPPED'; reason?: string }> {
    if (!DAY.test(day)) throw new BadRequestException('Data inválida.');
    const provider = this.whatsapp.provider;
    const account = await this.prisma.whatsappAccount.findUnique({
      where: { tenantId },
      select: { id: true, status: true, instanceName: true, tenant: { select: { store: { select: { slug: true, displayName: true } } } } },
    });
    const store = account?.tenant.store;
    const recipient = store ? this.recipients.get(store.slug) : undefined;
    if (!account || !store) return { status: 'SKIPPED', reason: 'Loja sem WhatsApp cadastrado.' };
    if (!recipient) return { status: 'SKIPPED', reason: 'Loja sem número autorizado para o informe.' };
    if (account.status !== 'CONNECTED') return { status: 'SKIPPED', reason: 'WhatsApp da loja desconectado.' };
    if (!provider?.sendImage) return { status: 'SKIPPED', reason: 'Servidor de WhatsApp não configurado.' };

    const date = new Date(`${day}T00:00:00Z`);
    const key = { accountId_date: { accountId: account.id, date } };
    // Reserva atômica: cria a linha do dia ou reabre uma falha confirmada (com limite e intervalo).
    const created = await this.prisma.whatsappDailyReport.createMany({ data: { accountId: account.id, date }, skipDuplicates: true });
    const claimed = created.count > 0 || (await this.prisma.whatsappDailyReport.updateMany({
      where: {
        accountId: account.id, date, status: 'FAILED', attempts: { lt: DAILY_REPORT_MAX_ATTEMPTS },
        updatedAt: { lt: new Date(Date.now() - DAILY_REPORT_RETRY_MS) },
      },
      data: { status: 'PENDING', attempts: { increment: 1 }, error: null },
    })).count > 0;
    if (!claimed) {
      const row = await this.prisma.whatsappDailyReport.findUnique({ where: key, select: { status: true } });
      return { status: (row?.status as DailyReportStatus) ?? 'PENDING', reason: 'Informe deste dia já processado.' };
    }

    let png: Buffer;
    try {
      png = await this.image(tenantId, day);
    } catch {
      // Nada foi enviado: falha confirmada, pode tentar de novo.
      await this.prisma.whatsappDailyReport.update({ where: key, data: { status: 'FAILED', error: 'Não foi possível montar o informe.' } });
      this.log.error(`Informe diário ${store.slug} ${day}: FAILED (montagem).`);
      return { status: 'FAILED' };
    }
    try {
      await provider.sendImage(account.instanceName, recipient, png, `Informe diário · ${store.displayName} · ${day.split('-').reverse().join('/')}`);
      await this.prisma.whatsappDailyReport.update({ where: key, data: { status: 'SENT', sentAt: new Date() } });
      this.log.log(`Informe diário ${store.slug} ${day}: SENT para ${maskPhone(recipient)}.`);
      return { status: 'SENT' };
    } catch (e) {
      const status = sendOutcome(e);
      const error = status === 'FAILED' ? `Recusado pelo servidor de WhatsApp (${(e as { status?: number }).status}).` : 'Sem confirmação do servidor de WhatsApp.';
      await this.prisma.whatsappDailyReport.update({ where: key, data: { status, error } });
      this.log.error(`Informe diário ${store.slug} ${day}: ${status}.`);
      return { status };
    }
  }

  /** Roda a cada minuto; a partir do horário configurado envia o dia anterior das lojas autorizadas. */
  async tick(now: Date) {
    const { day, hour } = brtParts(now);
    if (this.running || hour < this.hour) return;
    this.running = true;
    try {
      const yesterday = addDays(day, -1);
      const date = new Date(`${yesterday}T00:00:00Z`);
      const accounts = await this.prisma.whatsappAccount.findMany({
        where: {
          status: 'CONNECTED',
          tenant: { store: { slug: { in: [...this.recipients.keys()] } } },
          // Pula quem já tem o dia resolvido (enviado, enviando, incerto ou sem mais tentativas).
          dailyReports: { none: { date, OR: [{ status: { not: 'FAILED' } }, { attempts: { gte: DAILY_REPORT_MAX_ATTEMPTS } }] } },
        },
        select: { tenantId: true },
      });
      for (const a of accounts) await this.deliver(a.tenantId, yesterday).catch(() => undefined);
    } finally {
      this.running = false;
    }
  }
}
