import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  ORDER_BOT_MAX_OPEN_PIX,
  addBotItem,
  askedBotProducts,
  botAddressText,
  botCartLines,
  botIntent,
  botItemFor,
  botItemTotal,
  botNumbered,
  botPlain,
  botReply,
  emptyBotAddress,
  formatBRL,
  isBotCancel,
  isBotDone,
  isBotNo,
  isBareQuantity, isBotYes,
  looksLikeBotOrder,
  maskBotNumbers,
  matchBotZones,
  missingBotGroup,
  newBotDraft,
  parseBotAddress,
  parseBotName,
  parseBotOrder,
  parseSharedLocation,
  pickBotOptions,
  readBotAi,
  removeBotItem,
  type BotAddress,
  type BotDraft,
  type BotFacts,
  type BotMenuProduct,
  type BotParsedItem,
} from '@delivery360/shared';
import { customerSecret, customerToken } from '../cardapio/customer-session';
import { normalizeDocument } from '../cardapio/document';
import { normalizePhone } from '../cardapio/order-pricing';
import { OrdersService } from '../cardapio/orders.service';
import { followShortLink } from '../cardapio/shared-location.service';
import { PrismaService } from '../prisma/prisma.service';
import { publicWebUrl } from './order-messages';

/** Chamada à IA já com o limite do dia conferido e o gasto registrado. null = sem IA agora. */
export type BotAsk = (system: string, user: string) => Promise<string | null>;

export interface CheckoutInput {
  tenantId: string;
  slug: string;
  /** Número do WhatsApp (55DDD...). null = teste do painel: não cria pedido nem cobrança. */
  phone: string | null;
  text: string;
  facts: BotFacts;
  draft: BotDraft | null;
  ask: BotAsk;
}
export interface CheckoutOutput {
  replies: string[];
  draft: BotDraft | null;
}

const AI_MENU_LIMIT = 150;
const LIST_LIMIT = 30;
/** Produtos mostrados numa lista. Os outros o cliente pede pelo nome. */
const SHOW_LIMIT = 12;
const HOUR_MS = 3_600_000;

const AI_SYSTEM = [
  'Você ajuda o atendente automático de um restaurante no WhatsApp a entender o cliente.',
  'Responda só com um JSON, sem mais nada:',
  '{"itens":[{"n":1,"q":2,"extras":["bacon"],"obs":"sem cebola"}],"tipo":"entrega","nao_achei":["..."],"resposta":""}.',
  '"itens": só o que o cliente pediu agora, com "n" igual ao número da lista do cardápio e "q" a quantidade; "extras" são tamanho, sabor ou adicionais citados; "obs" são pedidos como "sem cebola".',
  'Pizza meio a meio vai em "nao_achei". Corrija erros de digitação. Se houver mais de um produto possível, não escolha: ponha em "nao_achei". O que não está na lista também vai em "nao_achei".',
  '"tipo": "entrega", "retirada" ou "". Pergunta não é pedido: deixe "itens" vazio e responda em "resposta", em português simples, até 4 linhas curtas, só com as informações enviadas.',
  'Não invente pratos, preços, promoções, prazos nem taxas. Se não souber, diga que a equipe responde em instantes. Nunca peça cartão, senha ou documento.',
].join(' ');

type PublicMenu = Awaited<ReturnType<OrdersService['getPublicMenu']>>;

/** O que falta para fechar o pedido, na ordem em que o robô pergunta. */
type Step = 'QUAL' | 'OPCAO' | 'MAIS' | 'TIPO' | 'SALVO' | 'BAIRRO_LISTA' | 'ENDERECO' | 'NUMERO' | 'BAIRRO' | 'LOCAL' | 'NOME' | 'CPF' | 'CONFIRMAR';

