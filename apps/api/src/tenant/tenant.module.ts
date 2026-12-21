import { Module } from '@nestjs/common';
import { TenantController } from './tenant.controller';
import { MyStoresController } from './my-stores.controller';
import { MyStoresService } from './my-stores.service';

@Module({ controllers: [TenantController, MyStoresController], providers: [MyStoresService] })
export class TenantModule {}
