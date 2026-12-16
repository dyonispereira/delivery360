import { Module } from '@nestjs/common';
import { CourierPublicController, EntregasManageController } from './entregas.controller';
import { GeocodingService } from './geocoding.service';
import { EntregasService } from './entregas.service';

@Module({
  controllers: [EntregasManageController, CourierPublicController],
  providers: [EntregasService, GeocodingService],
  exports: [EntregasService],
})
export class EntregasModule {}
