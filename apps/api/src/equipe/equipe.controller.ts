import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { CurrentTenant, CurrentUser, TenantRoles } from '../access/access.decorators';
import type { AuthUser, TenantContext } from '../access/access.types';
import { TeamMemberDto } from './equipe.dto';
import { EquipeService } from './equipe.service';

const UUID = new ParseUUIDPipe();

/** Equipe da loja: o dono cria os acessos e escolhe o cargo de cada um, sem limite de pessoas em nenhum plano. */
@TenantRoles('OWNER')
@Controller('equipe')
export class EquipeController {
  constructor(private readonly equipe: EquipeService) {}

  @Get()
  list(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser) {
    return this.equipe.list(t.tenantId, u);
  }

  @Post()
  add(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Body() dto: TeamMemberDto) {
    return this.equipe.add(t.tenantId, u, dto);
  }

  @Patch(':userId')
  update(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('userId', UUID) userId: string, @Body() dto: TeamMemberDto) {
    return this.equipe.update(t.tenantId, u, userId, dto);
  }

  @Delete(':userId')
  remove(@CurrentTenant() t: TenantContext, @CurrentUser() u: AuthUser, @Param('userId', UUID) userId: string) {
    return this.equipe.remove(t.tenantId, u, userId);
  }
}
