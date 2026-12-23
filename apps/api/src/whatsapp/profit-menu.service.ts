import { BadRequestException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  formatBRL, isMenuRequest, localDay, parseMenuChoice, PROFIT_DAY, PROFIT_MENU, profitAnswer, profitBlockDue, profitCard, profitMenuText, storeTimezone, tzOffsetMinutes,
  type ProfitDayBlock, type ProfitFacts, type ProfitIntent,
} from '@delivery360/shared';
import { backgroundJobsEnabled } from '../config/background-jobs';
import { ProfitAssistantService } from '../gestao/profit-assistant.service';
import { PrismaService } from '../prisma/prisma.service';
import { DAILY_REPORT_MAX_ATTEMPTS, DAILY_REPORT_RETRY_MS, maskPhone, sendOutcome } from './daily-report';
import { profitCardJpg, profitMenuJpg, squareLogo } from './profit-card-image';
import { isBorrowed } from './shared-connection';
import { storeLogoBytes } from './store-logo';
import { WhatsappService } from './whatsapp.service';

const WEEK = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
const greeting = (hour: number) => (hour < 12 ? 'Bom dia' : hour < 18 ? 'Boa tarde' : 'Boa noite');
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

type ReadyAnswer = { facts: ProfitFacts; intent: Exclude<ProfitIntent, 'ajuda'> };
/** Intervalo entre as imagens do mesmo envio. */
const PAUSE_MS = 1500;

/**
 * Gerente de lucro no WhatsApp do dono: os resumos saem sozinhos em imagem ao longo do dia (PROFIT_DAY), só para os
 * celulares autorizados em Gestão > Gerente de lucro. O dono também pode mandar "menu" ou o número da opção.
 */
