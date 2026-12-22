-- AlterTable
ALTER TABLE "point_terminals" ADD COLUMN     "provider" TEXT NOT NULL DEFAULT 'mercadopago';

-- AlterTable
ALTER TABLE "point_charges" ADD COLUMN     "auth_code" TEXT,
ADD COLUMN     "closed_at" TIMESTAMP(3),
ADD COLUMN     "external_charge_id" TEXT,
ADD COLUMN     "nsu" TEXT,
ADD COLUMN     "parent_id" UUID,
ADD COLUMN     "provider" TEXT NOT NULL DEFAULT 'mercadopago',
ADD COLUMN     "received_cents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "request_key" TEXT;

-- CreateTable
CREATE TABLE "stone_accounts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "secret_encrypted" TEXT NOT NULL,
    "secret_last4" TEXT NOT NULL,
    "stone_code" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DISABLED',
    "mode" TEXT NOT NULL DEFAULT 'LIST',
    "webhook_encrypted" TEXT NOT NULL,
    "last_webhook_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stone_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "stone_accounts_tenant_id_key" ON "stone_accounts"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "point_charges_external_charge_id_key" ON "point_charges"("external_charge_id");

-- CreateIndex
CREATE INDEX "point_charges_parent_id_idx" ON "point_charges"("parent_id");

-- CreateIndex
CREATE UNIQUE INDEX "point_charges_tenant_id_request_key_key" ON "point_charges"("tenant_id", "request_key");

-- AddForeignKey
ALTER TABLE "stone_accounts" ADD CONSTRAINT "stone_accounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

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
