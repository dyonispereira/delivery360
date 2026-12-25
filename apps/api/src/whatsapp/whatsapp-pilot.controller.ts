import { Body, Controller, Headers, HttpCode, NotFoundException, Post, UnauthorizedException } from '@nestjs/common';
import { parseWhatsappAdCode, whatsappPhoneKey } from '@delivery360/shared';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Public } from '../access/access.decorators';
import { OrderBotService } from './order-bot.service';
import { PrismaService } from '../prisma/prisma.service';
import { publicWebUrl, whatsappNumber } from './order-messages';
import { ProfitMenuService } from './profit-menu.service';
import { findConnectionOwner } from './shared-connection';
import { WhatsappService } from './whatsapp.service';

type MessageContent = {
  conversation?: string;
  extendedTextMessage?: { text?: string };
  locationMessage?: { degreesLatitude?: number; degreesLongitude?: number };
  audioMessage?: { seconds?: number; ptt?: boolean };
};

type IncomingMessage = {
  event?: string;
  instance?: string;
  data?: {
    key?: { id?: string; fromMe?: boolean; remoteJid?: string; remoteJidAlt?: string };
    /** Conversa com mensagens temporárias: o conteúdo vem dentro de `ephemeralMessage`. */
    message?: MessageContent & { ephemeralMessage?: { message?: MessageContent } };
  };
};

