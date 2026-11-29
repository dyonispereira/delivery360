import { Module } from '@nestjs/common';
import { AdminTrafegoController, TrafegoController } from './trafego.controller';
import { TrafegoService } from './trafego.service';

/** Módulo Tráfego: campanhas de anúncio rodadas pela equipe Delivery360 e o resultado em pedidos para o restaurante. */
@Module({ controllers: [TrafegoController, AdminTrafegoController], providers: [TrafegoService] })
export class TrafegoModule {}
