-- CreateTable
CREATE TABLE "point_terminals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "account_id" TEXT NOT NULL,
    "store_id" TEXT,
    "pos_id" TEXT,
    "name" TEXT NOT NULL,
    "terminal_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "point_terminals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "point_charges" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "terminal_id" UUID,
    "amount_cents" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "detail" TEXT,
    "external_id" TEXT,
    "card_brand" TEXT,
    "installments" INTEGER,
    "paid_at" TIMESTAMP(3),
    "order_id" UUID,
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "point_charges_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "point_terminals_tenant_id_terminal_id_key" ON "point_terminals"("tenant_id", "terminal_id");

-- CreateIndex
CREATE UNIQUE INDEX "point_charges_external_id_key" ON "point_charges"("external_id");

-- CreateIndex
CREATE INDEX "point_charges_tenant_id_created_at_idx" ON "point_charges"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "point_charges_order_id_idx" ON "point_charges"("order_id");

-- AddForeignKey
ALTER TABLE "point_terminals" ADD CONSTRAINT "point_terminals_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_charges" ADD CONSTRAINT "point_charges_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "point_charges" ADD CONSTRAINT "point_charges_terminal_id_fkey" FOREIGN KEY ("terminal_id") REFERENCES "point_terminals"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- RLS nas tabelas novas (mesmo bloco de 20261222170000_rls_tabelas_novas).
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
