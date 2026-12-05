import { BadRequestException, Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { MODULES } from '@delivery360/shared';
import { CurrentTenant, CurrentUser, RequireModule, StaffOnly, TenantRoles } from '../access/access.decorators';
import type { AuthUser, TenantContext } from '../access/access.types';
import { trafficReportPdf } from './report-pdf';
import { AdCampaignDto, AdMetricsDto, ImportCsvDto, MetaAccountDto, MetaSyncDto, MonthQuery, ReportQuery } from './trafego.dto';
import { monthRange, TrafegoService } from './trafego.service';

const UUID = new ParseUUIDPipe();

async function sendPdf(service: TrafegoService, res: Response, tenantId: string, month: string) {
  const { from, to } = monthRange(month);
  const [report, store] = await Promise.all([service.report(tenantId, from, to), service.storeName(tenantId)]);
  const pdf = await trafficReportPdf(store, month, report);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="campanhas-${month}.pdf"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.end(pdf);
}

/** O que o dono e o gerente veem: o resultado das campanhas (só leitura). */
@RequireModule('trafego')
@TenantRoles('OWNER', 'MANAGER')
@Controller('trafego')
export class TrafegoController {
  constructor(private readonly trafego: TrafegoService) {}

  @Get('status')
  status(@CurrentTenant() t: TenantContext) {
    return { module: MODULES.trafego.code, tenantId: t.tenantId, ok: true };
  }

  @Get('resultados')
  results(@CurrentTenant() t: TenantContext, @Query() q: ReportQuery) {
    return this.trafego.report(t.tenantId, q.from, q.to);
  }

  @Get('relatorio.pdf')
  pdf(@CurrentTenant() t: TenantContext, @Query() q: MonthQuery, @Res() res: Response) {
    return sendPdf(this.trafego, res, t.tenantId, q.month);
  }
}

/** Equipe Restora360: cadastra as campanhas de cada loja e lança os números do anúncio. */
@StaffOnly()
@Controller('admin/trafego')
export class AdminTrafegoController {
  constructor(private readonly trafego: TrafegoService) {}

  @Get(':tenantId/campanhas')
  list(@CurrentUser() u: AuthUser, @Param('tenantId', UUID) tenantId: string) {
    return this.trafego.list(u, tenantId);
  }

  @Post(':tenantId/campanhas')
  create(@CurrentUser() u: AuthUser, @Param('tenantId', UUID) tenantId: string, @Body() dto: AdCampaignDto) {
    return this.trafego.create(u, tenantId, dto);
  }

  @Put(':tenantId/meta')
  metaAccount(@CurrentUser() u: AuthUser, @Param('tenantId', UUID) tenantId: string, @Body() dto: MetaAccountDto) {
    return this.trafego.setMetaAccount(u, tenantId, dto.adAccountId);
  }

  @Get(':tenantId/meta/campanhas')
  metaCampaigns(@CurrentUser() u: AuthUser, @Param('tenantId', UUID) tenantId: string) {
    return this.trafego.metaCampaigns(u, tenantId);
  }

  @Post(':tenantId/meta/sincronizar')
  metaSync(@CurrentUser() u: AuthUser, @Param('tenantId', UUID) tenantId: string, @Body() dto: MetaSyncDto) {
    if (dto.from && dto.to && dto.from > dto.to) throw new BadRequestException('A data de início é depois do fim.');
    return this.trafego.syncMetaFor(u, tenantId, dto.from, dto.to);
  }

  @Post(':tenantId/importar')
  importCsv(@CurrentUser() u: AuthUser, @Param('tenantId', UUID) tenantId: string, @Body() dto: ImportCsvDto) {
    return this.trafego.importCsv(u, tenantId, dto.csv);
  }

  @Get(':tenantId/resultados')
  async results(@CurrentUser() u: AuthUser, @Param('tenantId', UUID) tenantId: string, @Query() q: ReportQuery) {
    await this.trafego.assertCanManage(u, tenantId);
    return this.trafego.report(tenantId, q.from, q.to);
  }

  @Get(':tenantId/relatorio.pdf')
  async pdf(@CurrentUser() u: AuthUser, @Param('tenantId', UUID) tenantId: string, @Query() q: MonthQuery, @Res() res: Response) {
    await this.trafego.assertCanManage(u, tenantId);
    return sendPdf(this.trafego, res, tenantId, q.month);
  }

  @Put('campanhas/:id')
  update(@CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: AdCampaignDto) {
    return this.trafego.update(u, id, dto);
  }

  @Delete('campanhas/:id')
  remove(@CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.trafego.remove(u, id);
  }

  @Put('campanhas/:id/metricas')
  metrics(@CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: AdMetricsDto) {
    return this.trafego.saveMetrics(u, id, dto.rows);
  }

  @Delete('campanhas/:id/metricas/:date')
  removeMetric(@CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Param('date') date: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: true };
    return this.trafego.removeMetric(u, id, date);
  }
}
