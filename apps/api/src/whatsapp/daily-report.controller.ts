import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { StaffOnly } from '../access/access.decorators';
import { WhatsappDailyReportService } from './whatsapp-daily-report.service';

const UUID = new ParseUUIDPipe();

/** Informe diário (equipe Restora360): prévia do PNG, situação e envio manual para homologar. */
@StaffOnly()
@Controller('admin/informe-diario')
export class DailyReportController {
  constructor(private readonly reports: WhatsappDailyReportService) {}

  @Get(':tenantId')
  status(@Param('tenantId', UUID) tenantId: string) {
    return this.reports.status(tenantId);
  }

  /** Só gera a imagem (não envia nada). `?data=AAAA-MM-DD`, padrão = ontem. */
  @Get(':tenantId/previa.png')
  async preview(@Param('tenantId', UUID) tenantId: string, @Query('data') day: string | undefined, @Res() res: Response) {
    const png = await this.reports.image(tenantId, day || this.reports.yesterday());
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, no-store');
    res.end(png);
  }

  /** Envia ao número autorizado da loja. Repetir o mesmo dia não reenvia. */
  @Post(':tenantId/enviar')
  send(@Param('tenantId', UUID) tenantId: string, @Body() body: { data?: string }) {
    return this.reports.deliver(tenantId, typeof body?.data === 'string' && body.data ? body.data : this.reports.yesterday());
  }
}
