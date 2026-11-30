import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { CurrentTenant, CurrentUser, RequireModule, TenantRoles } from '../access/access.decorators';
import type { AuthUser, TenantContext } from '../access/access.types';
import { AbsenceDaysDto, AbsenceDto, EmployeeDto, MonthParam, PayrollItemDto, PeriodQuery, UpdateEmployeeDto } from './gestao.dto';
import { PessoasService } from './pessoas.service';
import { receiptsPdf, reportPdf, reportXlsx, type ReportKind } from './payroll-docs';

const UUID = new ParseUUIDPipe();

/** Gestão de pessoas: funcionários, folgas e folha. Só dono e gerente (salários são sigilosos). */
@RequireModule('gestao')
@TenantRoles('OWNER', 'MANAGER')
@Controller('gestao')
export class PessoasController {
  constructor(private readonly pessoas: PessoasService) {}

  @Get('employees')
  employees(@CurrentTenant() t: TenantContext) {
    return this.pessoas.employees(t.tenantId);
  }

  @Post('employees')
  createEmployee(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: EmployeeDto) {
    return this.pessoas.createEmployee(t.tenantId, u.id, dto);
  }

  @Patch('employees/:id')
  updateEmployee(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: UpdateEmployeeDto) {
    return this.pessoas.updateEmployee(t.tenantId, u.id, id, dto);
  }

  /** Exclui de vez. Se já entrou em folha fechada, a API recusa e a tela sugere desligar. */
  @Delete('employees/:id')
  deleteEmployee(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.pessoas.deleteEmployee(t.tenantId, u.id, id);
  }

  @Get('absences')
  absences(@CurrentTenant() t: TenantContext, @Query() q: PeriodQuery) {
    return this.pessoas.absences(t.tenantId, q.from, q.to);
  }

  @Post('absences')
  createAbsence(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: AbsenceDto) {
    return this.pessoas.createAbsence(t.tenantId, u.id, dto);
  }

  @Post('absences/days')
  createAbsenceDays(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: AbsenceDaysDto) {
    return this.pessoas.createAbsenceDays(t.tenantId, u.id, dto);
  }

  @Delete('absences/:id')
  deleteAbsence(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string) {
    return this.pessoas.deleteAbsence(t.tenantId, u.id, id);
  }

  @Get('payroll/:month')
  payroll(@CurrentTenant() t: TenantContext, @Param() p: MonthParam) {
    return this.pessoas.payroll(t.tenantId, p.month);
  }

  /** Recibos de pagamento (duas vias para assinar). `funcionario` = só o recibo dessa pessoa. */
  @Get('payroll/:month/recibos.pdf')
  async receipts(@CurrentTenant() t: TenantContext, @Param() p: MonthParam, @Res() res: Response, @Query('funcionario', new ParseUUIDPipe({ optional: true })) employeeId?: string) {
    const data = await this.pessoas.payrollDocs(t.tenantId, p.month, true, employeeId);
    send(res, await receiptsPdf(data), 'application/pdf', `recibos-${p.month}.pdf`, 'inline');
  }

  /** Relatório da folha para o dono: `tipo` analitico (uma linha por pessoa) ou detalhado (rubricas e ocorrências). */
  @Get('payroll/:month/relatorio.pdf')
  async reportPdf(@CurrentTenant() t: TenantContext, @Param() p: MonthParam, @Res() res: Response, @Query('tipo') tipo?: string) {
    const kind = reportKind(tipo);
    const data = await this.pessoas.payrollDocs(t.tenantId, p.month, false);
    send(res, await reportPdf(data, kind), 'application/pdf', `folha-${p.month}-${kind}.pdf`, 'inline');
  }

  @Get('payroll/:month/relatorio.xlsx')
  async reportXlsx(@CurrentTenant() t: TenantContext, @Param() p: MonthParam, @Res() res: Response, @Query('tipo') tipo?: string) {
    const kind = reportKind(tipo);
    const data = await this.pessoas.payrollDocs(t.tenantId, p.month, false);
    send(res, await reportXlsx(data, kind), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `folha-${p.month}-${kind}.xlsx`, 'attachment');
  }

  @Patch('payroll/items/:id')
  updateItem(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('id', UUID) id: string, @Body() dto: PayrollItemDto) {
    return this.pessoas.updateItem(t.tenantId, u.id, id, dto);
  }

  @Post('payroll/:month/close')
  @HttpCode(200)
  close(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param() p: MonthParam) {
    return this.pessoas.close(t.tenantId, u.id, p.month);
  }

  @Post('payroll/:month/reopen')
  @HttpCode(200)
  reopen(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param() p: MonthParam) {
    return this.pessoas.reopen(t.tenantId, u.id, p.month);
  }
}

function reportKind(tipo?: string): ReportKind {
  if (!tipo || tipo === 'analitico') return 'analitico';
  if (tipo === 'detalhado') return 'detalhado';
  throw new BadRequestException('Tipo de relatório inválido (use analitico ou detalhado).');
}

function send(res: Response, body: Buffer, type: string, filename: string, disposition: 'inline' | 'attachment') {
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Disposition', `${disposition}; filename="${filename}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.end(body);
}
