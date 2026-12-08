import { Controller, Get } from '@nestjs/common';
import { StaffOnly } from '../access/access.decorators';
import { GestaoSyncService } from './gestao-sync.service';

/** Aviso para a equipe: lojas com um evento que não entra no financeiro (e trava os lançamentos seguintes delas). */
@StaffOnly('SUPER_ADMIN')
@Controller('admin/financeiro-travado')
export class FinanceiroTravadoController {
  constructor(private readonly sync: GestaoSyncService) {}

  @Get()
  list() {
    return this.sync.stuck();
  }
}
