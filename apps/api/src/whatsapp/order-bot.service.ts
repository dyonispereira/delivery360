import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  AUDIO_PROBLEM_REPLY,
  ORDER_BOT_AI_DAILY_LIMIT,
  ORDER_BOT_AUDIO_DAILY_LIMIT,
  ORDER_BOT_AUDIO_MAX_BYTES,
  ORDER_BOT_AUDIO_MAX_SECONDS,
  ORDER_BOT_DRAFT_MINUTES,
  ORDER_BOT_PAUSE_MINUTES,
  PAYMENT_METHOD_LABELS,
  activePromoPrice,
  audioCostMicros,
  audioPrompt,
  botFactsText,
  botIntent,
  botReply,
  heardLine,
  maskBotNumbers,
  pickSuggestion,
  profitAiCostMicros,
  spokenText,
  storeTimezone,
  unitCost,
  type AudioProblem,
  type BotDraft,
  type BotFacts,
  type CostItem,
} from '@delivery360/shared';
import { openState } from '../cardapio/opening-hours';
import { localDate } from '../gestao/chart';
import { anthropicAi, type ProfitAi } from '../gestao/profit-assistant.service';
import { CommissionBillingService } from '../comissao/commission-billing.service';
import { FreePlanService } from '../comissao/free-plan.service';
import { PrismaService } from '../prisma/prisma.service';
import { groqTranscriber, type Transcriber } from './audio-transcriber';
import { OrderBotCheckoutService } from './order-bot-checkout.service';
import type { AudioFile } from './whatsapp.provider';

const SYSTEM = [
  'Você é o atendente automático de um restaurante no WhatsApp. Responda o cliente em português do Brasil simples e simpático,',
  'em até 4 linhas curtas, formato do WhatsApp (*negrito* com um asterisco).',
  'Use só as informações da loja enviadas. Não invente pratos, preços, promoções, prazos nem taxas.',
  'Para pedir, mande sempre o link do cardápio (lá o cliente escolhe, vê a taxa e paga no Pix).',
  'Se fizer sentido, ofereça a sugestão da casa com o link dela. Se não souber, diga que a equipe responde em instantes.',
  'Nunca peça dados de cartão, senha ou documento.',
].join(' ');

/** `replies` = mensagens na ordem em que saem (o código do Pix vai sozinho para o cliente copiar). */
export type BotOutcome = { replies: string[]; usedAi: boolean; paused: boolean } | null;

/** Robô de pedidos no WhatsApp da loja . O webhook da Evolution chama `answer` e `humanReplied`. */
@Injectable()
export class OrderBotService {
  private readonly log = new Logger('RoboPedidos');
  /** Os testes trocam para não chamar a API de verdade. */
  ai: ProfitAi | null = process.env.ANTHROPIC_API_KEY ? anthropicAi(400) : null;
  /** Ouve o áudio do cliente. null = sem chave: o robô pede para escrever. */
  transcriber: Transcriber | null = process.env.GROQ_API_KEY?.trim() ? groqTranscriber(process.env.GROQ_API_KEY.trim()) : null;

