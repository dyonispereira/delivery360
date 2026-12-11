import { BadRequestException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { maskCustomerPhone, type ConsentSource } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { activeModuleCodes } from '../access/access.rules';
import { normalizePhone } from '../cardapio/order-pricing';
import { applyConsent, birthdayData, withUniqueRetry } from '../cardapio/customer-consent';
import {
  CODE_MAX_ATTEMPTS,
  CODE_TTL_MS,
  canSendCode,
  customerSecret,
  customerToken,
  hashCode,
  newCode,
  readCustomerToken,
  sameHash,
} from '../cardapio/customer-session';
import { whatsappNumber } from './order-messages';
import { WhatsappService } from './whatsapp.service';

const DAY = 86_400_000;

export interface ProfileInput {
  name: string;
  birthDay?: number | null;
  birthMonth?: number | null;
  marketingOptIn?: boolean;
  source: Extract<ConsentSource, 'CONVITE' | 'PERFIL' | 'CHECKOUT'>;
}

/**
 * Cadastro do cliente no cardápio digital (sem pedido): o cliente confirma o número com um código
 * que chega no WhatsApp da loja e só então vê e muda o próprio cadastro desta loja.
 */
@Injectable()
export class CustomerAccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly whatsapp: WhatsappService,
  ) {}

  private async store(slug: string) {
    const store = await this.prisma.store.findUnique({
      where: { slug },
      select: {
        tenantId: true,
        displayName: true,
        tenant: { select: { status: true, modules: { select: { moduleCode: true, active: true, startsAt: true, endsAt: true } } } },
      },
    });
    if (!store || store.tenant.status !== 'ACTIVE' || !activeModuleCodes(store.tenant.modules).includes('cardapio')) {
      throw new NotFoundException('Loja não encontrada.');
    }
    return store;
  }

  private phoneOf(raw: string) {
    const phone = normalizePhone(raw);
    if (!phone || !whatsappNumber(phone)) throw new BadRequestException('Informe um WhatsApp com DDD.');
    return phone;
  }

  /** Manda o código de 6 números pelo WhatsApp da loja. */
  async requestCode(slug: string, rawPhone: string, now = new Date()) {
    const store = await this.store(slug);
    const phone = this.phoneOf(rawPhone);
    const recent = await this.prisma.customerPhoneCode.findMany({
      where: { tenantId: store.tenantId, phone, createdAt: { gte: new Date(now.getTime() - DAY) } },
      select: { createdAt: true },
    });
    if (!canSendCode(recent.map((r) => r.createdAt), now)) {
      throw new BadRequestException('Você pediu muitos códigos. Espere alguns minutos e tente de novo.');
    }
    const code = newCode();
    const row = await this.prisma.customerPhoneCode.create({
      data: { tenantId: store.tenantId, phone, codeHash: hashCode(code, store.tenantId, phone, customerSecret()), expiresAt: new Date(now.getTime() + CODE_TTL_MS), createdAt: now },
    });
    try {
      await this.whatsapp.sendFromStore(
        store.tenantId,
        whatsappNumber(phone)!,
        `🔐 Seu código da *${store.displayName}*: *${code}*\n\nVale por 10 minutos. Não passe este código para ninguém.`,
      );
    } catch (e) {
      // Não saiu: não conta no limite.
      await this.prisma.customerPhoneCode.delete({ where: { id: row.id } });
      throw e;
    }
    return { sent: true, to: maskCustomerPhone(phone), minutes: CODE_TTL_MS / 60_000 };
  }

  /** Confere o código e devolve a chave do cliente (vale 90 dias neste aparelho). */
  async verifyCode(slug: string, rawPhone: string, code: string, now = new Date()) {
    const store = await this.store(slug);
    const phone = this.phoneOf(rawPhone);
    const row = await this.prisma.customerPhoneCode.findFirst({
      where: { tenantId: store.tenantId, phone, usedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' },
    });
    const wrong = new BadRequestException('Código errado ou vencido. Peça um novo código.');
    if (!row || row.attempts >= CODE_MAX_ATTEMPTS) throw wrong;
    // Conta a tentativa antes de conferir (duas tentativas ao mesmo tempo não passam do limite).
    const counted = await this.prisma.customerPhoneCode.updateMany({
      where: { id: row.id, usedAt: null, attempts: { lt: CODE_MAX_ATTEMPTS } },
      data: { attempts: { increment: 1 } },
    });
    if (!counted.count || !sameHash(row.codeHash, hashCode(code.trim(), store.tenantId, phone, customerSecret()))) throw wrong;
    const used = await this.prisma.customerPhoneCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } });
    if (!used.count) throw wrong;
    return { token: customerToken(store.tenantId, phone, customerSecret(), now), profile: await this.profileOf(store.tenantId, phone) };
  }

  private async session(slug: string, token: string | undefined) {
    const store = await this.store(slug);
    const phone = readCustomerToken(token, store.tenantId, customerSecret());
    if (!phone) throw new UnauthorizedException('Confirme seu WhatsApp de novo.');
    return { tenantId: store.tenantId, phone };
  }

  private async profileOf(tenantId: string, phone: string) {
    const c = await this.prisma.customer.findUnique({
      where: { tenantId_phone: { tenantId, phone } },
      select: { name: true, birthDay: true, birthMonth: true, marketingConsent: true },
    });
    return {
      phone,
      registered: !!c,
      name: c?.name ?? '',
      birthDay: c?.birthDay ?? null,
      birthMonth: c?.birthMonth ?? null,
      marketing: c?.marketingConsent ?? null,
    };
  }

  async profile(slug: string, token: string | undefined) {
    const s = await this.session(slug, token);
    return this.profileOf(s.tenantId, s.phone);
  }

  /** Cria ou atualiza o cadastro do cliente confirmado (sem duplicar: um cliente por loja e número). */
  async saveProfile(slug: string, token: string | undefined, input: ProfileInput) {
    const s = await this.session(slug, token);
    const birthday = birthdayData(input.birthDay, input.birthMonth);
    const name = input.name.trim();
    await withUniqueRetry(() =>
      this.prisma.$transaction(async (tx) => {
        const customer = await tx.customer.upsert({
          where: { tenantId_phone: { tenantId: s.tenantId, phone: s.phone } },
          create: { tenantId: s.tenantId, phone: s.phone, name, ...birthday },
          update: { name, ...birthday },
        });
        await applyConsent(tx, customer, input.marketingOptIn, input.source);
      }),
    );
    return this.profileOf(s.tenantId, s.phone);
  }
}
