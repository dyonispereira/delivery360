import { Controller, Get } from '@nestjs/common';
import { CurrentUser } from '../access/access.decorators';
import type { AuthUser } from '../access/access.types';
import { MyStoresService } from './my-stores.service';

/** Minhas lojas: resumo somado das lojas em que a pessoa é dona ou gerente (só login, sem x-tenant-id). */
@Controller('minhas-lojas')
export class MyStoresController {
  constructor(private readonly stores: MyStoresService) {}

  @Get('resumo')
  summary(@CurrentUser() user: AuthUser) {
    return this.stores.summary(user.id);
  }
}
