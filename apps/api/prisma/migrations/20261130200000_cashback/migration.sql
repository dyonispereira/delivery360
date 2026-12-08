-- AlterTable
ALTER TABLE "loyalty_programs" ADD COLUMN     "cashback_bps" INTEGER NOT NULL DEFAULT 500,
ADD COLUMN     "cashback_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "cashback_expire_days" INTEGER NOT NULL DEFAULT 60,
ADD COLUMN     "cashback_min_order_cents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "cashback_used_cents" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "cashback_transactions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "cents" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "order_id" UUID,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cashback_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cashback_transactions_tenant_id_customer_id_created_at_idx" ON "cashback_transactions"("tenant_id", "customer_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "cashback_transactions_order_id_kind_key" ON "cashback_transactions"("order_id", "kind");

-- AddForeignKey
ALTER TABLE "cashback_transactions" ADD CONSTRAINT "cashback_transactions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cashback_transactions" ADD CONSTRAINT "cashback_transactions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

