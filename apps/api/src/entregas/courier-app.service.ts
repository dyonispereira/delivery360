import { BadRequestException, ConflictException, ForbiddenException, HttpException, HttpStatus, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { formatCpf, isPinFormat, isValidCpf, maskCpf, newPinProblem, normalizeCpf } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { isModuleActive } from '../access/access.rules';
import { canSendCode, customerSecret, hashCode, newCode, sameHash } from '../cardapio/customer-session';
import { whatsappNumber } from '../whatsapp/order-messages';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import {
  FREE_FAILURES,
  RESET_MAX_ATTEMPTS,
  RESET_TTL_MS,
  SESSION_IDLE_MS,
  hashToken,
  liveFailures,
  lockMs,
  newSessionToken,
  temporaryPin,
  waitText,
} from './courier-auth-rules';

const ROUNDS = 10;
const DAY = 86_400_000;
/** Mesma resposta para CPF sem cadastro e senha errada (não revela quem tem conta). */
const WRONG = 'CPF ou senha incorretos.';
const ENDED = 'Sua sessão terminou. Entre de novo com CPF e senha.';
/** Hash de mentira: CPF sem cadastro leva o mesmo tempo para responder. */
const DUMMY_HASH = bcrypt.hashSync('000000-motoboy', ROUNDS);

type Db = PrismaService;

/**
 * App Restora360 Motoboy: entrada com CPF e senha de 6 números (endereço fixo /entregador),
 * ao lado do link secreto de sempre. Depois de entrar, o motoboy usa as mesmas telas e regras do
 * link (mesmos registros de pedido, retirada e entrega): aqui só se descobre qual é o motoboy.
 */
@Injectable()
export class CourierAppService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly whatsapp: WhatsappService,
  ) {}

  // ---------- Loja (dono e gerente) ----------

  /** Quem já tem acesso ao app nesta loja (CPF e se ainda falta trocar a senha provisória). */
  async accessList(tenantId: string) {
    const couriers = await this.prisma.courier.findMany({
      where: { tenantId, accountId: { not: null } },
      select: { id: true, account: { select: { cpf: true, mustChangePin: true, pinChangedAt: true } } },
    });
    return couriers.map((c) => ({
      courierId: c.id,
      cpf: formatCpf(c.account!.cpf),
      status: c.account!.mustChangePin ? ('PENDING' as const) : ('ACTIVE' as const),
    }));
  }

  /**
   * Libera o app para um motoboy da loja pelo CPF. CPF novo: cria o acesso com senha provisória
   * (mostrada uma vez para a loja). CPF que já usa o app em outra loja: só liga, e ele entra com a
   * senha que já tem (esta loja não troca a senha de quem trabalha para outra).
   */
  async grantAccess(tenantId: string, userId: string, courierId: string, rawCpf: string) {
    const cpf = normalizeCpf(rawCpf);
    if (!isValidCpf(cpf)) throw new BadRequestException('CPF inválido. Confira os 11 números.');
    const courier = await this.ownCourier(tenantId, courierId);
    if (!courier.active) throw new BadRequestException('Ative o motoboy antes de liberar o app.');

    const result = await this.prisma.$transaction(async (tx) => {
      let account = await tx.courierAccount.findUnique({ where: { cpf } });
      if (account) {
        const sameStore = await tx.courier.findFirst({ where: { tenantId, accountId: account.id, id: { not: courierId } }, select: { name: true } });
        if (sameStore) throw new ConflictException(`Este CPF já está ligado ao motoboy ${sameStore.name} nesta loja.`);
      }
      const elsewhere = account ? await this.activeLinksElsewhere(tx, account.id, tenantId) : 0;
      let tempPin: string | null = null;
      if (!account) {
        tempPin = temporaryPin();
        account = await tx.courierAccount.create({ data: { cpf, pinHash: await bcrypt.hash(tempPin, ROUNDS), mustChangePin: true } });
      } else if (!elsewhere) {
        // Só esta loja usa este acesso: senha provisória nova e as sessões antigas acabam.
        tempPin = temporaryPin();
        await tx.courierAccount.update({ where: { id: account.id }, data: { pinHash: await bcrypt.hash(tempPin, ROUNDS), mustChangePin: true } });
        await tx.courierSession.updateMany({ where: { accountId: account.id, revokedAt: null }, data: { revokedAt: new Date() } });
      }
      await tx.courier.update({ where: { id: courierId }, data: { accountId: account.id } });
      await this.audit.log({ tenantId, userId, action: 'courier.app_access', entity: 'courier', entityId: courierId, after: { cpf: maskCpf(cpf), newPin: !!tempPin } }, tx);
      return { tempPin, reused: !tempPin };
    });
    await this.clearGuard(`cpf:${cpf}`);
    return { cpf: formatCpf(cpf), ...result };
  }

  /** "Gerar senha provisória": para quem esqueceu e não recebe o código no WhatsApp. */
  async resetAccess(tenantId: string, userId: string, courierId: string) {
    const courier = await this.ownCourier(tenantId, courierId);
    if (!courier.accountId) throw new BadRequestException('Este motoboy ainda não tem acesso ao app.');
    const accountId = courier.accountId;
    if (await this.activeLinksElsewhere(this.prisma, accountId, tenantId)) {
      throw new ConflictException('Este motoboy também usa o app em outra loja. Para trocar a senha, ele toca em "Esqueci minha senha" no app.');
    }
    const tempPin = temporaryPin();
    const account = await this.prisma.$transaction(async (tx) => {
      const a = await tx.courierAccount.update({ where: { id: accountId }, data: { pinHash: await bcrypt.hash(tempPin, ROUNDS), mustChangePin: true } });
      await tx.courierSession.updateMany({ where: { accountId, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.log({ tenantId, userId, action: 'courier.app_reset', entity: 'courier', entityId: courierId }, tx);
      return a;
    });
    await this.clearGuard(`cpf:${account.cpf}`);
    return { cpf: formatCpf(account.cpf), tempPin, reused: false };
  }

  /** Tira o acesso ao app nesta loja (o link secreto continua como está). */
  async revokeAccess(tenantId: string, userId: string, courierId: string) {
    const courier = await this.ownCourier(tenantId, courierId);
    if (!courier.accountId) return { ok: true };
    const accountId = courier.accountId;
    await this.prisma.$transaction(async (tx) => {
      await tx.courier.update({ where: { id: courierId }, data: { accountId: null } });
      // Sem outra loja liberada, as sessões abertas acabam na hora.
      if (!(await this.activeLinksElsewhere(tx, accountId, tenantId))) {
        await tx.courierSession.updateMany({ where: { accountId, revokedAt: null }, data: { revokedAt: new Date() } });
      }
      await this.audit.log({ tenantId, userId, action: 'courier.app_revoke', entity: 'courier', entityId: courierId }, tx);
    });
    return { ok: true };
  }

  // ---------- Motoboy ----------

  async login(rawCpf: string, pin: string, ip: string, now = new Date()) {
    const cpf = normalizeCpf(rawCpf);
    const keys = [`cpf:${cpf}`, `ip:${ip}`];
    await this.assertNotLocked(keys, now);
    const account = isValidCpf(cpf) ? await this.prisma.courierAccount.findUnique({ where: { cpf } }) : null;
    const ok = await bcrypt.compare(isPinFormat(pin) ? pin : '-', account?.pinHash ?? DUMMY_HASH);
    if (!account || !ok) {
      await this.countFailure(`cpf:${cpf}`, FREE_FAILURES.cpf, now);
      await this.countFailure(`ip:${ip}`, FREE_FAILURES.ip, now);
      throw new UnauthorizedException(WRONG);
    }
    await this.clearGuard(`cpf:${cpf}`);
    const links = await this.links(account.id);
    if (!links.length) throw new ForbiddenException('Nenhuma loja liberou seu acesso agora. Fale com a loja.');
    return { ...(await this.openSession(account.id, now)), mustChangePin: account.mustChangePin, links };
  }

  /** Quem está no celular e em quais lojas pode trabalhar agora. */
  async me(token: string | undefined, now = new Date()) {
    const s = await this.session(token, now);
    const links = await this.links(s.accountId);
    if (!links.length) {
      // A loja desativou o motoboy ou tirou o acesso: a sessão acaba.
      await this.prisma.courierSession.update({ where: { id: s.id }, data: { revokedAt: now } });
      throw new UnauthorizedException('Seu acesso foi desativado pela loja. Fale com a loja.');
    }
    return { cpf: maskCpf(s.account.cpf), mustChangePin: s.account.mustChangePin, links };
  }

  /** Troca a senha (obrigatória depois da provisória). As outras sessões acabam; esta continua. */
  async changePin(token: string | undefined, currentPin: string, newPin: string, now = new Date()) {
    const s = await this.session(token, now);
    const key = `cpf:${s.account.cpf}`;
    await this.assertNotLocked([key], now);
    if (!(await bcrypt.compare(isPinFormat(currentPin) ? currentPin : '-', s.account.pinHash))) {
      await this.countFailure(key, FREE_FAILURES.cpf, now);
      throw new BadRequestException('Senha atual errada.');
    }
    const problem = newPinProblem(newPin, currentPin);
    if (problem) throw new BadRequestException(problem);
    await this.prisma.$transaction([
      this.prisma.courierAccount.update({ where: { id: s.accountId }, data: { pinHash: await bcrypt.hash(newPin, ROUNDS), mustChangePin: false, pinChangedAt: now } }),
      this.prisma.courierSession.updateMany({ where: { accountId: s.accountId, revokedAt: null, id: { not: s.id } }, data: { revokedAt: now } }),
    ]);
    return { ok: true };
  }

  async logout(token: string | undefined, now = new Date()) {
    if (!token) return { ok: true };
    await this.prisma.courierSession.updateMany({ where: { tokenHash: hashToken(token), revokedAt: null }, data: { revokedAt: now } });
    return { ok: true };
  }

  /**
   * "Esqueci minha senha": manda um código pelo WhatsApp da loja para o celular que a loja
   * cadastrou para o motoboy. A resposta é sempre a mesma (não revela se o CPF tem acesso).
   */
  async forgot(rawCpf: string, now = new Date()) {
    const generic = { sent: true };
    const cpf = normalizeCpf(rawCpf);
    if (!isValidCpf(cpf)) throw new BadRequestException('CPF inválido. Confira os 11 números.');
    const account = await this.prisma.courierAccount.findUnique({ where: { cpf } });
    if (!account) return generic;
    const recent = await this.prisma.courierResetCode.findMany({
      where: { accountId: account.id, createdAt: { gte: new Date(now.getTime() - DAY) } },
      select: { createdAt: true },
    });
    if (!canSendCode(recent.map((r) => r.createdAt), now)) return generic;
    const couriers = await this.prisma.courier.findMany({
      where: { accountId: account.id, active: true, tenant: { status: 'ACTIVE' } },
      orderBy: { updatedAt: 'desc' },
      select: { tenantId: true, phone: true, tenant: { select: { store: { select: { displayName: true } } } } },
    });
    const code = newCode();
    const row = await this.prisma.courierResetCode.create({
      data: { accountId: account.id, codeHash: hashCode(code, 'motoboy', account.id, customerSecret()), expiresAt: new Date(now.getTime() + RESET_TTL_MS), createdAt: now },
    });
    for (const c of couriers) {
      const to = whatsappNumber(c.phone);
      if (!to) continue;
      try {
        await this.whatsapp.sendFromStore(
          c.tenantId,
          to,
          `🔐 Código para criar uma senha nova no app *Restora360 Motoboy*${c.tenant.store ? ` (${c.tenant.store.displayName})` : ''}: *${code}*\n\nVale por 10 minutos. Não passe este código para ninguém.`,
        );
        return generic;
      } catch {
        /* WhatsApp desta loja fora do ar: tenta a próxima */
      }
    }
    // Não saiu por nenhuma loja: não conta no limite. A tela orienta a pedir a senha provisória à loja.
    await this.prisma.courierResetCode.delete({ where: { id: row.id } });
    return generic;
  }

  /** Confere o código do WhatsApp, grava a senha nova, encerra as sessões antigas e já entra. */
  async reset(rawCpf: string, code: string, newPin: string, now = new Date()) {
    const cpf = normalizeCpf(rawCpf);
    const wrong = new BadRequestException('Código errado ou vencido. Peça um novo código.');
    const account = isValidCpf(cpf) ? await this.prisma.courierAccount.findUnique({ where: { cpf } }) : null;
    if (!account) throw wrong;
    const problem = newPinProblem(newPin);
    if (problem) throw new BadRequestException(problem);
    const row = await this.prisma.courierResetCode.findFirst({
      where: { accountId: account.id, usedAt: null, expiresAt: { gt: now } },
      orderBy: { createdAt: 'desc' },
    });
    if (!row || row.attempts >= RESET_MAX_ATTEMPTS) throw wrong;
    // Conta a tentativa antes de conferir (duas ao mesmo tempo não passam do limite).
    const counted = await this.prisma.courierResetCode.updateMany({
      where: { id: row.id, usedAt: null, attempts: { lt: RESET_MAX_ATTEMPTS } },
      data: { attempts: { increment: 1 } },
    });
    if (!counted.count || !sameHash(row.codeHash, hashCode(code.trim(), 'motoboy', account.id, customerSecret()))) throw wrong;
    const used = await this.prisma.courierResetCode.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } });
    if (!used.count) throw wrong;
    await this.prisma.$transaction([
      this.prisma.courierAccount.update({ where: { id: account.id }, data: { pinHash: await bcrypt.hash(newPin, ROUNDS), mustChangePin: false, pinChangedAt: now } }),
      this.prisma.courierSession.updateMany({ where: { accountId: account.id, revokedAt: null }, data: { revokedAt: now } }),
    ]);
    await this.clearGuard(`cpf:${cpf}`);
    const links = await this.links(account.id);
    if (!links.length) throw new ForbiddenException('Senha trocada, mas nenhuma loja liberou seu acesso agora. Fale com a loja.');
    return { ...(await this.openSession(account.id, now)), mustChangePin: false, links };
  }

  /**
   * Chave interna do motoboy nesta loja, para usar as mesmas regras do link secreto.
   * Confere a sessão, o vínculo com o CPF e a troca da senha provisória; nunca vai para o celular.
   */
  async courierKey(token: string | undefined, courierId: string, now = new Date()) {
    return (await this.courierSession(token, courierId, now)).courier.accessToken;
  }

  /** O motoboy desta loja e a sessão aberta no celular. */
  async courierSession(token: string | undefined, courierId: string, now = new Date()) {
    const s = await this.session(token, now);
    if (s.account.mustChangePin) throw new ForbiddenException('Troque a senha provisória antes de continuar.');
    const courier = await this.prisma.courier.findFirst({ where: { id: courierId, accountId: s.accountId }, select: { id: true, phone: true, accessToken: true } });
    if (!courier) throw new NotFoundException('Loja não encontrada no seu acesso.');
    return { courier, sessionId: s.id };
  }

  // ---------- Auxiliares ----------

  private async ownCourier(tenantId: string, id: string) {
    const courier = await this.prisma.courier.findFirst({ where: { id, tenantId } });
    if (!courier) throw new NotFoundException('Motoboy não encontrado.');
    return courier;
  }

  private activeLinksElsewhere(db: Pick<Db, 'courier'>, accountId: string, tenantId: string) {
    return db.courier.count({ where: { accountId, active: true, tenantId: { not: tenantId }, tenant: { status: 'ACTIVE' } } });
  }

  /** Lojas em que o motoboy pode trabalhar agora: ativo, loja ativa e com o módulo Entregas. */
  private async links(accountId: string) {
    const couriers = await this.prisma.courier.findMany({
      where: { accountId, active: true, tenant: { status: 'ACTIVE' } },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        name: true,
        tenant: { select: { modules: { where: { moduleCode: 'entregas' } }, store: { select: { displayName: true, logoUrl: true } } } },
      },
    });
    return couriers
      .filter((c) => c.tenant.modules.some((m) => isModuleActive(m)))
      .map((c) => ({ courierId: c.id, courierName: c.name, storeName: c.tenant.store?.displayName ?? 'Loja', logoUrl: c.tenant.store?.logoUrl ?? null }));
  }

  private async openSession(accountId: string, now: Date) {
    const session = newSessionToken();
    await this.prisma.courierSession.create({
      data: { accountId, tokenHash: hashToken(session), createdAt: now, lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_IDLE_MS) },
    });
    return { session };
  }

  private async session(token: string | undefined, now: Date) {
    if (!token || token.length > 100) throw new UnauthorizedException(ENDED);
    const s = await this.prisma.courierSession.findUnique({ where: { tokenHash: hashToken(token) }, include: { account: true } });
    if (!s || s.revokedAt || s.expiresAt <= now) throw new UnauthorizedException(ENDED);
    // Cada uso renova a sessão (grava no máximo uma vez por hora).
    if (now.getTime() - s.lastSeenAt.getTime() > 60 * 60_000) {
      await this.prisma.courierSession.update({ where: { id: s.id }, data: { lastSeenAt: now, expiresAt: new Date(now.getTime() + SESSION_IDLE_MS) } });
    }
    return s;
  }

  private async assertNotLocked(keys: string[], now: Date) {
    const guards = await this.prisma.courierLoginGuard.findMany({ where: { key: { in: keys }, lockedUntil: { gt: now } } });
    const until = guards.map((g) => g.lockedUntil!).sort((a, b) => b.getTime() - a.getTime())[0];
    if (until) throw new HttpException(`Muitas tentativas erradas. Espere ${waitText(until, now)} e tente de novo.`, HttpStatus.TOO_MANY_REQUESTS);
  }

  /** Mais um erro na chave (CPF ou origem); depois do limite, trava por um tempo que cresce. */
  private async countFailure(key: string, free: number, now: Date) {
    const current = await this.prisma.courierLoginGuard.findUnique({ where: { key } });
    if (current && !liveFailures(current, now)) await this.prisma.courierLoginGuard.updateMany({ where: { key, updatedAt: current.updatedAt }, data: { failures: 0 } });
    const g = await this.prisma.courierLoginGuard.upsert({ where: { key }, create: { key, failures: 1 }, update: { failures: { increment: 1 } } });
    const wait = lockMs(g.failures, free);
    if (wait) await this.prisma.courierLoginGuard.update({ where: { key }, data: { lockedUntil: new Date(now.getTime() + wait) } });
  }

  private clearGuard(key: string) {
    return this.prisma.courierLoginGuard.deleteMany({ where: { key } });
  }
}
