import { Injectable, Logger } from '@nestjs/common';
import {
  ORDER_BOT_AI_DAILY_LIMIT,
  ORDER_BOT_PAUSE_MINUTES,
  PAYMENT_METHOD_LABELS,
  activePromoPrice,
  botFactsText,
  botIntent,
  botReply,
  pickSuggestion,
  profitAiCostMicros,
  storeTimezone,
  unitCost,
  type BotFacts,
  type CostItem,
} from '@delivery360/shared';
import { openState } from '../cardapio/opening-hours';
import { localDate } from '../gestao/chart';
import { anthropicAi, type ProfitAi } from '../gestao/profit-assistant.service';
import { PrismaService } from '../prisma/prisma.service';

const SYSTEM = [
  'Você é o atendente automático de um restaurante no WhatsApp. Responda o cliente em português do Brasil simples e simpático,',
  'em até 4 linhas curtas, formato do WhatsApp (*negrito* com um asterisco).',
  'Use só as informações da loja enviadas. Não invente pratos, preços, promoções, prazos nem taxas.',
  'Para pedir, mande sempre o link do cardápio (lá o cliente escolhe, vê a taxa e paga no Pix).',
  'Se fizer sentido, ofereça a sugestão da casa com o link dela. Se não souber, diga que a equipe responde em instantes.',
  'Nunca peça dados de cartão, senha ou documento.',
].join(' ');

export type BotOutcome = { reply: string; usedAi: boolean; paused: boolean } | null;

/** Robô de pedidos no WhatsApp da loja (versão 1). O webhook da Evolution chama `answer` e `humanReplied`. */
@Injectable()
export class OrderBotService {
  private readonly log = new Logger('RoboPedidos');
  /** Os testes trocam para não chamar a API de verdade. */
  ai: ProfitAi | null = process.env.ANTHROPIC_API_KEY ? anthropicAi(300) : null;

  constructor(private readonly prisma: PrismaService) {}

  /** Alguém da loja escreveu na conversa: o robô fica quieto nela por um tempo. */
  async humanReplied(tenantId: string, phone: string, now = new Date()) {
    const pausedUntil = new Date(now.getTime() + ORDER_BOT_PAUSE_MINUTES * 60_000);
    await this.prisma.whatsappBotChat.upsert({ where: { tenantId_phone: { tenantId, phone } }, create: { tenantId, phone, pausedUntil }, update: { pausedUntil } });
  }

