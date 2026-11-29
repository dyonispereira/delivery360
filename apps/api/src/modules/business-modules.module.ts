import { Module } from '@nestjs/common';
import { CardapioController, EntregasController } from './modules.controllers';

@Module({ controllers: [CardapioController, EntregasController] })
export class BusinessModulesModule {}
