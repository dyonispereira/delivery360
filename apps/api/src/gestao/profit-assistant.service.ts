import { Injectable, Logger } from '@nestjs/common';
import Anthropic from '@anthropic-ai/sdk';
import {
  ALL_SECTIONS,
  CHANNEL_LABELS,
  INTENT_SECTIONS,
  PROFIT_AI_DAILY_LIMIT,
  SALES_CHANNELS,
  PROFIT_HELP,
  profitAiCostMicros,
  profitAnswer,
  profitFactsText,
  profitIntent,
  previousProfitPeriod,
  profitPeriod,
  topicOf,
  type ProfitFacts,
  type ProfitIntent,
  type ProfitPeriod,
  type ProfitSection,
  type SectionIntent,
} from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { localDate } from './chart';
import { brtRange } from './indicators';
import { GestaoService } from './gestao.service';
import { ProfitSectionsService } from './profit-sections.service';

/** Modelo mais barato da Anthropic (US$ 0,10 / 0,50 por milhão de tokens). */
export const PROFIT_AI_MODEL = 'claude-haiku-5-5';

const SYSTEM = [
  'Você é o gerente de lucro de um restaurante, falando com o dono pelo WhatsApp.',
  'Responda em português do Brasil simples, em até 6 linhas curtas, no formato do WhatsApp (*negrito* com um asterisco).',
  'Use só os números do resumo enviado. Não invente números nem faça contas novas além de comparar os que estão lá.',
  'O resumo traz vendas por dia, dia da semana e hora, origem, pagamentos, produtos, estoque, perdas, clientes, entregas, contas, DRE, cancelados, descontos e avaliações: procure a resposta nele antes de dizer que não tem.',
  'Se o dado for zero ou vazio, diga que não há registro no período. Se estiver em "Falta cadastrar", diga o que o dono precisa cadastrar.',
  'Se mesmo assim não tiver, diga em uma linha e sugira só perguntas desta lista: "análise geral", "vendas por dia", "estoque", "contas a pagar", "clientes", "lucro líquido".',
  'Lucro dos pratos = venda menos custo da ficha técnica e taxas; não inclui aluguel, salários e outras despesas fixas (essas estão na DRE).',
].join(' ');

export type ProfitSource = 'WHATSAPP' | 'PAINEL';

export interface ProfitReply {
  answer: string;
  usedAi: boolean;
  /** Perguntas livres com IA que ainda cabem hoje. */
  aiLeft: number;
}

/** Cliente da IA (trocado nos testes). */
export type ProfitAi = (system: string, user: string) => Promise<{ text: string; inputTokens: number; outputTokens: number } | null>;

