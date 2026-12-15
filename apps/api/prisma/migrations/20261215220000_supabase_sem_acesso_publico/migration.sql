-- Fecha o banco para a Data API do Supabase (PostgREST).
--
-- No Supabase, toda tabela criada no schema public fica acessível pela chave pública "anon"
-- (e por "authenticated"), que qualquer um pode ver em um site. O Restora360 não usa a Data API:
-- a API conecta direto no banco como dono das tabelas. Então:
--   1. tira todas as permissões de anon/authenticated no schema public (tabelas, sequências e funções),
--      inclusive das tabelas que forem criadas depois;
--   2. liga o RLS (segurança por linha) em todas as tabelas do dono atual. Sem regra (policy) nenhuma,
--      quem não é dono não vê nada. O dono (a API) não é afetado, porque o RLS não vale para o dono
--      da tabela (não usamos FORCE).
--
-- Fora do Supabase (desenvolvimento, testes, CI) os papéis anon/authenticated não existem e o passo 1 é pulado.
-- Tabela de outro dono é só avisada (NOTICE), para nunca travar a API.

DO $$
DECLARE
  r record;
  supa boolean := EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated');
BEGIN
  IF supa THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated';
  END IF;

  FOR r IN
    SELECT c.relname, pg_get_userbyid(c.relowner) AS owner
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
  LOOP
    IF r.owner = current_user THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.relname);
    ELSE
      RAISE NOTICE 'RLS não ligado em % (dono %, migração rodou como %)', r.relname, r.owner, current_user;
    END IF;
  END LOOP;
END $$;
