import { Module } from '@nestjs/common';
import { GestaoModule } from '../gestao/gestao.module';
import { TenantController } from './tenant.controller';
import { MyStoresCatalogService } from './my-stores-catalog.service';
import { MyStoresController } from './my-stores.controller';
import { MyStoresNetworkService } from './my-stores-network.service';
import { MyStoresService } from './my-stores.service';

@Module({
  imports: [GestaoModule],
  controllers: [TenantController, MyStoresController],
  providers: [MyStoresService, MyStoresNetworkService, MyStoresCatalogService],
})
export class TenantModule {}