@Injectable()
export class ProfitAssistantService {
  private readonly log = new Logger('GerenteLucro');
  /** Os testes trocam para não chamar a API de verdade. */
  ai: ProfitAi | null = process.env.ANTHROPIC_API_KEY ? anthropicAi() : null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly gestao: GestaoService,
    private readonly sections: ProfitSectionsService,
  ) {}

  /**
   * Números do período, calculados no código pela mesma regra da tela Margem dos produtos:
   * pedidos concluídos, venda − custo da ficha técnica − taxas variáveis (imposto, cartão e comissão do app).
   */
  async facts(tenantId: string, period: ProfitPeriod, sections: ProfitSection[] = []): Promise<ProfitFacts> {
    const { start, end } = brtRange(period.from, period.to);
    const [margin, counts, store, extra] = await Promise.all([
      this.gestao.productsMargin(tenantId, period.from, period.to),
      this.prisma.order.groupBy({ by: ['channel'], where: { tenantId, status: 'COMPLETED', createdAt: { gte: start, lt: end } }, _count: { _all: true } }),
      this.prisma.store.findUnique({ where: { tenantId }, select: { displayName: true } }),
      this.sections.load(tenantId, period, sections),
    ]);
    const channels = await Promise.all(
      SALES_CHANNELS.filter((c) => counts.some((x) => x.channel === c)).map(async (channel) => {
        const m = await this.gestao.productsMargin(tenantId, period.from, period.to, channel);
        const orders = counts.find((x) => x.channel === channel)?._count._all ?? 0;
        return { label: CHANNEL_LABELS[channel], orders, revenueCents: m.total.revenueCents, resultCents: m.total.profitCents };
      }),
    );
    if (sections.includes('previous')) extra.previous = await this.previous(tenantId, period);
    return {
      ...extra,
      store: store?.displayName ?? 'Loja',
      period,
      orders: counts.reduce((t, c) => t + c._count._all, 0),
      revenueCents: margin.total.revenueCents,
      profitCents: margin.total.profitCents,
      marginPct: margin.total.resultPct,
      channels,
      products: margin.rows.map((r) => ({ name: r.name, quantity: r.quantity, revenueCents: r.revenueCents, costCents: r.cmvCents, profitCents: r.profitCents, resultPct: r.resultPct })),
      missingCost: margin.missingCost.length,
    };
  }

  /** Vendas e lucro do período anterior, pela mesma conta. */
  private async previous(tenantId: string, period: ProfitPeriod) {
    const p = previousProfitPeriod(period);
    const { start, end } = brtRange(p.from, p.to);
    const [margin, orders] = await Promise.all([
      this.gestao.productsMargin(tenantId, p.from, p.to),
      this.prisma.order.count({ where: { tenantId, status: 'COMPLETED', createdAt: { gte: start, lt: end } } }),
    ]);
    return { label: p.label, orders, revenueCents: margin.total.revenueCents, profitCents: margin.total.profitCents };
  }

  private startOfDay() {
    return new Date(`${localDate(new Date())}T03:00:00Z`);
  }

  async aiLeft(tenantId: string) {
    const used = await this.prisma.profitAssistantQuestion.count({ where: { tenantId, usedAi: true, source: { notIn: ['ROBO', 'ROBO_AUDIO'] }, createdAt: { gte: this.startOfDay() } } });
    return Math.max(0, PROFIT_AI_DAILY_LIMIT - used);
  }

  /** Responde a pergunta do dono. Pergunta comum = resposta pronta; livre = IA (se ligada e dentro do limite do dia). */
  async ask(tenantId: string, rawQuestion: string, source: ProfitSource): Promise<ProfitReply> {
    return (await this.respond(tenantId, rawQuestion, source)).reply;
  }

  /** Números de uma opção do menu (sempre com resposta pronta), sem registrar como pergunta do dono. */
  async ready(tenantId: string, question: string) {
    const intent = profitIntent(question) as Exclude<ProfitIntent, 'ajuda'>;
    const facts = await this.facts(tenantId, profitPeriod(question, localDate(new Date()), intent), INTENT_SECTIONS[intent as SectionIntent]);
    return { facts, intent };
  }

  /** Igual ao `ask`, com os números da resposta pronta (`ready`) para virar imagem no WhatsApp. */
  async respond(tenantId: string, rawQuestion: string, source: ProfitSource): Promise<{ reply: ProfitReply; intent: ProfitIntent | null; ready?: { facts: ProfitFacts; intent: Exclude<ProfitIntent, 'ajuda'> } }> {
    const question = rawQuestion.trim().slice(0, 500);
    const intent = profitIntent(question);
    const period = profitPeriod(question, localDate(new Date()), intent);
    let left = await this.aiLeft(tenantId);
    let answer: string;
    let card: { facts: ProfitFacts; intent: Exclude<ProfitIntent, 'ajuda'> } | undefined;
    let usage = { usedAi: false, inputTokens: 0, outputTokens: 0 };

    if (intent === 'ajuda') answer = PROFIT_HELP;
    else {
      // Resposta pronta: busca só o assunto. Pergunta livre: a IA recebe todos os assuntos já calculados.
      const useAi = !intent && !!this.ai && left > 0;
      // Sem IA (desligada, no limite ou fora do ar), responde pelo assunto citado na pergunta.
      const ready: ProfitIntent = intent ?? topicOf(question) ?? 'resumo';
      const facts = await this.facts(tenantId, period, useAi ? ALL_SECTIONS : INTENT_SECTIONS[ready as SectionIntent]);
      if (intent) {
        answer = profitAnswer(facts, intent);
        card = { facts, intent };
      } else {
        const r = useAi
          ? await this.ai!(SYSTEM, `Resumo calculado pelo sistema:\n${profitFactsText(facts)}\n\nPergunta do dono: ${question}`).catch((e: unknown) => {
              this.log.warn(`IA indisponível: ${e instanceof Error ? e.message : String(e)}`);
              return null;
            })
          : null;
        if (r?.text) {
          answer = r.text;
          usage = { usedAi: true, inputTokens: r.inputTokens, outputTokens: r.outputTokens };
          left -= 1;
        } else {
          const why = this.ai && !useAi ? '_Limite de perguntas livres de hoje atingido. Amanhã libera de novo._' : '';
          answer = [profitAnswer(facts, ready), why, PROFIT_HELP].filter(Boolean).join('\n\n');
        }
      }
    }

    await this.prisma.profitAssistantQuestion.create({
      data: { tenantId, source, question: question || '-', answer, ...usage, costMicros: profitAiCostMicros(usage.inputTokens, usage.outputTokens) },
    });
    return { reply: { answer, usedAi: usage.usedAi, aiLeft: left }, intent, ready: card };
  }

  /** Gasto de IA da loja no mês (Brasília). */
  async usage(tenantId: string) {
    const today = localDate(new Date());
    const rows = await this.prisma.profitAssistantQuestion.findMany({
      where: { tenantId, source: { notIn: ['ROBO', 'ROBO_AUDIO'] }, createdAt: { gte: new Date(`${today.slice(0, 8)}01T03:00:00Z`) } },
      select: { usedAi: true, costMicros: true },
    });
    return {
      questions: rows.length,
      aiQuestions: rows.filter((r) => r.usedAi).length,
      costMicros: rows.reduce((t, r) => t + r.costMicros, 0),
      aiLeftToday: await this.aiLeft(tenantId),
      aiEnabled: !!this.ai,
    };
  }
}

/** Chamada à API da Anthropic com o mínimo: sem raciocínio extra e resposta curta. */
export function anthropicAi(maxTokens = 400): ProfitAi {
  const client = new Anthropic({ timeout: 20_000, maxRetries: 1 });
  return async (system, user) => {
    const msg = await client.messages.create({
      model: PROFIT_AI_MODEL,
      max_tokens: maxTokens,
      thinking: { type: 'disabled' },
      system,
      messages: [{ role: 'user', content: user }],
    });
    if (msg.stop_reason === 'refusal') return null;
    const text = msg.content
      .map((b) => (b.type === 'text' ? b.text : ''))
      .join('')
      .trim();
    return { text, inputTokens: msg.usage.input_tokens, outputTokens: msg.usage.output_tokens };
  };
}