  /** Uma mensagem por vez em cada conversa: o cliente que manda duas seguidas não perde item. */
  private readonly queue = new Map<string, Promise<unknown>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly checkout: OrderBotCheckoutService,
    private readonly freePlan: FreePlanService,
    private readonly billing: CommissionBillingService,
  ) {}

  /** Alguém da loja escreveu na conversa: o robô fica quieto nela por um tempo. */
  async humanReplied(tenantId: string, phone: string, now = new Date()) {
    const pausedUntil = new Date(now.getTime() + ORDER_BOT_PAUSE_MINUTES * 60_000);
    await this.prisma.whatsappBotChat.upsert({ where: { tenantId_phone: { tenantId, phone } }, create: { tenantId, phone, pausedUntil }, update: { pausedUntil, draft: Prisma.DbNull, draftAt: null } });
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
    const open = hours.open && !store.digitalMenuPaused && !(await this.freePlan.isBlocked(tenantId)) && !(await this.billing.isBlocked(tenantId));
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

  /** IA com limite por loja e dia. Registra só o gasto (a mensagem do cliente não fica guardada). null = sem resposta. */
  private async ask(tenantId: string, system: string, user: string): Promise<string | null> {
    if (!this.ai || (await this.aiLeft(tenantId)) <= 0) return null;
    const r = await this.ai(system, user).catch((e: unknown) => {
      this.log.warn(`IA indisponível: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    });
    if (!r) return null;
    await this.prisma.profitAssistantQuestion.create({
      data: { tenantId, source: 'ROBO', question: '-', answer: '-', usedAi: true, inputTokens: r.inputTokens, outputTokens: r.outputTokens, costMicros: profitAiCostMicros(r.inputTokens, r.outputTokens) },
    });
    return r.text || null;
  }

  /** Monta a resposta: pedido na conversa (se a loja ligou), resposta pronta ou IA. Não mexe no estado da conversa. */
  private async compose(tenantId: string, phone: string | null, rawText: string, menuUrl: string, draft: BotDraft | null, now: Date) {
    const text = rawText.trim().slice(0, 1000);
    const intent = botIntent(text);
    const f = await this.facts(tenantId, menuUrl, now);
    let usedAi = false;
    const ask = async (system: string, user: string) => {
      const answer = await this.ask(tenantId, system, user);
      usedAi ||= !!answer;
      return answer;
    };
    const store = await this.prisma.store.findUniqueOrThrow({ where: { tenantId }, select: { slug: true, orderBotCheckout: true } });
    if (store.orderBotCheckout && intent !== 'humano') {
      const out = await this.checkout.handle({ tenantId, slug: store.slug, phone, text, facts: f, draft, ask });
      if (out) return { ...out, usedAi, intent };
    }
    if (intent) return { replies: [botReply(f, intent)], draft: null, usedAi, intent };
    const answer = await ask(SYSTEM, `Informações da loja:\n${botFactsText(f)}\n\nMensagem do cliente: ${maskBotNumbers(text)}`);
    const canned = this.ai && (await this.aiLeft(tenantId)) > 0 ? botReply(f, 'cardapio') : `${botReply(f, 'cardapio')}\nSe preferir, alguém da equipe responde por aqui em instantes.`;
    return { replies: [answer ?? canned], draft: null, usedAi, intent };
  }

  /** Resposta para a mensagem do cliente, ou null quando o robô deve ficar quieto (conversa pausada). */
  answer(tenantId: string, phone: string, rawText: string, menuUrl: string, now = new Date()): Promise<BotOutcome> {
    return this.inOrder(`${tenantId}:${phone}`, () => this.reply(tenantId, phone, phone, rawText, menuUrl, now));
  }

  /**
   * Áudio do cliente: vira texto e segue como mensagem escrita. A transcrição fica na mesma fila da conversa,
   * para "e uma coca" escrito logo depois não passar na frente. O áudio não é guardado.
   */
  answerAudio(tenantId: string, phone: string, seconds: number, load: () => Promise<AudioFile>, menuUrl: string, now = new Date()): Promise<BotOutcome> {
    return this.inOrder(`${tenantId}:${phone}`, async () => {
      const where = { tenantId_phone: { tenantId, phone } };
      const chat = await this.prisma.whatsappBotChat.findUnique({ where });
      // Conversa com a equipe: não gasta transcrição nem responde.
      if (chat?.pausedUntil && chat.pausedUntil > now) return null;
      const heard = await this.listen(tenantId, seconds, load);
      if ('problem' in heard) {
        const lastBotAt = new Date();
        await this.prisma.whatsappBotChat.upsert({ where, create: { tenantId, phone, lastBotAt }, update: { lastBotAt } });
        return { replies: [AUDIO_PROBLEM_REPLY[heard.problem]], usedAi: false, paused: false };
      }
      const out = await this.reply(tenantId, phone, phone, heard.text, menuUrl, now);
      return out && { ...out, replies: withHeard(out.replies, heard.text) };
    });
  }

  /** Teste no painel com o microfone: mesmo caminho do áudio do cliente, sem mandar nada nem criar pedido. */
  async previewAudio(tenantId: string, userId: string, file: AudioFile, menuUrl: string, restart = false) {
    const heard = await this.listen(tenantId, 0, async () => file);
    if ('problem' in heard) return { heard: null, replies: [AUDIO_PROBLEM_REPLY[heard.problem]], usedAi: false };
    const out = await this.preview(tenantId, userId, heard.text, menuUrl, restart);
    return { heard: heard.text, ...out, replies: withHeard(out.replies, heard.text) };
  }

  private async audioLeft(tenantId: string) {
    const used = await this.prisma.profitAssistantQuestion.count({
      where: { tenantId, source: 'ROBO_AUDIO', createdAt: { gte: new Date(`${localDate(new Date())}T03:00:00Z`) } },
    });
    return Math.max(0, ORDER_BOT_AUDIO_DAILY_LIMIT - used);
  }

  /** Baixa e transcreve, com limite de duração e por dia. Registra só o gasto. */
  private async listen(tenantId: string, seconds: number, load: () => Promise<AudioFile>): Promise<{ text: string } | { problem: AudioProblem }> {
    if (seconds > ORDER_BOT_AUDIO_MAX_SECONDS) return { problem: 'LONG' };
    if (!this.transcriber || (await this.audioLeft(tenantId)) <= 0) return { problem: 'UNAVAILABLE' };
    try {
      const file = await load();
      if (file.data.length > ORDER_BOT_AUDIO_MAX_BYTES) return { problem: 'LONG' };
      const products = await this.prisma.product.findMany({ where: { tenantId, active: true, available: true }, select: { name: true }, orderBy: { position: 'asc' }, take: 60 });
      const r = await this.transcriber(file, audioPrompt(products.map((p) => p.name)));
      await this.prisma.profitAssistantQuestion.create({ data: { tenantId, source: 'ROBO_AUDIO', question: '-', answer: '-', usedAi: true, costMicros: audioCostMicros(r.seconds) } });
      const text = spokenText(r.segments);
      return text ? { text } : { problem: 'UNCLEAR' };
    } catch (e) {
      this.log.warn(`Áudio não transcrito: ${e instanceof Error ? e.message : String(e)}`);
      return { problem: 'UNAVAILABLE' };
    }
  }

  /** Teste no painel: o dono escreve como se fosse o cliente. Guarda a conversa de teste, sem criar pedido nem cobrança. */
  async preview(tenantId: string, userId: string, text: string, menuUrl: string, restart = false) {
    const key = `teste:${userId}`;
    if (restart) await this.prisma.whatsappBotChat.deleteMany({ where: { tenantId, phone: key } });
    const out = await this.inOrder(`${tenantId}:${key}`, () => this.reply(tenantId, key, null, text, menuUrl, new Date()));
    return { replies: out?.replies ?? [], usedAi: !!out?.usedAi };
  }

  private async inOrder<T>(key: string, work: () => Promise<T>): Promise<T> {
    const run = (this.queue.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
    this.queue.set(key, run);
    try {
      return await run;
    } finally {
      if (this.queue.get(key) === run) this.queue.delete(key);
    }
  }

  /** `phone` null = teste do painel. */
  private async reply(tenantId: string, key: string, phone: string | null, rawText: string, menuUrl: string, now: Date): Promise<BotOutcome> {
    const oldest = new Date(now.getTime() - ORDER_BOT_DRAFT_MINUTES * 60_000);
    // Pedidos esquecidos da loja somem (guardam nome, endereço e CPF até fechar).
    await this.prisma.whatsappBotChat.updateMany({ where: { tenantId, draftAt: { lt: oldest } }, data: { draft: Prisma.DbNull, draftAt: null } });
    const chat = await this.prisma.whatsappBotChat.findUnique({ where: { tenantId_phone: { tenantId, phone: key } } });
    if (phone && chat?.pausedUntil && chat.pausedUntil > now) return null;
    const { replies, draft, usedAi, intent } = await this.compose(tenantId, phone, rawText, menuUrl, (chat?.draft as unknown as BotDraft | null) ?? null, now);
    if (!replies.length) return null;
    const paused = !!phone && intent === 'humano';
    const data = {
      // Hora do fim: gerar o Pix leva alguns segundos e a própria mensagem do robô não pode parecer da equipe.
      lastBotAt: new Date(Math.max(now.getTime(), Date.now())),
      draft: draft ? (draft as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
      draftAt: draft ? now : null,
      ...(paused && { pausedUntil: new Date(now.getTime() + ORDER_BOT_PAUSE_MINUTES * 60_000) }),
    };
    await this.prisma.whatsappBotChat.upsert({ where: { tenantId_phone: { tenantId, phone: key } }, create: { tenantId, phone: key, ...data }, update: data });
    return { replies, usedAi, paused };
  }

  async usage(tenantId: string) {
    const today = localDate(new Date());
    const rows = await this.prisma.profitAssistantQuestion.findMany({
      where: { tenantId, source: { in: ['ROBO', 'ROBO_AUDIO'] }, createdAt: { gte: new Date(`${today.slice(0, 8)}01T03:00:00Z`) } },
      select: { costMicros: true, source: true },
    });
    return {
      aiReplies: rows.filter((r) => r.source === 'ROBO').length,
      costMicros: rows.reduce((t, r) => t + r.costMicros, 0),
      aiLeftToday: await this.aiLeft(tenantId),
      aiEnabled: !!this.ai,
      audioLeftToday: await this.audioLeft(tenantId),
      audioEnabled: !!this.transcriber,
    };
  }
}

/** Mostra o que o robô ouviu antes da primeira resposta. */
function withHeard(replies: string[], text: string) {
  return replies.map((r, i) => (i ? r : `${heardLine(text)}\n\n${r}`));
}
