import { Module } from '@nestjs/common';
import { AdminTrafegoController, TrafegoController } from './trafego.controller';
import { MetaSyncService } from './meta-sync.service';
import { TrafegoService } from './trafego.service';

/** Módulo Tráfego: campanhas de anúncio rodadas pela equipe Restora360 e o resultado em pedidos para o restaurante. */
@Module({ controllers: [TrafegoController, AdminTrafegoController], providers: [TrafegoService, MetaSyncService] })
export class TrafegoModule {}
