import { Body, Controller, Delete, Get, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put, Query, DefaultValuePipe } from '@nestjs/common';
import { CurrentUser, Public, StaffOnly } from '../access/access.decorators';
import type { AuthUser } from '../access/access.types';
import {
  AddTenantUserDto,
  LinkUserStoresDto,
  CreateStaffDto,
  CreateTenantDto,
  SetAccountManagersDto,
  SetModuleDto,
  ModulePriceDto,
  PlanDto,
  SetPlanDto,
  UpdateStaffDto,
  UpdateTenantDto,
  UpdateTenantUserDto,
} from './admin.dto';
import { ResetTwoFactorDto } from '../auth/auth.dto';
import { TwoFactorService } from '../auth/two-factor.service';
import { AdminService } from './admin.service';

/**
 * Painel admin (nossa equipe).
 * Super admin: tudo. Gestor de conta: vê e edita os restaurantes da carteira,
 * sem mexer em plano, módulos, status ou equipe.
 */
@StaffOnly()
@Controller('admin')
export class AdminController {
  constructor(
    private readonly admin: AdminService,
    private readonly twoFactor: TwoFactorService,
  ) {}

  @Get('modules')
  listModules() {
    return this.admin.listModules();
  }

  @StaffOnly('SUPER_ADMIN')
  @Put('modules/:code')
  updateModule(@CurrentUser() actor: AuthUser, @Param('code') code: string, @Body() dto: ModulePriceDto) {
    return this.admin.updateModule(actor, code, dto);
  }

  @Get('plans')
  listPlans() {
    return this.admin.listPlans();
  }

  @StaffOnly('SUPER_ADMIN')
  @Post('plans')
  createPlan(@CurrentUser() actor: AuthUser, @Body() dto: PlanDto) {
    return this.admin.createPlan(actor, dto);
  }

  @StaffOnly('SUPER_ADMIN')
  @Put('plans/:id')
  updatePlan(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PlanDto) {
    return this.admin.updatePlan(actor, id, dto);
  }

  @Get('tenants')
  listTenants(@CurrentUser() actor: AuthUser, @Query('q') q?: string) {
    return this.admin.listTenants(actor, q);
  }

  @StaffOnly('SUPER_ADMIN')
  @Post('tenants')
  createTenant(@CurrentUser() actor: AuthUser, @Body() dto: CreateTenantDto) {
    return this.admin.createTenant(actor, dto);
  }

  @Get('tenants/:id')
  getTenant(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.admin.getTenant(actor, id);
  }

  @Patch('tenants/:id')
  updateTenant(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTenantDto) {
    return this.admin.updateTenant(actor, id, dto);
  }

  @StaffOnly('SUPER_ADMIN')
  @Put('tenants/:id/plan')
  setPlan(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetPlanDto) {
    return this.admin.setPlan(actor, id, dto.planId);
  }

  @StaffOnly('SUPER_ADMIN')
  @Put('tenants/:id/modules/:code')
  setModule(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('code') code: string,
    @Body() dto: SetModuleDto,
  ) {
    return this.admin.setModule(actor, id, code, dto);
  }

  @Post('tenants/:id/users')
  addTenantUser(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AddTenantUserDto) {
    return this.admin.addTenantUser(actor, id, dto);
  }

  @StaffOnly('SUPER_ADMIN')
  @Patch('tenants/:id/users/:userId')
  updateTenantUser(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdateTenantUserDto,
  ) {
    return this.admin.updateTenantUser(actor, id, userId, dto);
  }

  @StaffOnly('SUPER_ADMIN')
  @Get('tenants/:id/users/:userId/stores')
  listUserStores(@Param('id', ParseUUIDPipe) id: string, @Param('userId', ParseUUIDPipe) userId: string) {
    return this.admin.listUserStores(id, userId);
  }

  @StaffOnly('SUPER_ADMIN')
  @Post('tenants/:id/users/:userId/stores')
  linkUserStores(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: LinkUserStoresDto,
  ) {
    return this.admin.linkUserStores(actor, id, userId, dto);
  }

  @Delete('tenants/:id/users/:userId')
  removeTenantUser(
    @CurrentUser() actor: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    return this.admin.removeTenantUser(actor, id, userId);
  }

  @StaffOnly('SUPER_ADMIN')
  @Put('tenants/:id/account-managers')
  setAccountManagers(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: SetAccountManagersDto) {
    return this.admin.setAccountManagers(actor, id, dto.userIds);
  }

  @StaffOnly('SUPER_ADMIN')
  @Get('staff')
  listStaff() {
    return this.admin.listStaff();
  }

  @StaffOnly('SUPER_ADMIN')
  @Post('staff')
  createStaff(@CurrentUser() actor: AuthUser, @Body() dto: CreateStaffDto) {
    return this.admin.createStaff(actor, dto);
  }

  /** Nome, função, acesso (ativo) e senha nova de alguém da equipe. */
  @StaffOnly('SUPER_ADMIN')
  @Patch('staff/:id')
  updateStaff(@CurrentUser() actor: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateStaffDto) {
    return this.admin.updateStaff(actor, id, dto);
  }

  /** Pessoa que perdeu o celular e os códigos de reserva (equipe ou restaurante). */
  @StaffOnly('SUPER_ADMIN')
  @Post('two-factor/reset')
  resetTwoFactor(@CurrentUser() actor: AuthUser, @Body() dto: ResetTwoFactorDto) {
    return this.twoFactor.reset(actor.id, dto.email);
  }

  @StaffOnly('SUPER_ADMIN')
  @Get('audit-logs')
  listAuditLogs(
    @Query('tenantId', new ParseUUIDPipe({ optional: true })) tenantId?: string,
    @Query('take', new DefaultValuePipe(100), ParseIntPipe) take?: number,
    @Query('tipo') kind?: string,
  ) {
    return this.admin.listAuditLogs(tenantId, take, kind === 'acessos' ? 'acessos' : 'mudancas');
  }
}

/** Catálogo público de planos e módulos com preço (site e página de vendas). */
@Public()
@Controller('public/catalog')
export class CatalogController {
  constructor(private readonly admin: AdminService) {}

  @Get()
  catalog() {
    return this.admin.catalog();
  }
}
