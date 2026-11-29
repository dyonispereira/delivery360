import { Body, Controller, Headers, HttpCode, NotFoundException, Post, UnauthorizedException } from '@nestjs/common';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Public } from '../access/access.decorators';
import { PrismaService } from '../prisma/prisma.service';
import { publicWebUrl, whatsappNumber } from './order-messages';
import { WhatsappService } from './whatsapp.service';

type IncomingMessage = {
  event?: string;
  instance?: string;
  data?: {
    key?: { id?: string; fromMe?: boolean; remoteJid?: string; remoteJidAlt?: string };
    message?: { conversation?: string; extendedTextMessage?: { text?: string } };
  };
};

@Public()
@Controller('webhooks/whatsapp')
export class WhatsappPilotController {
  constructor(private readonly prisma: PrismaService, private readonly whatsapp: WhatsappService) {}

  @Post('evolution')
  @HttpCode(200)
  async receive(@Headers('x-delivery360-webhook-token') token: string | undefined, @Body() payload: IncomingMessage | null) {
    const secret = process.env.WHATSAPP_PILOT_WEBHOOK_TOKEN;
    const storeSlug = process.env.WHATSAPP_PILOT_STORE_SLUG;
    const tester = whatsappNumber(process.env.WHATSAPP_PILOT_TESTER_PHONE ?? '');
    const web = publicWebUrl();
    const provider = this.whatsapp.provider;
    if (!secret || !storeSlug || !tester || !web || !provider) throw new NotFoundException();

    const hash = (value: string) => createHash('sha256').update(value).digest();
    if (!token || !timingSafeEqual(hash(token), hash(secret))) throw new UnauthorizedException();

    const key = payload?.data?.key;
    const message = payload?.data?.message;
    const text = message?.conversation ?? message?.extendedTextMessage?.text;
    const instanceName = payload?.instance;
    const id = key?.id;
    if (
      !['messages.upsert', 'MESSAGES_UPSERT'].includes(payload?.event ?? '') ||
      key?.fromMe !== false || typeof instanceName !== 'string' ||
      typeof id !== 'string' || !id || id.length > 256 || typeof text !== 'string' || !text.trim()
    ) return { accepted: false };

    const from = key.remoteJid;
    if (typeof from !== 'string' || !/@(?:s\.whatsapp\.net|lid)$/.test(from)) return { accepted: false };
    const phoneJid = from.endsWith('@lid') ? key.remoteJidAlt : from;
    if (phoneJid !== `${tester}@s.whatsapp.net`) return { accepted: false };

    const account = await this.prisma.whatsappAccount.findUnique({
      where: { instanceName },
      select: {
        id: true, status: true,
        tenant: { select: { store: { select: { slug: true, displayName: true } } } },
      },
    });
    const store = account?.tenant.store;
    if (!account || account.status !== 'CONNECTED' || store?.slug !== storeSlug) return { accepted: false };

    const claim = await this.prisma.whatsappPilotReceipt.createMany({
      data: { accountId: account.id, messageId: id },
      skipDuplicates: true,
    });
    if (!claim.count) return { accepted: false };

    // A resposta pode ter sido entregue mesmo se o servidor cair durante o envio.
    // Uma nova mensagem de teste permite tentar novamente sem duplicar esta.
    await provider.sendText(instanceName, tester, `Olá! Aqui é o atendimento automático de ${store.displayName}. Veja o cardápio e faça seu pedido: ${web}/loja/${encodeURIComponent(store.slug)}`);
    return { accepted: true };
  }
}
