import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser, StaffOnly } from '../access/access.decorators';
import type { AuthUser } from '../access/access.types';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsappDailyReportService } from './whatsapp-daily-report.service';

const UUID = new ParseUUIDPipe();

/** Informe diário (equipe Restora360): prévia do PNG, situação e envio manual para homologar. */
@StaffOnly()
@Controller('admin/informe-diario')
export class DailyReportController {
  constructor(
    private readonly reports: WhatsappDailyReportService,
    private readonly prisma: PrismaService,
  ) {}

  /** Super admin vê todas as lojas; gestor de conta só as da carteira dele. */
  private async assertCanManage(actor: AuthUser, tenantId: string) {
    const scope = actor.staffRole === 'SUPER_ADMIN' ? {} : { accountManagers: { some: { userId: actor.id } } };
    const found = await this.prisma.tenant.findFirst({ where: { id: tenantId, ...scope }, select: { id: true } });
    if (!found) throw new NotFoundException('Restaurante não encontrado.');
  }

  @Get(':tenantId')
  async status(@CurrentUser() u: AuthUser, @Param('tenantId', UUID) tenantId: string) {
    await this.assertCanManage(u, tenantId);
    return this.reports.status(tenantId);
  }

  /** Só gera a imagem (não envia nada). `?data=AAAA-MM-DD`, padrão = ontem. */
  @Get(':tenantId/previa.png')
  async preview(@CurrentUser() u: AuthUser, @Param('tenantId', UUID) tenantId: string, @Query('data') day: string | undefined, @Res() res: Response) {
    await this.assertCanManage(u, tenantId);
    const png = await this.reports.image(tenantId, day || this.reports.yesterday());
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(png);
  }

  /** Envia ao número autorizado da loja. Repetir o mesmo dia não reenvia. */
  @Post(':tenantId/enviar')
  async send(@CurrentUser() u: AuthUser, @Param('tenantId', UUID) tenantId: string, @Body() body: { data?: string }) {
    await this.assertCanManage(u, tenantId);
    return this.reports.deliver(tenantId, typeof body?.data === 'string' && body.data ? body.data : this.reports.yesterday());
  }
}
