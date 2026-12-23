import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import type { User } from '@prisma/client';
import type { LoginResponse, MeResponse, MeTenant, TwoFactorChallenge } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { activeModuleCodes, passwordStamp } from '../access/access.rules';
import type { JwtPayload } from '../access/access.types';
import { AuditService } from '../core/audit.service';
import { fetchGoogleProfile, googleAuthUrl, googleEnabled, pkceChallenge } from './google-oauth';
import { TwoFactorService } from './two-factor.service';

/** Quanto dura a sessão do app do dono. */
const OWNER_APP_SESSION = '30d';

/**
 * As chaves intermediárias (senha certa, falta o código; ida e volta do Google) são assinadas com segredos
 * diferentes do login. Assim nenhuma delas serve como sessão: o AccessGuard recusa.
 */
const ticketSecret = () => `${process.env.JWT_SECRET}:2fatores`;
const stateSecret = () => `${process.env.JWT_SECRET}:google`;
/** Como a pessoa entrou (vai para o registro de acessos). */
type LoginMethod = 'senha' | 'google';
interface Ticket { sub: string; app: boolean; pw: string; via?: LoginMethod }
/** `uid` preenchido = pessoa já logada ligando o Google à conta; vazio = entrando. */
interface GoogleState { c: string; uid?: string }

