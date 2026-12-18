/**
 * Cria a franquia simulada "Pizza Cerrado" (6 unidades em MT, ~3 meses) no banco de DATABASE_URL.
 * Leve e sob demanda: cada unidade é criada uma vez (já existe = pula) e pode rodar sozinha, em processos separados,
 * para caber nos 512 MB do Render grátis.
 *
 * Uso:
 *   node dist/simulation/franquia-run.js                # todas as que faltam, uma depois da outra
 *   node dist/simulation/franquia-run.js sinop          # só uma (pelo fim do link: cuiaba, sinop, sorriso...)
 *   node dist/simulation/franquia-run.js --listar       # lista as unidades
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { GestaoSyncService } from '../gestao/gestao-sync.service';
import { GestaoService } from '../gestao/gestao.service';
import { PessoasService } from '../gestao/pessoas.service';
import { PrismaService } from '../prisma/prisma.service';
import { seedPassword } from '../config/env';
import { FRANQUIA_EMAIL, FRANQUIA_UNITS, franquiaUnit } from './franquia';
import { simulatePizzaria } from './pizzaria';
import { disableBackgroundJobs } from '../config/background-jobs';

// Script avulso: sobe os serviços só para criar a loja; filas e sincronizações ficam com a API.
disableBackgroundJobs();

async function main() {
  const arg = process.argv[2];
  if (arg === '--listar') {
    for (const u of FRANQUIA_UNITS) console.log(`${u.slug.replace('pizza-cerrado-', '')}\t${u.label}`);
    return;
  }
  const units = arg ? FRANQUIA_UNITS.filter((u) => u.slug === arg || u.slug.endsWith(`-${arg}`)) : FRANQUIA_UNITS;
  if (units.length === 0) throw new Error(`Unidade "${arg}" não existe. Use --listar.`);
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const prisma = app.get(PrismaService, { strict: false });
    const sync = app.get(GestaoSyncService, { strict: false });
    const gestao = app.get(GestaoService, { strict: false });
    const pessoas = app.get(PessoasService, { strict: false });
    const password = seedPassword('SEED_FRANQUIA_PASSWORD', 'franquia123');
    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' });
    for (const base of units) {
      const started = Date.now();
      const created = await simulatePizzaria(
        prisma,
        {
          processPending: (tenantId) => sync.processPending(tenantId),
          upsert: (tenantId, key, e) =>
            prisma.$transaction(async (tx) => {
              await sync.upsert(tx, tenantId, key, e as never);
            }),
          registerPayout: (tenantId, userId, channel, until, paidAt) => gestao.registerPayout(tenantId, userId, channel, until, paidAt),
          payroll: (tenantId, month) => pessoas.payroll(tenantId, month),
          updatePayrollItem: (tenantId, userId, id, dto) => pessoas.updateItem(tenantId, userId, id, dto),
          closePayroll: (tenantId, userId, month) => pessoas.close(tenantId, userId, month),
        },
        { password, unit: franquiaUnit(base, today), log: (m) => console.log(`[franquia ${base.label}] ${m}`) },
      );
      console.log(created ? `[franquia ${base.label}] criada em ${Math.round((Date.now() - started) / 1000)}s` : `[franquia ${base.label}] já existe; nada a fazer.`);
    }
    console.log(`[franquia] Login do dono (todas as unidades): ${FRANQUIA_EMAIL}`);
  } finally {
    await app.close();
  }
}

main().catch((e) => {
  console.error('[franquia] falhou:', e);
  process.exit(1);
});
