import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { TENANT_ROLES, type TeamMember } from '@delivery360/shared';
import type { AuthUser } from '../access/access.types';
import { AuditService } from '../core/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import type { TeamMemberDto } from './equipe.dto';
import { controlsLogin } from './team-rules';

type Tx = Prisma.TransactionClient;

/** Conta que mudou de mãos: Google, aparelhos e 2 fatores de quem usava antes deixam de valer. */
const forgetOldAccess = {
  googleSub: null,
  twoFactorSecret: null,
  twoFactorEnabledAt: null,
  twoFactorLastStep: null,
  twoFactorFails: 0,
  twoFactorLockedUntil: null,
  recoveryCodes: { deleteMany: {} },
  trustedDevices: { deleteMany: {} },
} satisfies Prisma.UserUpdateInput;

@Injectable()
export class EquipeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string, actor: AuthUser): Promise<TeamMember[]> {
    const [rows, who] = await Promise.all([
      this.prisma.membership.findMany({
        where: { tenantId },
        orderBy: { createdAt: 'asc' },
        select: {
          role: true,
          user: { select: { id: true, name: true, email: true, staffRole: true, memberships: { select: { tenantId: true, role: true } } } },
        },
      }),
      this.actor(this.prisma, actor),
    ]);
    return rows
      .map(({ role, user }) => {
        const canEdit = role !== 'OWNER' && !user.staffRole;
        return {
          id: user.id,
          name: user.name,
          email: user.email,
          role,
          me: user.id === actor.id,
          canEdit,
          canEditLogin: canEdit && controlsLogin(who, user.memberships),
        };
      })
      .sort((a, b) => TENANT_ROLES.indexOf(a.role) - TENANT_ROLES.indexOf(b.role) || a.name.localeCompare(b.name, 'pt-BR'));
  }

  /** Cria o acesso. E-mail que já tem conta só é ligado aqui quando este dono já cuida dela em outra loja dele. */
  async add(tenantId: string, actor: AuthUser, dto: TeamMemberDto) {
    const email = dto.email.toLowerCase();
    const passwordHash = dto.password ? await bcrypt.hash(dto.password, 10) : null;
    const needPassword = () => new BadRequestException('Crie uma senha para esta pessoa entrar.');

    const sameLogin = await this.save('Este e-mail já tem uma conta. Atualize a tela e tente de novo.', async (tx) => {
      const found = await this.lockUser(tx, { email });
      let userId: string;
      if (!found) {
        if (!passwordHash) throw needPassword();
        userId = (await tx.user.create({ data: { name: dto.name, email, passwordHash } })).id;
      } else {
        if (found.memberships.some((m) => m.tenantId === tenantId)) throw new ConflictException('Este e-mail já faz parte da equipe.');
        const taken = new ConflictException('Este e-mail já é usado em outro acesso. Use outro e-mail ou fale com a Restora360.');
        if (found.staffRole || !found.active) throw taken;
        if (found.memberships.length) {
          if (!controlsLogin(await this.actor(tx, actor), found.memberships)) throw taken;
        } else {
          // Saiu de todas as lojas e está voltando: recomeça com a senha nova.
          if (!passwordHash) throw needPassword();
          await tx.user.update({ where: { id: found.id }, data: { name: dto.name, passwordHash, ...forgetOldAccess } });
        }
        userId = found.id;
      }
      await tx.membership.create({ data: { userId, tenantId, role: dto.role } });
      await this.audit.log(
        { tenantId, userId: actor.id, action: 'membership.create', entity: 'membership', entityId: userId, after: { name: dto.name, email, role: dto.role } },
        tx,
      );
      return !!found?.memberships.length;
    });
    return { sameLogin, team: await this.list(tenantId, actor) };
  }

  async update(tenantId: string, actor: AuthUser, userId: string, dto: TeamMemberDto) {
    const email = dto.email.toLowerCase();
    const passwordHash = dto.password ? await bcrypt.hash(dto.password, 10) : undefined;
    await this.save('Este e-mail já é usado em outro acesso.', async (tx) => {
      const { user, role } = await this.member(tx, tenantId, userId);
      const emailChanged = email !== user.email;
      if (emailChanged || passwordHash || dto.name !== user.name) {
        if (!controlsLogin(await this.actor(tx, actor), user.memberships)) {
          throw new ForbiddenException('Esta pessoa também entra em outra loja. Aqui dá para mudar só o cargo.');
        }
        await tx.user.update({
          where: { id: userId },
          data: { name: dto.name, email, passwordHash, ...(emailChanged ? forgetOldAccess : {}) },
        });
      }
      await tx.membership.update({ where: { userId_tenantId: { userId, tenantId } }, data: { role: dto.role } });
      await this.audit.log(
        {
          tenantId, userId: actor.id, action: 'membership.update', entity: 'membership', entityId: userId,
          before: { name: user.name, email: user.email, role },
          after: { name: dto.name, email, role: dto.role, passwordChanged: !!passwordHash },
        },
        tx,
      );
    });
    return this.list(tenantId, actor);
  }

  /** Tira o acesso na hora (o guard confere o vínculo a cada pedido). O que a pessoa fez continua no histórico. */
  async remove(tenantId: string, actor: AuthUser, userId: string) {
    await this.prisma.$transaction(async (tx) => {
      const { user, role } = await this.member(tx, tenantId, userId);
      await tx.membership.delete({ where: { userId_tenantId: { userId, tenantId } } });
      await this.audit.log(
        { tenantId, userId: actor.id, action: 'membership.delete', entity: 'membership', entityId: userId, before: { name: user.name, email: user.email, role } },
        tx,
      );
    });
    return this.list(tenantId, actor);
  }

  private async actor(db: Tx, actor: AuthUser) {
    const owned = await db.membership.findMany({ where: { userId: actor.id, role: 'OWNER' }, select: { tenantId: true } });
    return { staffRole: actor.staffRole, ownedTenantIds: owned.map((m) => m.tenantId) };
  }

  /** Trava a conta: ninguém liga a pessoa a outra loja entre a conferência e a gravação. */
  private async lockUser(tx: Tx, where: { id: string } | { email: string }) {
    const user = await tx.user.findUnique({ where, select: { id: true } });
    if (!user) return null;
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${user.id}::uuid FOR UPDATE`;
    return tx.user.findUnique({
      where: { id: user.id },
      select: { id: true, name: true, email: true, active: true, staffRole: true, memberships: { select: { tenantId: true, role: true } } },
    });
  }

  private async member(tx: Tx, tenantId: string, userId: string) {
    const user = await this.lockUser(tx, { id: userId });
    const role = user?.memberships.find((m) => m.tenantId === tenantId)?.role;
    if (!user || !role) throw new NotFoundException('Esta pessoa não faz parte da equipe.');
    if (role === 'OWNER' || user.staffRole) throw new ForbiddenException('O acesso do dono só muda com a equipe Restora360.');
    return { user, role };
  }

  private async save<T>(duplicated: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await this.prisma.$transaction(work);
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ConflictException(duplicated);
      throw err;
    }
  }
}
