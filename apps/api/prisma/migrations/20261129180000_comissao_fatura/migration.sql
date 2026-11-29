-- CreateEnum
CREATE TYPE "CommissionInvoiceStatus" AS ENUM ('OPEN', 'PAID', 'CANCELLED');

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "commission_invoice_id" UUID,
ADD COLUMN     "offline_commission_cents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "platform_settings" ADD COLUMN     "block_after_days" INTEGER NOT NULL DEFAULT 10,
ADD COLUMN     "block_on_overdue" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "invoice_due_days" INTEGER NOT NULL DEFAULT 5;

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "platform_customer_id" TEXT;

-- CreateTable
CREATE TABLE "commission_invoices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "sales_count" INTEGER NOT NULL,
    "sales_cents" INTEGER NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "bps" INTEGER NOT NULL,
    "fixed_cents" INTEGER NOT NULL,
    "status" "CommissionInvoiceStatus" NOT NULL DEFAULT 'OPEN',
    "due_date" DATE NOT NULL,
    "external_id" TEXT,
    "invoice_url" TEXT,
    "billing_error" TEXT,
    "paid_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commission_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "commission_invoices_external_id_key" ON "commission_invoices"("external_id");

-- CreateIndex
CREATE UNIQUE INDEX "commission_invoices_tenant_id_month_key" ON "commission_invoices"("tenant_id", "month");

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_commission_invoice_id_fkey" FOREIGN KEY ("commission_invoice_id") REFERENCES "commission_invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "commission_invoices" ADD CONSTRAINT "commission_invoices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