const tenantSelect = {
  id: true,
  name: true,
  status: true,
  modules: { select: { moduleCode: true, active: true, startsAt: true, endsAt: true } },
} as const;

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly twoFactor: TwoFactorService,
    private readonly audit: AuditService,
  ) {}

  async login(email: string, password: string, app = false, deviceToken?: string, ip?: string): Promise<LoginResponse | TwoFactorChallenge> {
    const user = await this.prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
    // Mesma mensagem para e-mail e senha errados, para não revelar quem tem conta.
    const ok = user && user.active && (await bcrypt.compare(password, user.passwordHash));
    if (!ok || !user) {
      // Só de conta que existe: e-mail inventado encheria o registro.
      if (user) await this.logFailure(user, user.active ? 'senha errada' : 'conta desativada', ip);
      throw new UnauthorizedException('E-mail ou senha incorretos.');
    }

    return this.proceed(user, app, 'senha', deviceToken, ip);
  }

  private logFailure(user: User, reason: string, ip?: string) {
    return this.audit.log({ userId: user.id, action: 'auth.login_failed', entity: 'user', entityId: user.id, after: { reason, ip } });
  }

  /** Troca a própria senha. Todas as sessões abertas caem; esta recebe uma nova. */
  async changePassword(userId: string, current: string, next: string): Promise<LoginResponse> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    // 400, e não 401: a sessão continua aberta.
    if (!(await bcrypt.compare(current, user.passwordHash))) throw new BadRequestException('Senha atual incorreta.');
    if (Buffer.byteLength(next, 'utf8') > 72) throw new BadRequestException('A senha nova deve ter no máximo 72 caracteres.');
    if (next === current) throw new BadRequestException('A senha nova precisa ser diferente da atual.');
    const passwordHash = await bcrypt.hash(next, 10);
    const { count } = await this.prisma.user.updateMany({ where: { id: userId, passwordHash: user.passwordHash }, data: { passwordHash } });
    if (!count) throw new BadRequestException('A senha acabou de ser trocada. Entre de novo.');
    await this.audit.log({ userId, action: 'user.change_password', entity: 'user', entityId: userId });
    return this.newSession({ ...user, passwordHash }, false);
  }

  /** Senha ou Google conferidos: entra, ou pede o código de quem tem os 2 fatores ligados. */
  private async proceed(user: User, app: boolean, via: LoginMethod, deviceToken?: string, ip?: string): Promise<LoginResponse | TwoFactorChallenge> {
    if (!user.twoFactorEnabledAt || (await this.twoFactor.isTrusted(user, deviceToken))) return this.openSession(user, app, via, ip);
    const ticket: Ticket = { sub: user.id, app, pw: passwordStamp(user.passwordHash), via };
    return { twoFactor: { ticket: await this.jwt.signAsync(ticket, { secret: ticketSecret(), expiresIn: '5m' }) } };
  }

  async verifyTwoFactor(ticket: string, code: string, trust = false, ip?: string): Promise<LoginResponse & { deviceToken?: string }> {
    const expired = () => new UnauthorizedException('O tempo para digitar o código acabou. Volte e entre de novo.');
    const t = await this.jwt.verifyAsync<Ticket>(ticket, { secret: ticketSecret() }).catch(() => { throw expired(); });
    const user = await this.prisma.user.findUnique({ where: { id: t.sub } });
    if (!user?.active || !user.twoFactorEnabledAt || passwordStamp(user.passwordHash) !== t.pw) throw expired();
    try {
      await this.twoFactor.check(user, code);
    } catch (e) {
      await this.logFailure(user, 'código dos 2 fatores errado', ip);
      throw e;
    }
    const res = await this.openSession(user, t.app, t.via ?? 'senha', ip);
    return trust ? { ...res, deviceToken: await this.twoFactor.trustDevice(user) } : res;
  }

  // ---------- Google ----------

  async googleStart(challenge: string, uid?: string) {
    if (!googleEnabled()) throw new BadRequestException('O login pelo Google não está configurado.');
    const state: GoogleState = { c: challenge, ...(uid ? { uid } : {}) };
    return { url: googleAuthUrl(await this.jwt.signAsync(state, { secret: stateSecret(), expiresIn: '10m' }), challenge) };
  }

  /** O pedido tem de voltar no mesmo navegador que começou (só ele tem o `verifier`) e para a mesma finalidade. */
  private async googleProfile(code: string, state: string, verifier: string, uid?: string) {
    const failed = new BadRequestException('O Google não confirmou a entrada. Tente de novo.');
    if (!googleEnabled()) throw failed;
    const s = await this.jwt.verifyAsync<GoogleState>(state, { secret: stateSecret() }).catch(() => null);
    if (!s || s.c !== pkceChallenge(verifier) || s.uid !== uid) throw failed;
    const profile = await fetchGoogleProfile(code, verifier);
    if (!profile) throw failed;
    return profile;
  }

  async googleLogin(code: string, state: string, verifier: string, deviceToken?: string, ip?: string) {
    const profile = await this.googleProfile(code, state, verifier);
    let user = await this.prisma.user.findUnique({ where: { googleSub: profile.sub } });
    if (!user && profile.trustedEmail) {
      // Primeira vez: liga sozinho quando o Google responde pelo e-mail e ele é o mesmo da conta.
      const linked = await this.prisma.user.updateMany({ where: { email: profile.email, googleSub: null, active: true }, data: { googleSub: profile.sub } });
      if (linked.count) {
        user = await this.prisma.user.findUniqueOrThrow({ where: { googleSub: profile.sub } });
        await this.audit.log({ userId: user.id, action: 'google.link', entity: 'user', entityId: user.id, after: { google: profile.email } });
      }
    }
    if (!user || !user.active) {
      throw new UnauthorizedException(`O Google ${profile.email} não está ligado a nenhuma conta. Entre com a senha e ligue em Segurança da conta.`);
    }
    return this.proceed(user, false, 'google', deviceToken, ip);
  }

  async googleLink(userId: string, code: string, state: string, verifier: string) {
    const profile = await this.googleProfile(code, state, verifier, userId);
    const other = await this.prisma.user.findUnique({ where: { googleSub: profile.sub }, select: { id: true } });
    if (other && other.id !== userId) throw new BadRequestException('Este Google já está ligado a outra conta.');
    await this.prisma.user.update({ where: { id: userId }, data: { googleSub: profile.sub } });
    await this.audit.log({ userId, action: 'google.link', entity: 'user', entityId: userId, after: { google: profile.email } });
  }

  async googleUnlink(userId: string) {
    await this.prisma.user.update({ where: { id: userId }, data: { googleSub: null } });
    await this.audit.log({ userId, action: 'google.unlink', entity: 'user', entityId: userId });
  }

  private async openSession(user: User, app: boolean, via: LoginMethod, ip?: string): Promise<LoginResponse> {
    await this.audit.log({ userId: user.id, action: 'auth.login', entity: 'user', entityId: user.id, after: { via, twoFactor: !!user.twoFactorEnabledAt, app, ip } });
    return this.newSession(user, app);
  }

  /** Toda sessão é presa à senha: trocar a senha derruba as que estavam abertas. */
  private async newSession(user: User, app: boolean): Promise<LoginResponse> {
    const payload: JwtPayload = { sub: user.id, staffRole: user.staffRole, pw: passwordStamp(user.passwordHash) };
    // App do dono: sessão longa. A nossa equipe segue com a sessão curta.
    const accessToken = await (app && !user.staffRole ? this.jwt.signAsync(payload, { expiresIn: OWNER_APP_SESSION }) : this.jwt.signAsync(payload));
    return { accessToken, user: await this.me(user.id) };
  }

  /** Dados do usuário logado e dos restaurantes que ele acessa, com os módulos ativos de cada um. */
  async me(userId: string): Promise<MeResponse> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        staffRole: true,
        memberships: { select: { role: true, tenant: { select: tenantSelect } } },
        managedTenants: { select: { tenant: { select: tenantSelect } } },
      },
    });

    const byId = new Map<string, MeTenant>();
    for (const m of user.memberships) {
      byId.set(m.tenant.id, {
        id: m.tenant.id,
        name: m.tenant.name,
        status: m.tenant.status,
        role: m.role,
        activeModules: activeModuleCodes(m.tenant.modules),
      });
    }
    if (user.staffRole === 'ACCOUNT_MANAGER') {
      for (const { tenant } of user.managedTenants) {
        if (byId.has(tenant.id)) continue;
        byId.set(tenant.id, {
          id: tenant.id,
          name: tenant.name,
          status: tenant.status,
          role: null,
          activeModules: activeModuleCodes(tenant.modules),
        });
      }
    }

    return {
      id: user.id,
      name: user.name,
      email: user.email,
      staffRole: user.staffRole,
      tenants: [...byId.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
    };
  }
}
