-- CreateEnum
CREATE TYPE "CommissionInvoiceKind" AS ENUM ('MONTHLY', 'FREE_LIMIT');

-- DropIndex
DROP INDEX "commission_invoices_tenant_id_month_key";

-- AlterTable
ALTER TABLE "commission_invoices" ADD COLUMN     "cover_months" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "kind" "CommissionInvoiceKind" NOT NULL DEFAULT 'MONTHLY',
ADD COLUMN     "lock_until" TIMESTAMP(3),
ADD COLUMN     "pay_method" TEXT;

-- AlterTable
ALTER TABLE "plans" ADD COLUMN     "free_orders_per_month" INTEGER,
ADD COLUMN     "over_limit_cents" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE UNIQUE INDEX "commission_invoices_tenant_id_month_kind_key" ON "commission_invoices"("tenant_id", "month", "kind");

