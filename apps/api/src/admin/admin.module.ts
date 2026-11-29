import { Module } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { CommissionAdminService } from './commission-admin.service';
import { CommissionController } from './commission.controller';

@Module({ controllers: [AdminController, CommissionController], providers: [AdminService, CommissionAdminService] })
export class AdminModule {}
