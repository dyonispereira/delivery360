import { Module } from '@nestjs/common';
import { EstoqueController } from './estoque.controller';
import { StockService } from './stock.service';

/** Estoque: compra, produção, venda pela ficha técnica e contagem. */
@Module({ controllers: [EstoqueController], providers: [StockService], exports: [StockService] })
export class EstoqueModule {}
