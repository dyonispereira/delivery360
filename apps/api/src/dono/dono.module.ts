import { Module } from '@nestjs/common';
import { GestaoModule } from '../gestao/gestao.module';
import { DonoController } from './dono.controller';
import { DonoService } from './dono.service';

/** App do dono no celular (/dono): vendas, lucro, pedidos e alertas do dia. */
@Module({ imports: [GestaoModule], controllers: [DonoController], providers: [DonoService] })
export class DonoModule {}
