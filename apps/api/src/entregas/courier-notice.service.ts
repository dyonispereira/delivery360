import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { courierNoticeMessage, type CourierNoticeAdminView, type CourierNoticeKind, type CourierNoticeView } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { WhatsappService } from '../whatsapp/whatsapp.service';
import { CourierPushService } from './courier-push.service';
import type { CourierNoticeDto } from './entregas.dto';

type Db = Pick<PrismaService, 'courierNotice' | 'courierNoticeRead'>;
const DAY_MS = 86_400_000;

/** Avisos que o motoboy vê: os ativos, não vencidos, para todos ou só para ele, dos últimos 60 dias. */
export async function noticesForCourier(db: Db, courier: { id: string; tenantId: string }): Promise<CourierNoticeView[]> {
  const now = new Date();
  const rows = await db.courierNotice.findMany({
    where: {
      tenantId: courier.tenantId,
      active: true,
      createdAt: { gte: new Date(now.getTime() - 60 * DAY_MS) },
      OR: [{ courierId: null }, { courierId: courier.id }],
      AND: [{ OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }],
    },
    orderBy: { createdAt: 'desc' },
    take: 20,
    include: { reads: { where: { courierId: courier.id }, select: { readAt: true } } },
  });
  return rows.map((n) => ({
    id: n.id,
    kind: n.kind as CourierNoticeKind,
    title: n.title,
    body: n.body,
    createdAt: n.createdAt.toISOString(),
    expiresAt: n.expiresAt?.toISOString() ?? null,
    read: n.reads.length > 0,
  }));
}

/** "Entendi": marca o aviso como lido pelo motoboy (repetir não muda nada). */
export async function readCourierNotice(db: Db, courier: { id: string; tenantId: string }, noticeId: string) {
  const notice = await db.courierNotice.findFirst({ where: { id: noticeId, tenantId: courier.tenantId, OR: [{ courierId: null }, { courierId: courier.id }] }, select: { id: true } });
  if (!notice) throw new NotFoundException('Aviso não encontrado.');
  await db.courierNoticeRead.upsert({ where: { noticeId_courierId: { noticeId, courierId: courier.id } }, update: {}, create: { noticeId, courierId: courier.id } });
  return { ok: true };
}

/**
 * Comunicação com os motoboys (item 03): a loja publica avisos, orientações e incentivos/bônus.
 * Aparecem no app do motoboy (com "Entendi" para a loja saber quem leu) e, se pedir, no WhatsApp deles.
 */
@Injectable()
export class CourierNoticeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly whatsapp: WhatsappService,
    private readonly push: CourierPushService,
  ) {}

  async list(tenantId: string): Promise<CourierNoticeAdminView[]> {
    const [rows, couriers] = await Promise.all([
      this.prisma.courierNotice.findMany({
        where: { tenantId, createdAt: { gte: new Date(Date.now() - 90 * DAY_MS) } },
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: { reads: { include: { courier: { select: { name: true } } }, orderBy: { readAt: 'asc' } } },
      }),
      this.prisma.courier.findMany({ where: { tenantId }, select: { id: true, name: true, active: true } }),
    ]);
    const nameOf = new Map(couriers.map((c) => [c.id, c.name]));
    const activeCount = couriers.filter((c) => c.active).length;
    return rows.map((n) => ({
      id: n.id,
      kind: n.kind as CourierNoticeKind,
      title: n.title,
      body: n.body,
      createdAt: n.createdAt.toISOString(),
      expiresAt: n.expiresAt?.toISOString() ?? null,
      active: n.active && (!n.expiresAt || n.expiresAt > new Date()),
      courierId: n.courierId,
      courierName: n.courierId ? (nameOf.get(n.courierId) ?? null) : null,
      userName: n.userName,
      readCount: n.reads.length,
      targetCount: n.courierId ? 1 : activeCount,
      readers: n.reads.map((r) => r.courier.name),
      whatsappSent: n.whatsappSent,
    }));
  }

  async create(tenantId: string, userId: string, dto: CourierNoticeDto) {
    const couriers = await this.prisma.courier.findMany({
      where: { tenantId, active: true, ...(dto.courierId ? { id: dto.courierId } : {}) },
      select: { id: true, name: true, phone: true, accessToken: true },
    });
    if (dto.courierId && !couriers.length) throw new BadRequestException('Motoboy não encontrado ou inativo.');
    // Vence no fim do dia escolhido (horário de Brasília, como os relatórios).
    const expiresAt = dto.expiresOn ? new Date(`${dto.expiresOn}T23:59:59-03:00`) : null;
    if (expiresAt && expiresAt < new Date()) throw new BadRequestException('A data de validade já passou.');
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    const notice = await this.prisma.courierNotice.create({
      data: { tenantId, kind: dto.kind, title: dto.title.trim(), body: dto.body.trim(), courierId: dto.courierId ?? null, expiresAt, userId, userName: user?.name ?? null },
    });
    await this.audit.log({ tenantId, userId, action: 'courier.notice', entity: 'courier_notice', entityId: notice.id, after: { kind: dto.kind, title: notice.title, courierId: notice.courierId, whatsapp: !!dto.whatsapp } });
    void this.push.notice(tenantId, couriers.map((c) => c.id), notice.title).catch(() => 0);
    let whatsappSent: number | null = null;
    if (dto.whatsapp && couriers.length) {
      const store = await this.prisma.store.findUnique({ where: { tenantId }, select: { displayName: true } });
      whatsappSent = await this.whatsapp.sendCourierNotice(tenantId, couriers, (c) =>
        courierNoticeMessage({ kind: dto.kind, title: notice.title, body: notice.body, storeName: store?.displayName ?? 'loja', courierName: c.name, url: c.url }),
      );
      await this.prisma.courierNotice.update({ where: { id: notice.id }, data: { whatsappSent: whatsappSent ?? 0 } });
    }
    return { id: notice.id, whatsappSent, whatsappUnavailable: !!dto.whatsapp && whatsappSent === null };
  }

  /** Tira o aviso do app dos motoboys (continua no histórico da loja). */
  async archive(tenantId: string, userId: string, id: string) {
    const { count } = await this.prisma.courierNotice.updateMany({ where: { id, tenantId }, data: { active: false } });
    if (!count) throw new NotFoundException('Aviso não encontrado.');
    await this.audit.log({ tenantId, userId, action: 'courier.notice_archive', entity: 'courier_notice', entityId: id });
    return { ok: true };
  }
}
