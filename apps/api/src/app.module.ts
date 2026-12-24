import { ComissaoModule } from './comissao/comissao.module';
import { VendasModule } from './vendas/vendas.module';
import { UploadsModule } from './uploads/uploads.module';
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { ClientIpThrottlerGuard } from './core/client-ip-throttler.guard';
import { ConfigModule } from '@nestjs/config';
import { AccessModule } from './access/access.module';
import { AdminModule } from './admin/admin.module';
import { AuthModule } from './auth/auth.module';
import { CoreModule } from './core/core.module';
import { HealthController } from './health/health.controller';
import { CardapioModule } from './cardapio/cardapio.module';
import { EntregasModule } from './entregas/entregas.module';
import { CourierAppModule } from './entregas/courier-app.module';
import { DonoModule } from './dono/dono.module';
import { EquipeModule } from './equipe/equipe.module';
import { GestaoModule } from './gestao/gestao.module';
import { EstoqueModule } from './estoque/estoque.module';
import { PaymentsModule } from './payments/payments.module';
import { WhatsappModule } from './whatsapp/whatsapp.module';
import { BusinessModulesModule } from './modules/business-modules.module';
import { PrismaModule } from './prisma/prisma.module';
import { TenantModule } from './tenant/tenant.module';
import { TrafegoModule } from './trafego/trafego.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    PrismaModule,
    CoreModule,
    AuthModule,
    AccessModule,
    AdminModule,
    TenantModule,
    EquipeModule,
    BusinessModulesModule,
    PaymentsModule,
    ComissaoModule,
    VendasModule,
    WhatsappModule,
    UploadsModule,
    CardapioModule,
    EntregasModule,
    CourierAppModule,
    GestaoModule,
    DonoModule,
    EstoqueModule,
    TrafegoModule,
    // Limite geral generoso; rotas públicas sensíveis têm limite próprio (@Throttle).
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: process.env.NODE_ENV === 'test' ? 10_000 : 300 }]),
  ],
  controllers: [HealthController],
  providers: [{ provide: APP_GUARD, useClass: ClientIpThrottlerGuard }],
})
export class AppModule {}