/** Robô de pedidos: monta o pedido na conversa e gera o Pix pelo mesmo caminho do cardápio digital. */
@Injectable()
export class OrderBotCheckoutService {
  private readonly log = new Logger('RoboPedidos');

  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrdersService,
  ) {}

  /** null = a mensagem não é sobre montar pedido: valem as respostas prontas de sempre. */
  async handle(input: CheckoutInput): Promise<CheckoutOutput | null> {
    const { text, facts } = input;
    const location = parseSharedLocation(text);
    if (!input.draft) {
      // Localização solta, sem pedido em andamento: o robô não tem o que fazer com ela.
      if (location.kind === 'POINT') return { replies: [], draft: null };
      const status = await this.aboutLastOrder(input);
      if (status) return { replies: [status], draft: null };
    }
    const menu = await this.orders.getPublicMenu(input.slug);
    const s = menu.store;
    if (!s.isOpen || s.digitalMenuPaused || !s.paymentMethods.includes('PIX') || (!s.acceptsDelivery && !s.acceptsPickup)) {
      return input.draft ? { replies: [`Agora não consigo fechar pedidos por aqui. ${botReply(facts, 'cardapio')}`], draft: null } : null;
    }
    const chat = new Conversation(this, input, menu, botMenu(menu));
    return chat.run();
  }

  /** "paguei", "manda o pix de novo", "cadê meu pedido": responde pelo último pedido deste número. */
  private async aboutLastOrder({ tenantId, phone, text }: CheckoutInput): Promise<string | null> {
    const t = botPlain(text);
    if (!phone || /\bfazer\b/.test(t) || !/^(?:s|sim|1)$|\b(?:paguei|ja (?:fiz o )?pix|pix (?:feito|de novo|novamente|pago)|fiz o pix|comprovante|cade (?:o )?meu pedido|meu pedido|status do pedido|codigo do pix|copia e cola)\b/.test(t)) return null;
    const last = await this.prisma.order.findFirst({
      where: { tenantId, customerPhone: phoneOf(phone), createdAt: { gte: new Date(Date.now() - 3 * HOUR_MS) }, type: { in: ['DELIVERY', 'PICKUP'] } },
      orderBy: { createdAt: 'desc' },
      select: { trackingCode: true },
    });
    if (!last) return null;
    const o = await this.orders.getTracking(last.trackingCode);
    const link = trackingLink(o.trackingCode);
    if (o.status === 'AWAITING_PAYMENT') return `O Pix do pedido *#${o.number}* (${formatBRL(o.totalCents)}) ainda não caiu aqui. Assim que cair eu aviso. O código e o QR Code estão neste link:\n${link}`;
    if (o.status === 'CANCELLED') return `O pedido *#${o.number}* está cancelado. Para pedir de novo é só me dizer os itens. Se você já pagou, escreva *atendente*.`;
    return `Seu pedido *#${o.number}* está confirmado ✅ Acompanhe por aqui:\n${link}`;
  }

  /** Nome, CPF e último endereço de quem já pediu. O número do WhatsApp prova que é a própria pessoa. */
  async known(tenantId: string, phone: string | null) {
    if (!phone) return null;
    const number = phoneOf(phone);
    const [customer, last] = await Promise.all([
      this.prisma.customer.findUnique({ where: { tenantId_phone: { tenantId, phone: number } }, select: { name: true, document: true } }),
      this.prisma.order.findFirst({
        where: { tenantId, customerPhone: number, customerVerified: true, type: 'DELIVERY', addressStreet: { not: null }, addressNumber: { not: null } },
        orderBy: { createdAt: 'desc' },
        select: { addressStreet: true, addressNumber: true, addressComplement: true, addressReference: true, addressCity: true, deliveryZoneId: true, deliveryZoneName: true, destinationLat: true, destinationLng: true },
      }),
    ]);
    const saved: BotAddress | null = last && {
      street: last.addressStreet, number: last.addressNumber, complement: last.addressComplement, reference: last.addressReference,
      neighborhood: last.deliveryZoneName, zoneId: last.deliveryZoneId, city: last.addressCity, lat: last.destinationLat, lng: last.destinationLng,
    };
    return { name: customer?.name ?? null, document: customer?.document ?? null, saved };
  }

  token(tenantId: string, phone: string) {
    return customerToken(tenantId, phoneOf(phone), customerSecret());
  }

  async tooManyOpenPix(tenantId: string, phone: string) {
    const open = await this.prisma.order.count({
      where: { tenantId, customerPhone: phoneOf(phone), status: 'AWAITING_PAYMENT', requestKey: { contains: ':robo-' }, createdAt: { gte: new Date(Date.now() - HOUR_MS) } },
    });
    return open >= ORDER_BOT_MAX_OPEN_PIX;
  }

  /** Ponto do endereço escrito, quando a loja cobra por distância e o mapa está ligado. */
  async locate(slug: string, a: BotAddress): Promise<{ lat: number; lng: number } | { outside: string } | null> {
    try {
      const f = await this.orders.deliveryFee(slug, { street: a.street!, number: a.number!, neighborhood: a.neighborhood ?? undefined, city: a.city ?? undefined, lat: a.lat ?? undefined, lng: a.lng ?? undefined });
      return { lat: f.lat, lng: f.lng };
    } catch (e) {
      if (!(e instanceof BadRequestException)) throw e;
      return /fora da área/i.test(e.message) ? { outside: e.message } : null;
    }
  }

  private body(input: CheckoutInput, d: BotDraft) {
    const a = d.type === 'DELIVERY' ? d.address! : null;
    const items = d.items.map((i) => ({ productId: i.productId, quantity: i.quantity, optionIds: i.optionIds, notes: i.notes ?? undefined }));
    return { type: d.type!, items, address: a, phone: input.phone ? phoneOf(input.phone) : undefined };
  }

  async quote(input: CheckoutInput, d: BotDraft) {
    const { type, items, address, phone } = this.body(input, d);
    // Por distância, o servidor confere o ponto com o endereço escrito: a prévia usa o mesmo ponto do pedido.
    const checked = address && !address.zoneId ? await this.locate(input.slug, address) : null;
    if (checked && 'outside' in checked) throw new BadRequestException(checked.outside);
    const a = address && checked ? { ...address, ...checked } : address;
    return this.orders.quotePublicOrder(
      input.slug,
      { type, items, paymentMethod: 'PIX', phone, zoneId: a?.zoneId ?? undefined, lat: a?.lat ?? undefined, lng: a?.lng ?? undefined, address: a?.city ? { city: a.city } : undefined },
      input.phone ? this.token(input.tenantId, input.phone) : undefined,
    );
  }

  create(input: CheckoutInput & { phone: string }, d: BotDraft) {
    const { type, items, address: a, phone } = this.body(input, d);
    return this.orders.createPublicOrder(input.slug, {
      type,
      items,
      requestKey: d.requestKey,
      paymentMethod: 'PIX',
      customer: { name: d.name!, phone: phone!, document: d.document ?? undefined, token: this.token(input.tenantId, input.phone) },
      address: a
        ? {
            street: a.street!, number: a.number!, complement: a.complement ?? undefined, reference: a.reference ?? undefined, neighborhood: a.neighborhood ?? undefined,
            zoneId: a.zoneId ?? undefined, city: a.city ?? undefined, lat: a.lat ?? undefined, lng: a.lng ?? undefined,
          }
        : undefined,
      utmSource: 'whatsapp',
      utmCampaign: 'robo',
    });
  }

  failed(e: unknown) {
    this.log.error(`Pix pelo robô não saiu: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Celular como fica no cadastro (DDD + 9 dígitos): contas antigas do WhatsApp vêm sem o 9. */
function phoneOf(phone: string): string {
  const d = normalizePhone(phone) ?? phone;
  return d.length === 10 && /^\d{2}[6-9]/.test(d) ? `${d.slice(0, 2)}9${d.slice(2)}` : d;
}

const trackingLink = (code: string) => `${publicWebUrl() ?? 'https://app.restora360.com.br'}/pedido/${code}`;

/** Só o que dá para pedir agora: produto disponível e com opções suficientes nas escolhas obrigatórias. */
function botMenu(menu: PublicMenu): BotMenuProduct[] {
  return menu.categories
    .flatMap((c) => c.products.map((p) => ({ ...p, category: c.name })))
    .filter((p) => p.available)
    .map((p) => ({
      id: p.id,
      name: (p as typeof p & { name: string }).name,
      category: p.category,
      priceCents: p.priceCents,
      optionGroups: p.optionGroups.map((g) => ({ id: g.id, name: g.name, minSelect: g.minSelect, maxSelect: g.maxSelect, options: g.options.filter((o) => o.available).map((o) => ({ id: o.id, name: o.name, priceCents: o.priceCents })) })),
    }))
    .filter((p) => p.optionGroups.every((g) => g.options.length >= g.minSelect));
}

const SIDE = ['cardapio', 'horario', 'entrega', 'pagamento', 'endereco'];

/** Uma mensagem do cliente: lê a resposta da pergunta atual, atualiza o pedido e faz a próxima pergunta. */
class Conversation {
  private d: BotDraft;
  private readonly fresh: boolean;
  /** Recados antes da próxima pergunta ("não achei...", "tirei..."). */
  private notes: string[] = [];

  constructor(
    private readonly svc: OrderBotCheckoutService,
    private readonly input: CheckoutInput,
    private readonly menu: PublicMenu,
    private readonly products: BotMenuProduct[],
  ) {
    this.fresh = !input.draft;
    this.d = input.draft ?? newBotDraft(`robo-${randomUUID()}`);
  }

  private get text() {
    return this.input.text;
  }
  private get zones() {
    return this.menu.zones;
  }

  async run(): Promise<CheckoutOutput | null> {
    if (this.fresh) return this.start();
    if (isBotCancel(this.text)) return { replies: ['Tudo bem, cancelei o pedido que estávamos montando. Quando quiser é só me chamar 😊'], draft: null };
    this.dropUnavailable();

    const step = this.step();
    // Pergunta no meio do pedido ("aceita cartão?"): responde e volta para onde estava.
    const intent = botIntent(this.text);
    if (intent && SIDE.includes(intent) && (this.text.includes('?') || /^(?:qual|quais|quanto|que horas|onde|aceita|voces|vcs|tem)\b/.test(botPlain(this.text)))) {
      this.notes.push(botReply(this.input.facts, intent));
      return this.next();
    }
    if (intent === 'saudacao') {
      this.notes.push('Oi! Vamos continuar seu pedido (ou escreva *cancelar* para começar de novo).');
      return this.next();
    }
    // Mudar de ideia vale em qualquer etapa.
    const t = botPlain(this.text);
    if (/^(?:mudar|trocar|alterar|corrigir) (?:o )?endereco$|^outro endereco$/.test(t) && this.d.type === 'DELIVERY') {
      this.d.address = null;
      this.d.saved = null;
      return this.next();
    }
    if (step !== 'TIPO' && /^(?:mudar|trocar) (?:para|pra) (?:retirada|entrega)$/.test(t)) {
      this.d.type = null;
      this.d.address = null;
      this.readType(t);
      return this.next();
    }
    const wholeOrder = () => {
      const p = parseBotOrder(this.text, this.products);
      return looksLikeBotOrder(this.text) && p.items.length > 0 && !p.missing.length;
    };
    // No endereço, só conta como item o que bate inteiro com o cardápio ("mais um guaraná").
    if (!['QUAL', 'OPCAO'].includes(step) && (step !== 'ENDERECO' || wholeOrder())) {
      const cut = removeBotItem(this.text, this.d.items, this.products);
      if (cut) {
        this.d.items = cut.items;
        this.notes.push(cut.removed ? `Tirei ${cut.removed}.` : 'Não achei esse item no seu pedido.');
        if (!cut.items.length) this.d.itemsDone = false;
        return this.next();
      }
      if (step !== 'MAIS' && looksLikeBotOrder(this.text) && !this.answersStep(step, wholeOrder)) {
        const before = JSON.stringify(this.d.items);
        const answer = await this.readItems();
        if (answer) this.notes.push(answer);
        if (step !== 'CONFIRMAR' && JSON.stringify(this.d.items) !== before) this.notes.push(`📝 *Seu pedido até agora:*\n${botCartLines(this.d.items, this.products)}`);
        return this.next();
      }
    }
    return this.answer(step);
  }

  /** "1 sim", "1 - Entrega", "45 B" e "1 de Maio" respondem a pergunta da vez; não são um item novo. */
  private answersStep(step: Step, wholeOrder: () => boolean) {
    if (!isBareQuantity(this.text) || wholeOrder()) return false;
    if (step === 'CONFIRMAR') return isBotYes(this.text) || isBotNo(this.text);
    if (step === 'TIPO') return /^[12] (?:(?:para|pra|quero) )?(?:entreg|deliver|em casa|retir|busc|balcao)/.test(botPlain(this.text));
    return true;
  }

  /** Primeira mensagem: só vira pedido se tiver item do cardápio (ou o cliente disser que quer pedir). */
  private async start(): Promise<CheckoutOutput | null> {
    const intent = botIntent(this.text);
    const order = looksLikeBotOrder(this.text);
    const parsed = parseBotOrder(this.text, this.products);
    if (parsed.items.length && !parsed.missing.length && (order || !this.text.includes('?'))) {
      this.take(parsed.items, [], parsed.type);
      return this.next();
    }
    if (!order && intent) {
      if (intent !== 'pedido') return null;
      const f = this.input.facts;
      return {
        replies: [`Bora! 😋 Me diga os itens por aqui, por exemplo: _2 ${this.products[0]?.name ?? 'pizzas'}_. Eu monto o pedido e mando o Pix na hora.\nSe preferir ver fotos e preços: ${f.menuUrl}`],
        draft: this.d,
      };
    }
    const price = this.priceAnswer();
    if (price) return { replies: [`${price}\nPara pedir, me diga o item e a quantidade.`], draft: this.d };
    const answer = await this.readItems(parsed);
    if (this.d.items.length || this.d.choices.length) return this.next();
    // Ninguém entendeu item nenhum: resposta da IA ou, sem ela, as respostas de sempre.
    if (answer) return { replies: [answer], draft: null };
    return {
      replies: [[order && this.notes.join('\n'), botReply(this.input.facts, 'cardapio'), 'Se preferir, me diga o item e a quantidade que eu monto o pedido aqui, ou escreva *atendente*.'].filter(Boolean).join('\n')],
      draft: null,
    };
  }

  /** Itens da mensagem: primeiro pela regra; a IA só entra se sobrou algo sem entender. Devolve a resposta livre da IA, se houver. */
  private async readItems(parsed = parseBotOrder(this.text, this.products)): Promise<string | null> {
    if (!parsed.missing.length) {
      this.take(parsed.items, [], parsed.type);
      return null;
    }
    const list = this.products.slice(0, AI_MENU_LIMIT);
    const f = this.input.facts;
    const info = [
      `Loja: ${f.store}, aberta${f.hoursNote ? ` (${f.hoursNote})` : ''}. Entrega: ${f.acceptsDelivery ? 'sim, taxa pelo endereço' : 'não'}. Retirada: ${f.acceptsPickup ? 'sim' : 'não'}. Tempo médio ${f.estimatedMinutes} min.${f.minOrderCents ? ` Pedido mínimo ${formatBRL(f.minOrderCents)}.` : ''}`,
      `Pagamento: ${f.payments.join(', ')}. Link do cardápio: ${f.menuUrl}`,
      `Cardápio (número, nome, preço):\n${list.map((p, i) => `${i + 1} ${p.name} ${(p.priceCents / 100).toFixed(2)}`).join('\n')}`,
    ].join('\n');
    const raw = await this.input.ask(AI_SYSTEM, `${info}\n\nMensagem do cliente: ${maskBotNumbers(this.text)}`);
    const ai = raw ? readBotAi(raw, list) : null;
    if (ai && (ai.items.length || ai.answer || ai.missing.length)) {
      // "coca" com dois tamanhos: a regra sabe listar as opções para o cliente escolher.
      const unclear = ai.missing.map((m) => ({ m, item: parseBotOrder(m, this.products).items[0] }));
      this.take([...ai.items, ...unclear.flatMap((u) => (u.item ? [u.item] : []))], unclear.filter((u) => !u.item).map((u) => u.m), ai.type ?? parsed.type);
      return ai.items.length ? null : ai.answer;
    }
    this.take(parsed.items, parsed.missing, parsed.type);
    return null;
  }

  /** "Quanto custa a portuguesa?": responde com o preço do cardápio, sem IA. */
  private priceAnswer(): string | null {
    const list = askedBotProducts(this.text, this.products).map((id) => this.products.find((p) => p.id === id)!);
    if (!list.length) return null;
    return [...list.slice(0, SHOW_LIMIT).map((p) => `• ${p.name}: *${formatBRL(p.priceCents)}*`), list.length > SHOW_LIMIT && `E mais ${list.length - SHOW_LIMIT} no cardápio: ${this.input.facts.menuUrl}`].filter(Boolean).join('\n');
  }

  private take(items: BotParsedItem[], missing: string[], type: BotDraft['type']) {
    for (const i of items) {
      if (i.productIds.length === 1) this.put(i, i.productIds[0]);
      else this.d.choices.push({ ...i, productIds: i.productIds.slice(0, LIST_LIMIT) });
    }
    if (missing.length) this.notes.push(`Não achei no cardápio: ${missing.map((m) => `"${m}"`).join(', ')}.`);
    if (type && this.accepts(type)) this.d.type = type;
  }

  private put(i: BotParsedItem, productId: string) {
    const p = this.products.find((x) => x.id === productId);
    if (!p) return;
    const { item, notFound } = botItemFor(p, i);
    if (notFound.length) this.notes.push(`${p.name} não tem ${notFound.map((n) => `"${n}"`).join(', ')} como adicional.`);
    this.d.items = addBotItem(this.d.items, item);
  }

  private accepts(type: 'DELIVERY' | 'PICKUP') {
    return type === 'DELIVERY' ? this.menu.store.acceptsDelivery : this.menu.store.acceptsPickup;
  }

  /** Prato que esgotou (ou mudou) enquanto o cliente respondia sai do pedido, com aviso. */
  private dropUnavailable() {
    const ok = this.d.items.filter((i) => {
      const p = this.products.find((x) => x.id === i.productId);
      const options = p?.optionGroups.flatMap((g) => g.options.map((o) => o.id)) ?? [];
      return p && i.optionIds.every((o) => options.includes(o));
    });
    if (ok.length < this.d.items.length) {
      this.notes.push('Um item do seu pedido acabou de sair do cardápio e eu tirei. Confira abaixo.');
      this.d.items = ok;
      this.d.itemsDone = false;
    }
    this.d.choices = this.d.choices
      .map((c) => ({ ...c, productIds: c.productIds.filter((id) => this.products.some((p) => p.id === id)) }))
      .filter((c) => c.productIds.length);
  }

  private step(): Step {
    const d = this.d;
    if (d.choices.length) return 'QUAL';
    if (missingBotGroup(d.items, this.products)) return 'OPCAO';
    if (!d.itemsDone || !d.items.length) return 'MAIS';
    if (!d.type) return 'TIPO';
    if (d.type === 'DELIVERY') {
      const a = d.address;
      if (!a && d.saved) return 'SALVO';
      if (d.zoneChoices.length) return 'BAIRRO_LISTA';
      if (!a?.street) return 'ENDERECO';
      if (!a.number) return 'NUMERO';
      if (!a.zoneId && !this.menu.store.deliveryByDistance) return 'BAIRRO';
      if (!a.zoneId && (a.lat == null || a.lng == null)) return 'LOCAL';
    }
    if (!d.name) return 'NOME';
    if (this.menu.store.pixNeedsDocument && !d.document) return 'CPF';
    return 'CONFIRMAR';
  }

  private async answer(step: Step): Promise<CheckoutOutput> {
    const d = this.d;
    const { text } = this;
    switch (step) {
      case 'QUAL': {
        const c = d.choices[0];
        const names = c.productIds.map((id) => this.products.find((p) => p.id === id)!.name);
        const pick = pickBotOptions(text, names);
        if (pick) {
          d.choices.shift();
          this.put(c, c.productIds[pick[0]]);
        } else if (isBotNo(text) || /^nenhum/.test(botPlain(text))) d.choices.shift();
        else this.notes.push('Não entendi. Responda só com o número (ou *cancelar* para começar de novo).');
        break;
      }
      case 'OPCAO': {
        const m = missingBotGroup(d.items, this.products)!;
        const pick = pickBotOptions(text, m.group.options.map((o) => o.name), m.group.maxSelect);
        if (pick && pick.length >= m.group.minSelect) {
          const ids = m.group.options.map((o) => o.id);
          const item = d.items[m.index];
          d.items[m.index] = { ...item, optionIds: [...item.optionIds.filter((o) => !ids.includes(o)), ...pick.map((i) => ids[i])] };
        } else this.notes.push(m.group.minSelect > 1 ? `Preciso de ${m.group.minSelect} opções, por exemplo: *1 e 2*.` : 'Não entendi. Responda só com o número (ou *cancelar* para começar de novo).');
        break;
      }
      case 'MAIS': {
        if (d.items.length && isBotDone(text)) {
          const subtotal = d.items.reduce((t, i) => t + botItemTotal(i, this.products), 0);
          const min = this.menu.store.minOrderCents;
          if (subtotal < min) this.notes.push(`O pedido mínimo é ${formatBRL(min)}: faltam ${formatBRL(min - subtotal)}.`);
          else d.itemsDone = true;
          break;
        }
        const offer = this.offer();
        if (/^(?:s|sim|quero|quero sim|pode ser|pode|manda|aceito|sim por favor)$/.test(botPlain(text))) {
          if (offer) this.put({ quantity: 1, productIds: [offer.id], extras: [], notes: null }, offer.id);
          else this.notes.push('Qual item? Escreva o nome e a quantidade.');
          break;
        }
        // "sem cebola" ou "com bacon" sozinho: vale para o último item.
        const loose = /^(sem|com)\s+(.+)$/i.exec(text.trim());
        const last = d.items[d.items.length - 1];
        if (loose && last) {
          const p = this.products.find((x) => x.id === last.productId)!;
          if (loose[1].toLowerCase() === 'sem') d.items[d.items.length - 1] = { ...last, notes: [last.notes, text.trim()].filter(Boolean).join(', ').slice(0, 300) };
          else {
            const r = botItemFor(p, { quantity: last.quantity, productIds: [p.id], extras: botPlain(loose[2]).split(' e '), notes: null });
            d.items[d.items.length - 1] = { ...last, optionIds: [...new Set([...last.optionIds, ...r.item.optionIds])] };
            if (r.notFound.length) this.notes.push(`${p.name} não tem ${r.notFound.map((n) => `"${n}"`).join(', ')} como adicional.`);
          }
          break;
        }
        const answer = this.priceAnswer() ?? (await this.readItems());
        if (answer) this.notes.push(answer);
        break;
      }
      case 'TIPO':
        if (!this.readType(botPlain(text))) this.notes.push('Não entendi. Responda *1* ou *2*.');
        break;
      case 'SALVO':
        if (isBotYes(text)) d.address = d.saved;
        else if (!isBotNo(text)) await this.readAddress();
        d.saved = null;
        break;
      case 'BAIRRO_LISTA': {
        const zones = d.zoneChoices.map((id) => this.zones.find((z) => z.id === id)).filter((z): z is PublicMenu['zones'][number] => !!z);
        const pick = pickBotOptions(text, zones.map((z) => z.name));
        if (pick) this.useZone(zones[pick[0]]);
        else if (isBotNo(text) || /^nenhum/.test(botPlain(text))) d.zoneChoices = [];
        else this.notes.push('Não entendi. Responda só com o número (ou *cancelar* para começar de novo).');
        break;
      }
      case 'NUMERO': {
        const n = /\b(\d{1,6}\s?[a-z]?|s\/?n)\b/i.exec(text)?.[1] ?? (/sem numero/.test(botPlain(text)) ? 's/n' : null);
        if (n) d.address!.number = n;
        else this.notes.push('Não achei o número. Se não tiver, responda *s/n*.');
        await this.placeAddress();
        break;
      }
      case 'ENDERECO':
      case 'BAIRRO':
      case 'LOCAL':
        await this.readAddress(step);
        break;
      case 'NOME':
        d.name = parseBotName(text);
        if (!d.name) this.notes.push('Pode me mandar só o nome?');
        break;
      case 'CPF':
        d.document = normalizeDocument(text);
        if (!d.document) this.notes.push('Esse CPF não confere. Mande os 11 números, por favor.');
        break;
      case 'CONFIRMAR':
        if (isBotYes(text)) return this.close();
        if (isBotNo(text)) {
          d.itemsDone = false;
          this.notes.push('Sem problema. Escreva o que quer mudar: um item a mais, *tirar* e o nome do item, *mudar endereço* ou *cancelar*.');
        } else {
          const parsed = parseBotOrder(text, this.products);
          if (parsed.items.length && !parsed.missing.length) this.take(parsed.items, [], null);
          else this.notes.push('Não entendi. Responda *1* para gerar o Pix ou *2* para mudar algo.');
        }
        break;
    }
    return this.next();
  }

  private readType(t: string) {
    const only = this.menu.store.acceptsDelivery !== this.menu.store.acceptsPickup;
    const type = /retir|busc|balcao/.test(t) || (t === '2' && !only) ? 'PICKUP' : /entreg|casa|delivery/.test(t) || (t === '1' && !only) ? 'DELIVERY' : null;
    if (!type || !this.accepts(type)) return false;
    this.d.type = type;
    return true;
  }

  private useZone(z: PublicMenu['zones'][number]) {
    this.d.address = { ...(this.d.address ?? emptyBotAddress()), zoneId: z.id, neighborhood: z.name, city: z.city || null };
    this.d.zoneChoices = [];
  }

  private async readAddress(step: Step = 'ENDERECO') {
    const loc = parseSharedLocation(this.text);
    const point = loc.kind === 'POINT' ? loc.point : loc.kind === 'SHORT_LINK' ? await followShortLink(loc.url) : null;
    const a = { ...(this.d.address ?? emptyBotAddress()) };
    if (point) {
      this.d.address = { ...a, lat: point.lat, lng: point.lng };
      if (!a.street) this.notes.push('Recebi sua localização 📍');
    } else if (step === 'ENDERECO' || /\D\d/.test(this.text.trim())) {
      const read = parseBotAddress(this.text);
      // "pode fechar" não é rua: precisa ter número, vírgula ou o tipo da rua.
      const looksLike = /[\d,\n]|\b(?:rua|av|avenida|travessa|alameda|rodovia|estrada|quadra|praca|beco|condominio|chacara|sitio)\b/.test(`${this.text.replace(/[^\d,\n]/g, '')} ${botPlain(this.text)}`);
      if (!read.street || !looksLike) {
        this.notes.push('Não consegui ler o endereço.');
        return;
      }
      // Endereço novo por cima do que não deu certo: o que ele não repetiu continua valendo.
      this.d.address = { ...a, ...Object.fromEntries(Object.entries(read).filter(([, v]) => v)) };
    } else if (step === 'LOCAL' && !matchBotZones(this.text, this.zones).length) {
      return;
    } else {
      this.d.address = { ...a, neighborhood: this.text.trim().replace(/^bairro\s+/i, '').slice(0, 80) };
    }
    await this.placeAddress(!point);
  }

  /** Acha a taxa do endereço: bairro da lista ou, por distância, o ponto no mapa. */
  private async placeAddress(retry = true) {
    const a = this.d.address;
    if (!a || a.zoneId) return;
    const zones = matchBotZones([a.neighborhood, a.neighborhood ? null : a.street].filter(Boolean).join(' '), this.zones);
    if (zones.length === 1) return this.useZone(zones[0]);
    if (zones.length > 1) {
      this.d.zoneChoices = zones.slice(0, LIST_LIMIT).map((z) => z.id);
      return;
    }
    if (!retry || !a.street || !a.number || a.lat != null || !this.menu.store.deliveryByDistance) return;
    const found = this.menu.store.deliveryByDistance.addressLookup ? await this.svc.locate(this.input.slug, a) : null;
    if (found && 'outside' in found) {
      this.notes.push(found.outside);
      this.d.address = null;
    } else if (found) this.d.address = { ...a, lat: found.lat, lng: found.lng };
  }

  /** Próxima pergunta (ou o resumo com o total). */
  private async next(): Promise<CheckoutOutput> {
    const d = this.d;
    const say = (...lines: (string | null | false | undefined)[]): CheckoutOutput => ({ replies: [[...this.notes, ...lines].filter(Boolean).join('\n')], draft: d });
    let step = this.step();
    if (step === 'TIPO') {
      if (this.menu.store.acceptsDelivery !== this.menu.store.acceptsPickup) d.type = this.menu.store.acceptsDelivery ? 'DELIVERY' : 'PICKUP';
    }
    if (d.itemsDone && !d.name) {
      // Cliente que já pediu: aproveita o cadastro (o número do WhatsApp é dele).
      const known = await this.svc.known(this.input.tenantId, this.input.phone);
      d.name = known?.name ?? null;
      d.document ??= known?.document ?? null;
      if (!d.address && this.usable(known?.saved)) d.saved = known!.saved;
    }
    step = this.step();
    switch (step) {
      case 'QUAL': {
        const c = d.choices[0];
        const list = c.productIds.map((id) => this.products.find((p) => p.id === id)!);
        return say(`Qual destes você quer${c.quantity > 1 ? ` (${c.quantity} unidades)` : ''}? Responda com o número${list.length > SHOW_LIMIT ? ' ou com o nome' : ''}:`, botNumbered(list.slice(0, SHOW_LIMIT).map((p) => `${p.name}: ${formatBRL(p.priceCents)}`)), list.length > SHOW_LIMIT && `Todas as opções com foto: ${this.input.facts.menuUrl}`);
      }
      case 'OPCAO': {
        const m = missingBotGroup(d.items, this.products)!;
        const max = m.group.maxSelect > 1 ? ` (de ${m.group.minSelect} a ${m.group.maxSelect})` : '';
        return say(`*${m.product.name}*: ${/^escolh/i.test(m.group.name) ? '' : 'escolha '}${m.group.name}${max}:`, botNumbered(m.group.options.map((o) => (o.priceCents ? `${o.name}: + ${formatBRL(o.priceCents)}` : o.name))));
      }
      case 'MAIS': {
        if (!d.items.length) return say('Qual item você quer? Escreva o nome e a quantidade.', `Cardápio com fotos: ${this.input.facts.menuUrl}`);
        const subtotal = d.items.reduce((t, i) => t + botItemTotal(i, this.products), 0);
        const s = this.offer();
        return say('📝 *Seu pedido até agora:*', botCartLines(d.items, this.products), `Subtotal: *${formatBRL(subtotal)}*`, s && `⭐ Que tal também *${s.name}* por ${formatBRL(s.priceCents)}?`, 'Quer mais alguma coisa? Escreva o item ou responda *fechar*.');
      }
      case 'TIPO':
        return say('É para entregar ou retirar na loja?', botNumbered(['Entrega', 'Retirada na loja']));
      case 'SALVO':
        return say(`Entregar neste endereço?\n📍 ${botAddressText(d.saved!)}`, botNumbered(['Sim', 'Outro endereço']));
      case 'BAIRRO_LISTA':
        return say('Qual é o seu bairro? Responda com o número:', botNumbered(d.zoneChoices.map((id) => this.zones.find((z) => z.id === id)).filter((z) => !!z).map((z) => `${z.name}${z.city ? ` (${z.city})` : ''}: ${formatBRL(z.feeCents)}`)));
      case 'ENDERECO':
        return say('Qual o endereço de entrega? Mande rua, número e bairro.', '_Ex.: Rua das Flores, 123, Centro, perto da praça_');
      case 'NUMERO':
        return say(`Qual o número da casa em *${d.address!.street}*? Se não tiver, responda *s/n*.`);
      case 'BAIRRO': {
        const asked = d.address!.neighborhood;
        return say(
          asked ? `Não achei *${asked}* na nossa área de entrega. Atendemos:` : 'Qual o bairro? Atendemos:',
          this.zones.slice(0, LIST_LIMIT).map((z) => `• ${z.name}`).join('\n') || 'Nenhum bairro cadastrado agora.',
          this.menu.store.acceptsPickup && 'Se preferir buscar aqui, responda *mudar para retirada*.',
        );
      }
      case 'LOCAL':
        return say('Para calcular a taxa preciso da sua localização 📍', 'Toque no clipe (📎), escolha *Localização* e mande a localização atual.', this.menu.store.acceptsPickup && 'Se preferir buscar aqui, responda *mudar para retirada*.');
      case 'NOME':
        return say('Qual o seu nome, para colocar no pedido?');
      case 'CPF':
        return say('Para gerar o Pix o banco pede o CPF de quem vai pagar. Pode mandar os 11 números?');
      case 'CONFIRMAR':
        return this.summary();
    }
  }

  /** "Peça também" do carrinho (maior margem, sem escolha obrigatória), oferecido só enquanto o pedido tem um item. */
  private offer() {
    if (this.d.items.length !== 1) return null;
    return this.menu.upsellProductIds.map((id) => this.products.find((p) => p.id === id)).find((p) => p && p.id !== this.d.items[0].productId) ?? null;
  }

  /** Endereço salvo só serve se ainda dá para calcular a taxa dele. */
  private usable(a: BotAddress | null | undefined) {
    if (!a) return false;
    if (a.zoneId) return this.zones.some((z) => z.id === a.zoneId);
    return a.lat != null && a.lng != null && !!this.menu.store.deliveryByDistance;
  }

  private async summary(): Promise<CheckoutOutput> {
    const d = this.d;
    let q;
    try {
      q = await this.svc.quote(this.input, d);
    } catch (e) {
      return this.problem(e);
    }
    d.shownTotalCents = q.totalCents;
    const discount = q.discountCents + q.platformDiscountCents + q.loyalty.totalCents;
    const lines = [
      '🧾 *Confira seu pedido:*',
      botCartLines(d.items, this.products),
      discount > 0 && `Desconto: -${formatBRL(discount)}`,
      d.type === 'DELIVERY' ? `Entrega: ${q.deliveryFeeCents ? formatBRL(q.deliveryFeeCents) : 'grátis'}\n📍 ${botAddressText(d.address!)}` : '🛍️ Retirada na loja',
      `👤 ${d.name}`,
      `*Total: ${formatBRL(q.totalCents)}* no Pix`,
      `⏱️ Tempo médio: ${this.menu.store.estimatedMinutes} min`,
      '',
      botNumbered(['Confirmar e gerar o Pix', 'Mudar alguma coisa']),
    ].filter((l) => l !== false);
    return { replies: [[...this.notes, ...lines].join('\n')], draft: d };
  }

  /** O cliente disse sim: cria o pedido e manda o Pix copia e cola numa mensagem só dele. */
  private async close(): Promise<CheckoutOutput> {
    const d = this.d;
    try {
      const q = await this.svc.quote(this.input, d);
      if (q.totalCents !== d.shownTotalCents) {
        this.notes.push('O valor mudou desde o resumo. Confira de novo, por favor:');
        return this.summary();
      }
      const { phone } = this.input;
      if (!phone) return { replies: [`✅ (teste) Aqui o cliente recebe o Pix copia e cola de *${formatBRL(q.totalCents)}* e o link do pedido. Nada foi criado nem cobrado.`], draft: null };
      if (await this.svc.tooManyOpenPix(this.input.tenantId, phone)) {
        return { replies: [`Você já tem alguns Pix esperando pagamento. Pague um deles ou peça pelo cardápio: ${this.input.facts.menuUrl}`], draft: null };
      }
      const o = await this.svc.create({ ...this.input, phone }, d);
      const link = trackingLink(o.trackingCode);
      const code = o.payment?.pixCopyPaste;
      const intro = `✅ Pedido *#${o.number}* anotado! Total: *${formatBRL(o.totalCents)}*`;
      if (!code) return { replies: [`${intro}\nPague com o Pix neste link:\n${link}`], draft: null };
      return {
        replies: [`${intro}\nCopie o código da próxima mensagem e cole no app do seu banco, em *Pix copia e cola*. Assim que o pagamento cair, a cozinha começa e eu aviso por aqui.\n📍 QR Code e acompanhamento: ${link}`, code],
        draft: null,
      };
    } catch (e) {
      return this.problem(e);
    }
  }

  /** Recusa do servidor (fora da área, bairro que saiu da lista, pagamento): explica e deixa o cliente corrigir. */
  private problem(e: unknown): CheckoutOutput {
    const d = this.d;
    if (!(e instanceof BadRequestException)) {
      this.svc.failed(e);
      return { replies: [`Não consegui gerar o Pix agora. Responda *1* para tentar de novo ou peça pelo cardápio: ${this.input.facts.menuUrl}`], draft: d };
    }
    if (d.type === 'DELIVERY' && /endere|bairro|entrega/i.test(e.message)) {
      d.address = null;
      return { replies: [`${e.message}\nMande outro endereço${this.menu.store.acceptsPickup ? ' ou responda *mudar para retirada*' : ''}.`], draft: d };
    }
    if (/CPF/i.test(e.message)) {
      d.document = null;
      return { replies: [e.message], draft: d };
    }
    return { replies: [`${e.message}\nSe preferir, peça pelo cardápio: ${this.input.facts.menuUrl}`], draft: d };
  }
}
