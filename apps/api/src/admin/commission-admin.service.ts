import { BadRequestException, Injectable } from '@nestjs/common';
import { commissionLabel } from '@delivery360/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../core/audit.service';
import { CommissionService, platformWalletId } from '../payments/commission.service';
import { PlatformFinanceService } from '../comissao/platform-finance.service';
import type { AuthUser } from '../access/access.types';
import type { CommissionRateDto, TenantCommissionDto } from './commission.dto';

/** Admin: comissão da Restora360 (padrão, por restaurante) e o relatório do que ela tem a receber. */
@Injectable()
export class CommissionAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly commission: CommissionService,
    private readonly finance: PlatformFinanceService,
  ) {}

  async settings() {
    const rate = await this.commission.defaultRate();
    return {
      default: { ...rate, label: commissionLabel(rate) },
      // Sem a carteira no ambiente, o split não é enviado e nenhuma comissão é cobrada.
      wallet: { production: !!platformWalletId(false), sandbox: !!platformWalletId(true) },
    };
  }

  async setDefault(actor: AuthUser, dto: CommissionRateDto) {
    const before = await this.commission.defaultRate();
    const data = { commissionBps: dto.bps, commissionFixedCents: dto.fixedCents };
    await this.prisma.platformSettings.upsert({ where: { id: 'default' }, update: data, create: { id: 'default', ...data } });
    await this.audit.log({ userId: actor.id, action: 'commission.set_default', entity: 'platform_settings', entityId: 'default', before, after: dto });
    return this.settings();
  }

  async setTenant(actor: AuthUser, tenantId: string, dto: TenantCommissionDto) {
    const before = await this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select: { commissionBps: true, commissionFixedCents: true } });
    if (!dto.useDefault && (dto.bps == null || dto.fixedCents == null)) throw new BadRequestException('Informe o percentual e o valor fixo (use 0 para não cobrar).');
    const data = dto.useDefault ? { commissionBps: null, commissionFixedCents: null } : { commissionBps: dto.bps!, commissionFixedCents: dto.fixedCents! };
    await this.prisma.tenant.update({ where: { id: tenantId }, data });
    await this.audit.log({ tenantId, userId: actor.id, action: 'commission.set_tenant', entity: 'tenant', entityId: tenantId, before, after: data });
    const rate = await this.commission.rateFor(tenantId);
    return { ...rate, label: commissionLabel(rate) };
  }

  /**
   * Comissão por restaurante no período (dias em Brasília): split já recebido + o que vai para a fatura mensal.
   * Mesmo cálculo do relatório financeiro da plataforma.
   */
  report(from: string, to: string) {
    return this.finance.report(from, to);
  }
}
