import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { CurrentUser } from '../access/access.decorators';
import type { AuthUser } from '../access/access.types';
import { CatalogCopyDto, CatalogDiffQuery, NetworkCustomersQuery, StoresPeriodQuery } from './my-stores.dto';
import { MyStoresCatalogService } from './my-stores-catalog.service';
import { MyStoresNetworkService } from './my-stores-network.service';
import { MyStoresService } from './my-stores.service';

/**
 * Minhas lojas: as lojas em que a pessoa é dona ou gerente, juntas (só login, sem x-tenant-id).
 * Cada serviço confere o papel e o módulo loja por loja.
 */
@Controller('minhas-lojas')
export class MyStoresController {
  constructor(
    private readonly stores: MyStoresService,
    private readonly network: MyStoresNetworkService,
    private readonly catalog: MyStoresCatalogService,
  ) {}

  @Get('resumo')
  summary(@CurrentUser() user: AuthUser) {
    return this.stores.summary(user.id);
  }

  @Get('comparar')
  compare(@CurrentUser() user: AuthUser, @Query() q: StoresPeriodQuery) {
    return this.network.compare(user.id, q.from, q.to);
  }

  @Get('resultado')
  result(@CurrentUser() user: AuthUser, @Query() q: StoresPeriodQuery) {
    return this.network.result(user.id, q.from, q.to);
  }

  @Get('estoque')
  stock(@CurrentUser() user: AuthUser) {
    return this.network.stock(user.id);
  }

  @Get('clientes')
  customers(@CurrentUser() user: AuthUser, @Query() q: NetworkCustomersQuery) {
    return this.network.customers(user.id, q);
  }

  /** Prévia: o que falta em cada loja para ficar igual à de origem. */
  @Get('cardapio')
  catalogDiff(@CurrentUser() user: AuthUser, @Query() q: CatalogDiffQuery) {
    return this.catalog.diff(user.id, q.origem);
  }

  @Post('cardapio/copiar')
  @HttpCode(200)
  copyCatalog(@CurrentUser() user: AuthUser, @Body() dto: CatalogCopyDto) {
    return this.catalog.copy(user.id, dto);
  }
}
