import { createECDH, hkdfSync } from 'node:crypto';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import * as webpush from 'web-push';
import { assignedPush, callPush, isPushEndpoint, noticePush, settlementPush, testPush, tipPush, type CourierPush } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import type { PushDeviceDto } from './entregas.dto';

/** Celulares por motoboy: os mais novos ficam (trocar de aparelho não acumula). */
const MAX_DEVICES = 5;
const SEND_TIMEOUT_MS = 10_000;
/** Contato exigido pelos serviços de avisos dos navegadores. */
const CONTACT = 'https://restora360.com.br';

/**
 * Par de chaves que identifica a Restora360 nos serviços de avisos. Sai da chave da API (JWT_SECRET), então não há
 * variável nova para configurar. Se ela mudar, o app do motoboy percebe e liga os avisos de novo sozinho.
 */
export function pushKeys(secret: string) {
  for (let i = 0; ; i++) {
    const raw = Buffer.from(hkdfSync('sha256', secret, 'restora360', `avisos-motoboy:${i}`, 32));
    const ecdh = createECDH('prime256v1');
    try {
      ecdh.setPrivateKey(raw);
    } catch {
      continue; // número fora da faixa da curva (raríssimo): tenta o próximo
    }
    return { publicKey: ecdh.getPublicKey('base64url'), privateKey: raw.toString('base64url') };
  }
}

const digits = (phone: string) => phone.replace(/\D/g, '');

/** Avisos no celular do motoboy com o app fechado. Nunca travam a chamada, a atribuição nem o aviso da loja. */
@Injectable()
export class CourierPushService {
  private readonly log = new Logger(CourierPushService.name);
  private keys?: ReturnType<typeof pushKeys>;

  constructor(private readonly prisma: PrismaService) {}

  private vapid() {
    return (this.keys ??= pushKeys(process.env.JWT_SECRET ?? 'restora360'));
  }

  publicKey() {
    return this.vapid().publicKey;
  }

  // ---------- Celular do motoboy ----------

  /** Liga os avisos neste celular. Repetir só atualiza. `sessionId` = ligado pelo app (CPF e senha). */
  async register(courier: { id: string; phone: string }, dto: PushDeviceDto, sessionId: string | null) {
    if (!isPushEndpoint(dto.endpoint)) throw new BadRequestException('Este navegador não consegue receber avisos.');
    const data = { p256dh: dto.p256dh, auth: dto.auth, sessionId };
    await this.prisma.$transaction(async (tx) => {
      // O celular passou para outra pessoa: os avisos de quem usava antes param de chegar nele.
      const same = await tx.courierPushDevice.findMany({ where: { endpoint: dto.endpoint, courierId: { not: courier.id } }, include: { courier: { select: { phone: true } } } });
      const others = same.filter((d) => !(sessionId && d.sessionId === sessionId) && digits(d.courier.phone) !== digits(courier.phone)).map((d) => d.id);
      if (others.length) await tx.courierPushDevice.deleteMany({ where: { id: { in: others } } });
      await tx.courierPushDevice.upsert({
        where: { courierId_endpoint: { courierId: courier.id, endpoint: dto.endpoint } },
        create: { courierId: courier.id, endpoint: dto.endpoint, ...data },
        update: data,
      });
      const old = await tx.courierPushDevice.findMany({ where: { courierId: courier.id }, orderBy: { updatedAt: 'desc' }, skip: MAX_DEVICES, select: { id: true } });
      if (old.length) await tx.courierPushDevice.deleteMany({ where: { id: { in: old.map((d) => d.id) } } });
    });
    return { ok: true };
  }

  async remove(courierId: string, endpoint: string) {
    await this.prisma.courierPushDevice.deleteMany({ where: { courierId, endpoint } });
    return { ok: true };
  }

  /** "Testar aviso": manda só para este celular e diz se o serviço aceitou. */
  async test(courierId: string, endpoint: string) {
    const sent = await this.send([courierId], testPush(), endpoint);
    if (!sent) throw new BadRequestException('O aviso não saiu. Desligue e ligue os avisos neste celular e tente de novo.');
    return { ok: true };
  }

  // ---------- O que a loja faz ----------

