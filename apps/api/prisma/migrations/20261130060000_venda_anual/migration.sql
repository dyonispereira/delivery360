-- Plano anual à vista no portal de vendas. Propostas antigas ficam MONTHLY (condição original).
-- CreateEnum
CREATE TYPE "BillingMode" AS ENUM ('MONTHLY', 'ANNUAL');

-- AlterTable
ALTER TABLE "proposals" ADD COLUMN     "annual_discount_bps" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "annual_list_cents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "annual_total_cents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "billing_mode" "BillingMode" NOT NULL DEFAULT 'MONTHLY';

-- AlterTable
ALTER TABLE "sales_charges" ADD COLUMN     "active_key" TEXT,
ADD COLUMN     "lock_until" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "sales_settings" ADD COLUMN     "annual_admin_max_bps" INTEGER NOT NULL DEFAULT 4500,
ADD COLUMN     "annual_default_bps" INTEGER NOT NULL DEFAULT 3500,
ADD COLUMN     "annual_seller_max_bps" INTEGER NOT NULL DEFAULT 4000;

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "prepaid_module_codes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "prepaid_until" TIMESTAMP(3);

-- Cobranças já existentes: só a mais recente que ainda vale (pendente, vencida ou paga) de cada proposta fica marcada.
UPDATE "sales_charges" SET "active_key" = "proposal_id"::text
WHERE "id" IN (
  SELECT DISTINCT ON ("proposal_id") "id" FROM "sales_charges"
  WHERE "status" IN ('PENDING', 'OVERDUE', 'PAID')
  ORDER BY "proposal_id", "created_at" DESC
);

-- CreateIndex
CREATE UNIQUE INDEX "sales_charges_active_key_key" ON "sales_charges"("active_key");

