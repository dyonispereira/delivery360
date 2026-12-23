import { BadRequestException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import * as bcrypt from 'bcryptjs';
import type { User } from '@prisma/client';
import type { AccountSecurity } from '@delivery360/shared';
import { passwordStamp } from '../access/access.rules';
import { AuditService } from '../core/audit.service';
import { open, seal } from '../payments/secret-box';
import { PrismaService } from '../prisma/prisma.service';
import { googleEnabled } from './google-oauth';
import { cleanRecoveryCode, matchTotp, newRecoveryCode, newTotpSecret, totpUri } from './totp';

const RECOVERY_CODES = 10;
const TRUST_DAYS = 30;
const MAX_FAILS = 5;
const LOCK_MINUTES = 15;
const sha = (v: string) => createHash('sha256').update(v).digest('hex');

/** 2 fatores: código do app autenticador, códigos de reserva e aparelhos em que o código não é pedido por 30 dias. */
@Injectable()
export class TwoFactorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async status(userId: string): Promise<AccountSecurity> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        email: true,
        googleSub: true,
        twoFactorEnabledAt: true,
        _count: { select: { recoveryCodes: { where: { usedAt: null } }, trustedDevices: { where: { expiresAt: { gt: new Date() } } } } },
      },
    });
    return {
      email: user.email,
      twoFactor: {
        enabled: !!user.twoFactorEnabledAt,
        since: user.twoFactorEnabledAt?.toISOString() ?? null,
        recoveryLeft: user._count.recoveryCodes,
        trustedDevices: user._count.trustedDevices,
      },
      google: { available: googleEnabled(), linked: !!user.googleSub },
    };
  }

  /** Quem está com a sessão aberta ainda precisa da senha para mexer na segurança. 400, e não 401: a sessão continua. */
  private async withPassword(userId: string, password: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (!(await bcrypt.compare(password, user.passwordHash))) throw new BadRequestException('Senha incorreta.');
    return user;
  }

  /** Gera o segredo e devolve para o QR. Só passa a valer depois do primeiro código certo (`enable`). */
  async setup(userId: string, password: string) {
    const user = await this.withPassword(userId, password);
    const secret = newTotpSecret();
    const { count } = await this.prisma.user.updateMany({ where: { id: userId, twoFactorEnabledAt: null }, data: { twoFactorSecret: seal(secret), twoFactorLastStep: null } });
    if (!count) throw new BadRequestException('Os 2 fatores já estão ligados.');
    return { secret, uri: totpUri(secret, user.email) };
  }

  async enable(userId: string, code: string) {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (user.twoFactorEnabledAt) throw new BadRequestException('Os 2 fatores já estão ligados.');
    if (!user.twoFactorSecret) throw new BadRequestException('Comece de novo: leia o QR code no app autenticador.');
    const step = matchTotp(open(user.twoFactorSecret), code.trim());
    if (step === null) throw new BadRequestException('Código errado ou vencido. Digite o que aparece agora no app.');
    const { count } = await this.prisma.user.updateMany({
      where: { id: userId, twoFactorEnabledAt: null, twoFactorSecret: user.twoFactorSecret },
      data: { twoFactorEnabledAt: new Date(), twoFactorLastStep: step, twoFactorFails: 0, twoFactorLockedUntil: null },
    });
    if (!count) throw new BadRequestException('Comece de novo: leia o QR code no app autenticador.');
    await this.audit.log({ userId, action: 'two_factor.enable', entity: 'user', entityId: userId });
    return { recoveryCodes: await this.newCodes(userId) };
  }

  private async newCodes(userId: string) {
    const codes = Array.from({ length: RECOVERY_CODES }, newRecoveryCode);
    await this.prisma.$transaction([
      this.prisma.recoveryCode.deleteMany({ where: { userId } }),
      this.prisma.recoveryCode.createMany({ data: codes.map((c) => ({ userId, codeHash: sha(cleanRecoveryCode(c)) })) }),
    ]);
    return codes;
  }

  async renewCodes(userId: string, password: string, code: string) {
    await this.check(await this.withPassword(userId, password), code);
    await this.audit.log({ userId, action: 'two_factor.recovery_codes', entity: 'user', entityId: userId });
    return { recoveryCodes: await this.newCodes(userId) };
  }

  async disable(userId: string, password: string, code: string) {
    await this.check(await this.withPassword(userId, password), code);
    await this.clear(userId);
    await this.audit.log({ userId, action: 'two_factor.disable', entity: 'user', entityId: userId });
  }

  /** Perdeu o celular e os códigos de reserva: o super admin desliga, depois de confirmar quem é a pessoa. */
  async reset(actorId: string, email: string) {
    const user = await this.prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
    if (!user) throw new NotFoundException('Nenhuma conta com este e-mail.');
    if (user.id === actorId) throw new BadRequestException('Para a sua própria conta, use a tela Segurança da conta.');
    if (!user.twoFactorEnabledAt) throw new BadRequestException('Esta conta não está com os 2 fatores ligados.');
    await this.clear(user.id);
    await this.audit.log({ userId: actorId, action: 'two_factor.reset', entity: 'user', entityId: user.id, after: { email: user.email } });
    return { name: user.name };
  }

  private async clear(userId: string) {
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: { twoFactorSecret: null, twoFactorEnabledAt: null, twoFactorLastStep: null, twoFactorFails: 0, twoFactorLockedUntil: null },
      }),
      this.prisma.recoveryCode.deleteMany({ where: { userId } }),
      this.prisma.trustedDevice.deleteMany({ where: { userId } }),
    ]);
  }

  /** Confere o código do app ou um código de reserva. Cada um vale uma vez; 5 erros travam por 15 minutos. */
  async check(user: User, input: string) {
    if (!user.twoFactorEnabledAt || !user.twoFactorSecret) throw new BadRequestException('Os 2 fatores não estão ligados.');
    // A tentativa é contada antes de conferir: pedidos ao mesmo tempo não ganham tentativas a mais.
    const now = new Date();
    const slot = await this.prisma.user.updateMany({
      where: { id: user.id, twoFactorFails: { lt: MAX_FAILS }, OR: [{ twoFactorLockedUntil: null }, { twoFactorLockedUntil: { lt: now } }] },
      data: { twoFactorFails: { increment: 1 }, twoFactorLockedUntil: null },
    });
    if (!slot.count) {
      await this.prisma.user.updateMany({
        where: { id: user.id, twoFactorLockedUntil: null },
        data: { twoFactorFails: 0, twoFactorLockedUntil: new Date(now.getTime() + LOCK_MINUTES * 60_000) },
      });
      throw new HttpException(`Muitos códigos errados. Espere ${LOCK_MINUTES} minutos e tente de novo.`, 429);
    }

    const code = input.trim();
    let ok = false;
    const step = matchTotp(open(user.twoFactorSecret), code);
    if (step !== null) {
      const used = await this.prisma.user.updateMany({
        where: { id: user.id, OR: [{ twoFactorLastStep: null }, { twoFactorLastStep: { lt: step } }] },
        data: { twoFactorLastStep: step },
      });
      ok = used.count === 1;
    } else if (cleanRecoveryCode(code).length === 10) {
      const used = await this.prisma.recoveryCode.updateMany({ where: { userId: user.id, codeHash: sha(cleanRecoveryCode(code)), usedAt: null }, data: { usedAt: now } });
      ok = used.count === 1;
    }
    if (!ok) throw new BadRequestException('Código errado, vencido ou já usado. Digite o que aparece agora no app.');
    await this.prisma.user.update({ where: { id: user.id }, data: { twoFactorFails: 0 } });
  }

  async trustDevice(user: User) {
    const token = randomBytes(32).toString('base64url');
    await this.prisma.trustedDevice.deleteMany({ where: { userId: user.id, expiresAt: { lt: new Date() } } });
    await this.prisma.trustedDevice.create({
      data: { userId: user.id, tokenHash: sha(token), passwordStamp: passwordStamp(user.passwordHash), expiresAt: new Date(Date.now() + TRUST_DAYS * 86_400_000) },
    });
    return token;
  }

  async isTrusted(user: User, token?: string) {
    if (!token) return false;
    const device = await this.prisma.trustedDevice.findUnique({ where: { tokenHash: sha(token) } });
    return !!device && device.userId === user.id && device.expiresAt > new Date() && device.passwordStamp === passwordStamp(user.passwordHash);
  }

  async forgetDevices(userId: string) {
    await this.prisma.trustedDevice.deleteMany({ where: { userId } });
  }
}
