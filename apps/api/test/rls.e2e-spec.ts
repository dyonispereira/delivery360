import { PrismaClient } from '@prisma/client';

process.env.DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgresql://delivery:delivery@localhost:5432/delivery360_test?schema=public';

/**
 * Supabase: toda tabela do schema public precisa de RLS ligado (segunda proteção além do acesso tirado da chave pública).
 * Tabela nova sem RLS faz este teste falhar: repita o bloco de 20261222170000_rls_tabelas_novas numa migração nova.
 */
describe('Banco: RLS em todas as tabelas (e2e)', () => {
  const prisma = new PrismaClient();
  afterAll(() => prisma.$disconnect());

  it('nenhuma tabela do public fica sem RLS', async () => {
    const rows = await prisma.$queryRaw<{ relname: string }[]>`
      SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
      ORDER BY c.relname`;
    expect(rows.map((r) => r.relname)).toEqual([]);
  });
});