  async call(offer: { courierId: string; offeredAt: Date; expiresAt: Date; call: { orderIds: string[]; bonusCents: number } }) {
    const [courier, orders] = await Promise.all([
      this.prisma.courier.findUnique({ where: { id: offer.courierId }, select: { feeCents: true } }),
      this.prisma.order.findMany({ where: { id: { in: offer.call.orderIds } }, select: { deliveryZoneName: true }, orderBy: { number: 'asc' } }),
    ]);
    if (!courier) return 0;
    return this.send([offer.courierId], callPush({
      feeCents: courier.feeCents * orders.length + offer.call.bonusCents,
      neighborhoods: orders.map((o) => o.deliveryZoneName),
      seconds: Math.round((offer.expiresAt.getTime() - offer.offeredAt.getTime()) / 1000),
    }));
  }

  async assigned(tenantId: string, courierId: string, numbers: number[]) {
    return this.send([courierId], assignedPush(await this.storeName(tenantId), numbers));
  }

  async notice(tenantId: string, courierIds: string[], title: string) {
    return this.send(courierIds, noticePush(await this.storeName(tenantId), title));
  }

  async tip(t: { tenantId: string; courierId: string; amountCents: number }) {
    return this.send([t.courierId], tipPush(await this.storeName(t.tenantId), t.amountCents));
  }

  async settled(tenantId: string, courierId: string, s: { netCents: number; payout: string | null }) {
    return this.send([courierId], settlementPush(await this.storeName(tenantId), s));
  }

  private async storeName(tenantId: string) {
    return (await this.prisma.store.findUnique({ where: { tenantId }, select: { displayName: true } }))?.displayName ?? 'Loja';
  }

  // ---------- Envio ----------

  /** Manda para os celulares ligados e devolve quantos o serviço aceitou. Nunca lança erro. */
  private async send(courierIds: string[], push: CourierPush, endpoint?: string): Promise<number> {
    try {
      const devices = await this.prisma.courierPushDevice.findMany({
        where: {
          courierId: { in: courierIds },
          endpoint,
          courier: { active: true },
          // Saiu do app, trocou a senha ou perdeu o acesso: a sessão acabou e o celular não recebe mais.
          OR: [{ sessionId: null }, { session: { revokedAt: null, expiresAt: { gt: new Date() } } }],
        },
        include: { courier: { select: { accessToken: true } } },
      });
      const results = await Promise.all(devices.map((d) => this.sendTo(d, push)));
      return results.filter(Boolean).length;
    } catch (e) {
      this.log.warn(`Aviso no celular do motoboy não saiu (${(e as Error).message})`);
      return 0;
    }
  }

  private async sendTo(d: { id: string; courierId: string; sessionId: string | null; endpoint: string; p256dh: string; auth: string; courier: { accessToken: string } }, push: CourierPush) {
    try {
      const wallet = push.kind === 'TIP' || push.kind === 'SETTLEMENT' ? 'aba=carteira' : '';
      const url = d.sessionId ? `/entregador/app?loja=${d.courierId}${wallet && `&${wallet}`}` : `/entregador/${d.courier.accessToken}${wallet && `?${wallet}`}`;
      const body = JSON.stringify({ kind: push.kind, title: push.title, body: push.body, url, expiresAt: push.kind === 'CALL' ? Date.now() + push.ttlSeconds * 1000 : null });
      const req = webpush.generateRequestDetails({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, body, {
        vapidDetails: { subject: CONTACT, ...this.vapid() },
        TTL: push.ttlSeconds,
        urgency: 'high',
      });
      // O fetch calcula o tamanho sozinho.
      const { 'Content-Length': _size, ...headers } = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)]));
      const res = await fetch(req.endpoint, { method: 'POST', headers, body: new Uint8Array(req.body!), redirect: 'error', signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
      if (res.ok) return true;
      // Celular desinstalou o app, tirou a permissão ou a chave mudou: este endereço não volta a funcionar.
      if ([403, 404, 410].includes(res.status)) await this.prisma.courierPushDevice.deleteMany({ where: { id: d.id } });
      else this.log.warn(`Aviso no celular do motoboy recusado (${new URL(d.endpoint).hostname}: ${res.status})`);
      return false;
    } catch (e) {
      this.log.warn(`Aviso no celular do motoboy não saiu (${(e as Error).message})`);
      return false;
    }
  }
}