@Injectable()
export class ProfitMenuService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('MenuGerente');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly whatsapp: WhatsappService,
    private readonly assistant: ProfitAssistantService,
  ) {}

  onModuleInit() {
    if (!backgroundJobsEnabled() || !this.whatsapp.provider?.sendImage) return;
    this.timer = setInterval(() => void this.tick(new Date()).catch((e: Error) => this.log.error(`Falha na fila dos resumos do dia: ${e.message}`)), 60_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private clock(tz: string, now: Date) {
    const local = new Date(now.getTime() + tzOffsetMinutes(tz) * 60_000);
    return { day: localDay(now, tz), hour: local.getUTCHours(), minutes: local.getUTCHours() * 60 + local.getUTCMinutes(), time: local.toISOString().slice(11, 16) };
  }

  private async look(tenantId: string, now: Date) {
    const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { displayName: true, logoUrl: true, timezone: true, city: true } });
    const bytes = await storeLogoBytes(this.prisma, store?.logoUrl);
    const c = this.clock(storeTimezone(store), now);
    return { name: store?.displayName ?? 'Loja', ...c, options: { logo: bytes && (await squareLogo(bytes)), at: `${c.day.split('-').reverse().join('/')} às ${c.time}` } };
  }

  /** Imagem do menu, com as vendas de ontem no topo. */
  async menuImage(tenantId: string, now = new Date()) {
    const look = await this.look(tenantId, now);
    const day = addDays(look.day, -1);
    const y = await this.assistant.facts(tenantId, { from: day, to: day, label: 'ontem' });
    return profitMenuJpg({
      store: look.name,
      day: `${WEEK[new Date(`${look.day}T12:00:00Z`).getUTCDay()]}, ${look.day.slice(8, 10)}/${look.day.slice(5, 7)}`,
      greeting: greeting(look.hour),
      yesterday: y.orders ? { sales: formatBRL(y.revenueCents), orders: y.orders.toLocaleString('pt-BR'), profit: formatBRL(y.profitCents) } : null,
    }, look.options);
  }

  async answerImage(tenantId: string, ready: ReadyAnswer, now = new Date()) {
    return profitCardJpg(profitCard(ready.facts, ready.intent), (await this.look(tenantId, now)).options);
  }

  /** Manda a imagem; se ela não puder ser montada ou o servidor recusar, manda o texto no lugar. */
  private async send(instance: string, phone: string, image: () => Promise<Buffer>, caption: string, text: () => string, fileName: string) {
    const provider = this.whatsapp.provider!;
    if (provider.sendImage) {
      const jpg = await image().catch((e: Error) => {
        this.log.error(`Imagem do gerente não foi montada: ${e.message}`);
        return null;
      });
      if (jpg) {
        try {
          return await provider.sendImage(instance, phone, jpg, caption, fileName);
        } catch (e) {
          // Sem resposta do servidor a imagem pode ter chegado: não manda de novo em texto.
          if (sendOutcome(e) === 'UNCERTAIN') throw e;
        }
      }
    }
    await provider.sendText(instance, phone, text());
  }

  async sendMenu(tenantId: string, instance: string, phone: string) {
    const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { displayName: true } });
    const name = store?.displayName ?? 'Loja';
    await this.send(instance, phone, () => this.menuImage(tenantId), `*${name}* · responda com o *número* do que quer ver.`, () => profitMenuText(name), 'menu-gerente-de-lucro');
  }

  /** Mensagem do dono: número(s) do menu, "menu" ou pergunta escrita. Resposta pronta sai em imagem; a da IA, em texto. */
  async reply(tenantId: string, instance: string, phone: string, text: string) {
    if (isMenuRequest(text)) return this.sendMenu(tenantId, instance, phone);
    const choice = parseMenuChoice(text);
    if (choice?.invalid.length) {
      await this.whatsapp.provider!.sendText(instance, phone, `Não tenho a opção ${choice.invalid.join(', ')}. Escolha de 1 a ${PROFIT_MENU.length} ou mande *menu*.`);
    }
    const questions = choice ? choice.options.map((n) => PROFIT_MENU[n - 1].question) : [text];
    for (const q of questions) {
      const r = await this.assistant.respond(tenantId, q, 'WHATSAPP');
      if (r.intent === 'ajuda') await this.sendMenu(tenantId, instance, phone);
      else if (r.ready) {
        const { ready } = r;
        const title = profitCard(ready.facts, ready.intent).title;
        await this.send(instance, phone, () => this.answerImage(tenantId, ready), `*${title}* · ${ready.facts.store}\n_Mande outro número ou *menu* para ver as opções._`, () => r.reply.answer, 'gerente-de-lucro');
      } else await this.whatsapp.provider!.sendText(instance, phone, r.reply.answer);
    }
  }

  /** O dono conversa pelo próprio número da loja ("Você")? Ali só vale número do menu ou "menu", para o robô nunca responder a si mesmo. */
  isMenuMessage(text: string) {
    return isMenuRequest(text) || !!parseMenuChoice(text);
  }

  private async connection(tenantId: string) {
    const a = await this.prisma.whatsappAccount.findUnique({ where: { tenantId }, select: { tenantId: true, instanceName: true, status: true } });
    if (!this.whatsapp.provider || a?.status !== 'CONNECTED') return { problem: 'O WhatsApp da loja não está conectado.' };
    // No número emprestado a resposta do dono cairia na loja dona do número.
    if (await isBorrowed(this.prisma, a)) return { problem: 'Esta loja usa o WhatsApp de outra: o menu só funciona com o número próprio.' };
    return { account: a };
  }

  /** Um resumo do envio: a mesma imagem para todos os celulares da loja. */
  private async prepare(tenantId: string, block: ProfitDayBlock, item: number, now: Date) {
    const ready = await this.assistant.ready(tenantId, PROFIT_MENU[item - 1].question);
    const title = `*${profitCard(ready.facts, ready.intent).title}* · ${ready.facts.store}`;
    let image: Promise<Buffer> | undefined;
    return {
      image: () => (image ??= this.answerImage(tenantId, ready, now)),
      caption: item === block.items[0] ? `*${block.title}* (${PROFIT_DAY.indexOf(block) + 1} de ${PROFIT_DAY.length})\n${title}` : title,
      text: () => profitAnswer(ready.facts, ready.intent),
    };
  }

  private pause() {
    return process.env.NODE_ENV === 'test' ? undefined : new Promise((r) => setTimeout(r, PAUSE_MS));
  }

  /** Botão "Enviar" do painel: manda um dos envios agora. Vale como o envio de hoje, para não repetir. */
  async sendNow(tenantId: string, index: number, now = new Date()) {
    const block = PROFIT_DAY[index];
    if (!block) throw new BadRequestException('Escolha um dos envios do dia.');
    const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { profitAssistantPhones: true, timezone: true, city: true } });
    if (!store?.profitAssistantPhones.length) throw new BadRequestException('Salve ao menos um celular autorizado antes de enviar.');
    const { account, problem } = await this.connection(tenantId);
    if (!account) throw new BadRequestException(problem);
    await this.whatsapp.enableIncoming(tenantId);
    const date = new Date(`${this.clock(storeTimezone(store), now).day}T00:00:00Z`);
    const failed = new Set<string>();
    for (const item of block.items) {
      const msg = await this.prepare(tenantId, block, item, now);
      for (const phone of store.profitAssistantPhones) {
        try {
          await this.send(account.instanceName, phone, msg.image, msg.caption, msg.text, 'gerente-de-lucro');
          await this.prisma.profitMenuSend.upsert({
            where: { tenantId_date_phone_item: { tenantId, date, phone, item } },
            create: { tenantId, date, phone, item, status: 'SENT', sentAt: now },
            update: { status: 'SENT', sentAt: now, error: null },
          });
        } catch (e) {
          failed.add(phone);
          this.log.warn(`Resumo ${item} (envio manual) para ${maskPhone(phone)} não saiu: ${(e as Error).message}`);
        }
      }
      await this.pause();
    }
    return { sent: store.profitAssistantPhones.length - failed.size, failed: failed.size };
  }

  /** Roda a cada minuto: no horário de cada envio, manda cada resumo uma vez por celular e dia. */
  async tick(now: Date) {
    if (this.running || !this.whatsapp.provider) return 0;
    this.running = true;
    let sent = 0;
    try {
      const stores = await this.prisma.store.findMany({
        where: {
          profitMenuEnabled: true,
          profitAssistantPhones: { isEmpty: false },
          tenant: {
            status: 'ACTIVE',
            whatsappAccount: { status: 'CONNECTED' },
            modules: { some: { moduleCode: 'gestao', active: true, AND: [{ OR: [{ startsAt: null }, { startsAt: { lte: now } }] }, { OR: [{ endsAt: null }, { endsAt: { gt: now } }] }] } },
          },
        },
        select: { tenantId: true, profitAssistantPhones: true, timezone: true, city: true },
      });
      for (const s of stores) {
        const { day, minutes } = this.clock(storeTimezone(s), now);
        const block = profitBlockDue(minutes);
        if (!block) continue;
        try {
          sent += await this.deliver(s.tenantId, s.profitAssistantPhones, block, new Date(`${day}T00:00:00Z`), now);
        } catch (e) {
          this.log.error(`Resumos do dia da loja ${s.tenantId}: ${(e as Error).message}`);
        }
      }
    } finally {
      this.running = false;
    }
    return sent;
  }

  private async deliver(tenantId: string, phones: string[], block: ProfitDayBlock, date: Date, now: Date) {
    const done = await this.prisma.profitMenuSend.findMany({
      where: {
        tenantId, date, item: { in: block.items },
        OR: [{ status: { not: 'FAILED' } }, { attempts: { gte: DAILY_REPORT_MAX_ATTEMPTS } }, { updatedAt: { gte: new Date(now.getTime() - DAILY_REPORT_RETRY_MS) } }],
      },
      select: { phone: true, item: true },
    });
    const isPending = (phone: string, item: number) => !done.some((d) => d.phone === phone && d.item === item);
    if (!block.items.some((item) => phones.some((p) => isPending(p, item)))) return 0;
    const { account } = await this.connection(tenantId);
    if (!account) return 0;
    // Para o dono poder responder "menu". Se não ligar agora, os resumos saem do mesmo jeito.
    await this.whatsapp.enableIncoming(tenantId);
    let sent = 0;
    for (const item of block.items) {
      const pending = phones.filter((p) => isPending(p, item));
      if (!pending.length) continue;
      const msg = await this.prepare(tenantId, block, item, now);
      for (const phone of pending) sent += await this.deliverOne(account.instanceName, { tenantId, date, phone, item }, msg);
      await this.pause();
    }
    return sent;
  }

  private async deliverOne(instance: string, key: { tenantId: string; date: Date; phone: string; item: number }, msg: Awaited<ReturnType<ProfitMenuService['prepare']>>) {
    // Reserva atômica, igual ao informe diário: duas versões da API no ar (deploy) não mandam em dobro.
    const created = await this.prisma.profitMenuSend.createMany({ data: key, skipDuplicates: true });
    const claimed = created.count > 0 || (await this.prisma.profitMenuSend.updateMany({
      where: { ...key, status: 'FAILED', attempts: { lt: DAILY_REPORT_MAX_ATTEMPTS } },
      data: { status: 'PENDING', attempts: { increment: 1 }, error: null },
    })).count > 0;
    if (!claimed) return 0;
    const where = { tenantId_date_phone_item: key };
    try {
      await this.send(instance, key.phone, msg.image, msg.caption, msg.text, 'gerente-de-lucro');
      await this.prisma.profitMenuSend.update({ where, data: { status: 'SENT', sentAt: new Date() } });
      return 1;
    } catch (e) {
      const status = sendOutcome(e);
      await this.prisma.profitMenuSend.update({ where, data: { status, error: status === 'FAILED' ? 'Recusado pelo servidor de WhatsApp.' : 'Sem confirmação do servidor de WhatsApp.' } });
      this.log.warn(`Resumo ${key.item} do dia para ${maskPhone(key.phone)}: ${status}.`);
      return 0;
    }
  }
}