  async facts(tenantId: string, menuUrl: string, now = new Date()): Promise<BotFacts> {
    const store = await this.prisma.store.findUniqueOrThrow({ where: { tenantId } });
    const products = await this.prisma.product.findMany({
      where: { tenantId, active: true, available: true },
      select: { id: true, name: true, priceCents: true, promoPriceCents: true, promoStartsAt: true, promoEndsAt: true, costItems: true },
      orderBy: { position: 'asc' },
      take: 200,
    });
    // Preço de hoje (com a promoção ativa), o mesmo que o cliente vê no cardápio.
    const priced = products.map((p) => ({ ...p, priceCents: activePromoPrice(p, now) ?? p.priceCents }));
    const tz = storeTimezone(store);
    const hhmm = (iso: string) => new Intl.DateTimeFormat('pt-BR', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
    const day = (iso: string) => {
      const d = localDate(new Date(iso), tz);
      return d === localDate(now, tz) ? 'hoje' : new Intl.DateTimeFormat('pt-BR', { timeZone: tz, weekday: 'long' }).format(new Date(iso));
    };
    const hours = openState(store, now);
    const open = hours.open && !store.digitalMenuPaused;
    const hoursNote = hours.open && hours.closesAt ? `fecha às ${hhmm(hours.closesAt)}` : !hours.open && hours.opensAt ? `abre ${day(hours.opensAt)} às ${hhmm(hours.opensAt)}` : '';
    return {
      store: store.displayName,
      menuUrl,
      open,
      hoursNote,
      acceptsDelivery: store.acceptsDelivery,
      acceptsPickup: store.acceptsPickup,
      estimatedMinutes: store.estimatedMinutes,
      minOrderCents: store.minOrderCents,
      payments: store.paymentMethods.filter((m) => m !== 'FIADO' && m !== 'APP_ONLINE').map((m) => PAYMENT_METHOD_LABELS[m]),
      address: store.storeLat != null && store.storeLng != null ? `Localização: https://maps.google.com/?q=${store.storeLat},${store.storeLng}` : null,
      suggestion: pickSuggestion(
        priced.map((p) => ({ id: p.id, name: p.name, priceCents: p.priceCents, costCents: unitCost(Array.isArray(p.costItems) ? (p.costItems as unknown as CostItem[]) : []) })),
      ),
      highlights: priced.slice(0, 12).map((p) => ({ name: p.name, priceCents: p.priceCents })),
    };
  }

  private async aiLeft(tenantId: string) {
    const used = await this.prisma.profitAssistantQuestion.count({
      where: { tenantId, source: 'ROBO', usedAi: true, createdAt: { gte: new Date(`${localDate(new Date())}T03:00:00Z`) } },
    });
    return Math.max(0, ORDER_BOT_AI_DAILY_LIMIT - used);
  }

  /** Monta a resposta (pronta ou pela IA) e registra o gasto da IA. Não mexe no estado da conversa. */
  private async compose(tenantId: string, rawText: string, menuUrl: string, now: Date) {
    const text = rawText.trim().slice(0, 500);
    const intent = botIntent(text);
    const f = await this.facts(tenantId, menuUrl, now);
    let reply: string;
    let usage = { usedAi: false, inputTokens: 0, outputTokens: 0 };
    if (intent) reply = botReply(f, intent);
    else if (this.ai && (await this.aiLeft(tenantId)) > 0) {
      const r = await this.ai(SYSTEM, `Informações da loja:\n${botFactsText(f)}\n\nMensagem do cliente: ${text}`).catch((e: unknown) => {
        this.log.warn(`IA indisponível: ${e instanceof Error ? e.message : String(e)}`);
        return null;
      });
      if (r?.text) {
        reply = r.text;
        usage = { usedAi: true, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
      } else reply = botReply(f, 'cardapio');
    } else reply = `${botReply(f, 'cardapio')}\nSe preferir, alguém da equipe responde por aqui em instantes.`;
    // Registra só o gasto (a mensagem do cliente não fica guardada).
    if (usage.usedAi)
      await this.prisma.profitAssistantQuestion.create({
        data: { tenantId, source: 'ROBO', question: '-', answer: '-', ...usage, costMicros: profitAiCostMicros(usage.inputTokens, usage.outputTokens) },
      });
    return { reply, usedAi: usage.usedAi, intent };
  }

  /** Resposta para a mensagem do cliente, ou null quando o robô deve ficar quieto (conversa pausada). */
  async answer(tenantId: string, phone: string, rawText: string, menuUrl: string, now = new Date()): Promise<BotOutcome> {
    const chat = await this.prisma.whatsappBotChat.findUnique({ where: { tenantId_phone: { tenantId, phone } } });
    if (chat?.pausedUntil && chat.pausedUntil > now) return null;
    const { reply, usedAi, intent } = await this.compose(tenantId, rawText, menuUrl, now);
    const paused = intent === 'humano';
    const pausedUntil = paused ? new Date(now.getTime() + ORDER_BOT_PAUSE_MINUTES * 60_000) : undefined;
    await this.prisma.whatsappBotChat.upsert({
      where: { tenantId_phone: { tenantId, phone } },
      create: { tenantId, phone, lastBotAt: now, pausedUntil },
      update: { lastBotAt: now, ...(pausedUntil && { pausedUntil }) },
    });
    return { reply, usedAi, paused };
  }

  /** Teste no painel: o dono escreve como se fosse o cliente e vê a resposta (sem conversa de verdade). */
  async preview(tenantId: string, text: string, menuUrl: string) {
    const { reply, usedAi } = await this.compose(tenantId, text, menuUrl, new Date());
    return { reply, usedAi };
  }

  async usage(tenantId: string) {
    const today = localDate(new Date());
    const rows = await this.prisma.profitAssistantQuestion.findMany({
      where: { tenantId, source: 'ROBO', createdAt: { gte: new Date(`${today.slice(0, 8)}01T03:00:00Z`) } },
      select: { costMicros: true },
    });
    return { aiReplies: rows.length, costMicros: rows.reduce((t, r) => t + r.costMicros, 0), aiLeftToday: await this.aiLeft(tenantId), aiEnabled: !!this.ai };
  }
}