@Public()
@Controller('webhooks/whatsapp')
export class WhatsappPilotController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly whatsapp: WhatsappService,
    private readonly menu: ProfitMenuService,
    private readonly bot: OrderBotService,
  ) {}

  @Post('evolution')
  @HttpCode(200)
  async receive(@Headers('x-delivery360-webhook-token') token: string | undefined, @Body() payload: IncomingMessage | null) {
    const secret = process.env.WHATSAPP_PILOT_WEBHOOK_TOKEN;
    const storeSlug = process.env.WHATSAPP_PILOT_STORE_SLUG;
    const tester = whatsappNumber(process.env.WHATSAPP_PILOT_TESTER_PHONE ?? '');
    const web = publicWebUrl();
    const provider = this.whatsapp.provider;
    const adsEnabled = process.env.WHATSAPP_ADS_ENABLED === 'true';
    if (!secret || !provider) throw new NotFoundException();

    const hash = (value: string) => createHash('sha256').update(value).digest();
    if (!token || !timingSafeEqual(hash(token), hash(secret))) throw new UnauthorizedException();

    const key = payload?.data?.key;
    const message = payload?.data?.message?.ephemeralMessage?.message ?? payload?.data?.message;
    // Localização enviada pelo clipe: o robô usa para calcular a entrega do pedido que está montando.
    const pin = message?.locationMessage;
    const isPin = typeof pin?.degreesLatitude === 'number' && typeof pin.degreesLongitude === 'number';
    const text = message?.conversation ?? message?.extendedTextMessage?.text ?? (isPin ? `geo:${pin.degreesLatitude},${pin.degreesLongitude}` : undefined);
    // Mensagem de voz (música ou arquivo de áudio enviado não conta).
    const voice = message?.audioMessage && message.audioMessage.ptt !== false ? message.audioMessage : null;
    const instanceName = payload?.instance;
    const id = key?.id;
    if (
      !['messages.upsert', 'MESSAGES_UPSERT'].includes(payload?.event ?? '') ||
      typeof key?.fromMe !== 'boolean' || typeof instanceName !== 'string' ||
      typeof id !== 'string' || !id || id.length > 256 || (!voice && !text?.trim())
    ) return { accepted: false };

    const from = key.remoteJid;
    if (typeof from !== 'string' || !/@(?:s\.whatsapp\.net|lid)$/.test(from)) return { accepted: false };
    const phoneJid = from.endsWith('@lid') ? key.remoteJidAlt : from;
    const recipient = typeof phoneJid === 'string' ? /^(55\d{10,11})@s\.whatsapp\.net$/.exec(phoneJid)?.[1] : undefined;
    if (!recipient) return { accepted: false };

    // Conexão emprestada (WHATSAPP_SHARED_CONNECTIONS): a mensagem recebida é da loja dona do número.
    const numberOwner = await findConnectionOwner(this.prisma, instanceName);
    const account = numberOwner && await this.prisma.whatsappAccount.findUnique({
      where: { tenantId: numberOwner.tenantId },
      select: {
        id: true, status: true, tenantId: true, phone: true,
        tenant: { select: { store: { select: { slug: true, displayName: true, profitAssistantPhones: true, orderBotEnabled: true, orderBotCheckout: true, orderBotAudio: true } } } },
      },
    });
    const store = account?.tenant.store;

    const owner = store?.profitAssistantPhones?.some((p) => whatsappPhoneKey(p) === whatsappPhoneKey(recipient));
    // Dono que usa o próprio número da loja: a conversa "Você" chega como enviada pela loja. Ali só vale escolha do menu.
    const selfChat = key.fromMe && owner && !!account?.phone && whatsappPhoneKey(account.phone) === whatsappPhoneKey(recipient) && !!text && this.menu.isMenuMessage(text);

    // Mensagem enviada pelo número da loja: se foi alguém da equipe (não o próprio robô, que acabou de responder),
    // o robô de pedidos fica quieto nesta conversa por um tempo.
    if (key.fromMe && !selfChat) {
      if (account && store?.orderBotEnabled) {
        const chat = await this.prisma.whatsappBotChat.findUnique({ where: { tenantId_phone: { tenantId: account.tenantId, phone: recipient } } });
        if (!chat?.lastBotAt || Date.now() - chat.lastBotAt.getTime() > 60_000) await this.bot.humanReplied(account.tenantId, recipient);
      }
      return { accepted: false };
    }

    const menuUrl = (slug: string) => {
      const menu = new URL(`${web}/loja/${encodeURIComponent(slug)}`);
      menu.searchParams.set('utm_source', 'whatsapp');
      menu.searchParams.set('utm_campaign', 'robo');
      return menu.href;
    };

    // Áudio do cliente (opção da loja): o robô ouve e responde como se fosse texto. Áudio do dono não entra no gerente de lucro.
    if (voice) {
      if (owner || !web || account?.status !== 'CONNECTED' || !store?.orderBotEnabled || !store.orderBotAudio || !provider.fetchAudio) return { accepted: false };
      const claimed = await this.prisma.whatsappPilotReceipt.createMany({ data: { accountId: account.id, messageId: id }, skipDuplicates: true });
      if (!claimed.count) return { accepted: false };
      const out = await this.bot.answerAudio(account.tenantId, recipient, Number(voice.seconds) || 0, () => provider.fetchAudio!(instanceName, { key, message }), menuUrl(store.slug));
      if (!out) return { accepted: false };
      for (const reply of out.replies) await provider.sendText(instanceName, recipient, reply);
      return { accepted: true };
    }
    if (!text) return { accepted: false };

    if (isPin && !store?.orderBotCheckout) return { accepted: false };

    // Gerente de lucro: o dono (celular autorizado na loja) escolhe no menu ou pergunta e recebe o resumo no mesmo WhatsApp.
    if (account?.status === 'CONNECTED' && owner && !isPin) {
      const claimed = await this.prisma.whatsappPilotReceipt.createMany({ data: { accountId: account.id, messageId: id }, skipDuplicates: true });
      if (!claimed.count) return { accepted: false };
      await this.menu.reply(account.tenantId, instanceName, recipient, text);
      return { accepted: true };
    }

    const pilot = !isPin && !!tester && recipient === tester && !!storeSlug;
    const code = adsEnabled ? parseWhatsappAdCode(text) : undefined;
    if (!pilot && !code) {
      // Robô de pedidos (ligado pela loja): responde o cliente com cardápio, horário, entrega, pagamento e sugestão.
      if (!web || !account || account.status !== 'CONNECTED' || !store?.orderBotEnabled) return { accepted: false };
      const claimed = await this.prisma.whatsappPilotReceipt.createMany({ data: { accountId: account.id, messageId: id }, skipDuplicates: true });
      if (!claimed.count) return { accepted: false };
      const out = await this.bot.answer(account.tenantId, recipient, text, menuUrl(store.slug));
      if (!out) return { accepted: false };
      for (const reply of out.replies) await provider.sendText(instanceName, recipient, reply);
      return { accepted: true };
    }
    if (!web) return { accepted: false };
    if (!account || account.status !== 'CONNECTED' || !store || (!code && store.slug !== storeSlug)) return { accepted: false };

    const now = new Date();
    const date = new Date(`${new Date(now.getTime() - 3 * 60 * 60 * 1000).toISOString().slice(0, 10)}T00:00:00Z`);
    const campaign = code ? await this.prisma.adCampaign.findFirst({
      where: {
        tenant: { whatsappAccount: { id: account.id } }, utmCampaign: code, destination: 'WHATSAPP', active: true,
        AND: [{ OR: [{ startsAt: null }, { startsAt: { lte: date } }] }, { OR: [{ endsAt: null }, { endsAt: { gte: date } }] }],
      },
      select: { id: true, platform: true },
    }) : null;
    if (code && !campaign) return { accepted: false };

    const claim = await this.prisma.whatsappPilotReceipt.createMany({
      data: { accountId: account.id, messageId: id, ...(campaign && { adCampaignId: campaign.id }) },
      skipDuplicates: true,
    });
    if (!claim.count) return { accepted: false };

    // A resposta pode ter sido entregue mesmo se o servidor cair durante o envio.
    // Uma nova mensagem de teste permite tentar novamente sem duplicar esta.
    const menu = new URL(`${web}/loja/${encodeURIComponent(store.slug)}`);
    if (campaign && code) {
      menu.searchParams.set('utm_source', campaign.platform.toLowerCase());
      menu.searchParams.set('utm_campaign', code);
      menu.searchParams.set('utm_medium', 'whatsapp');
    }
    await provider.sendText(instanceName, recipient, `Olá! Aqui é o atendimento automático de ${store.displayName}. Veja o cardápio e faça seu pedido: ${menu.href}`);
    if (campaign) await this.prisma.whatsappPilotReceipt.update({
      where: { accountId_messageId: { accountId: account.id, messageId: id } },
      data: { repliedAt: new Date() },
    });
    return { accepted: true };
  }
}
