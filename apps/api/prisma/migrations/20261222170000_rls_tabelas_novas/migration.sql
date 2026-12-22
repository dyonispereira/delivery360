-- Liga o RLS (segurança por linha) nas tabelas criadas depois da migração 20261215220000_supabase_sem_acesso_publico.
--
-- Aquela migração tirou o acesso da chave pública (anon/authenticated) inclusive das tabelas futuras, mas só ligou o
-- RLS nas tabelas que existiam naquele dia. As tabelas novas (fiado, chat da entrega, conta do motoboy, comissões
-- do vendedor etc.) ficaram sem essa segunda proteção, e o painel do Supabase acusa "RLS desabilitado".
-- Mesmo bloco de antes: idempotente, só mexe no que está sem RLS. A API (dona das tabelas) não é afetada.

DO $$
DECLARE
  r record;
  supa boolean := EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated');
BEGIN
  IF supa THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated';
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
