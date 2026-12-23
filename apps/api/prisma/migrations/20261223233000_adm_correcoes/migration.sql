-- AlterTable
ALTER TABLE "sales_charges" ADD COLUMN     "issue" TEXT,
ADD COLUMN     "issue_at" TIMESTAMP(3),
ADD COLUMN     "issue_note" TEXT,
ADD COLUMN     "issue_resolved_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "monthly_discount_cents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "plan_changed_at" TIMESTAMP(3),
ADD COLUMN     "prepaid_plan_id" UUID;

-- CreateTable
CREATE TABLE "tenant_billing_snapshots" (
    "tenant_id" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "plan_name" TEXT,
    "plan_fee_cents" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tenant_billing_snapshots_pkey" PRIMARY KEY ("tenant_id","month")
);

-- AddForeignKey
ALTER TABLE "tenant_billing_snapshots" ADD CONSTRAINT "tenant_billing_snapshots_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- AddForeignKey
ALTER TABLE "tenants" ADD CONSTRAINT "tenants_prepaid_plan_id_fkey" FOREIGN KEY ("prepaid_plan_id") REFERENCES "plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Contratos mensais já pagos: o desconto combinado passa a valer na fatura mensal.
UPDATE tenants t SET monthly_discount_cents = p.discount_monthly_cents
FROM leads l JOIN proposals p ON p.lead_id = l.id
WHERE l.tenant_id = t.id AND p.status = 'PAID' AND p.billing_mode = 'MONTHLY' AND p.discount_monthly_cents > 0;

-- Anuais à vista já pagos: guarda o plano que foi pago e quando o plano mudou depois.
UPDATE tenants t SET prepaid_plan_id = p.plan_id
FROM leads l JOIN proposals p ON p.lead_id = l.id
WHERE l.tenant_id = t.id AND p.status = 'PAID' AND p.billing_mode = 'ANNUAL' AND t.prepaid_until IS NOT NULL;

UPDATE tenants t SET plan_changed_at = a.at
FROM (SELECT tenant_id, max(created_at) AS at FROM audit_logs WHERE action = 'tenant.set_plan' AND tenant_id IS NOT NULL GROUP BY tenant_id) a
WHERE a.tenant_id = t.id;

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
