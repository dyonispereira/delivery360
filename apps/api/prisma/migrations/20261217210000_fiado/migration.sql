-- AlterEnum
ALTER TYPE "PaymentMethod" ADD VALUE 'FIADO';

-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "credit_limit_cents" INTEGER;

-- CreateTable
CREATE TABLE "fiado_charges" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "counter_payment_id" UUID NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "paid_cents" INTEGER NOT NULL DEFAULT 0,
    "due_date" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "fiado_charges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fiado_payments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "session_id" UUID,
    "method" "PaymentMethod" NOT NULL,
    "card_kind" TEXT,
    "amount_cents" INTEGER NOT NULL,
    "allocations" JSONB NOT NULL DEFAULT '[]',
    "note" TEXT,
    "user_id" UUID,
    "user_name" TEXT,
    "request_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fiado_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "fiado_charges_counter_payment_id_key" ON "fiado_charges"("counter_payment_id");

-- CreateIndex
CREATE INDEX "fiado_charges_tenant_id_customer_id_status_idx" ON "fiado_charges"("tenant_id", "customer_id", "status");

-- CreateIndex
CREATE INDEX "fiado_charges_tenant_id_status_due_date_idx" ON "fiado_charges"("tenant_id", "status", "due_date");

-- CreateIndex
CREATE INDEX "fiado_payments_tenant_id_customer_id_created_at_idx" ON "fiado_payments"("tenant_id", "customer_id", "created_at");

-- CreateIndex
CREATE INDEX "fiado_payments_session_id_idx" ON "fiado_payments"("session_id");

-- CreateIndex
CREATE UNIQUE INDEX "fiado_payments_tenant_id_request_key_key" ON "fiado_payments"("tenant_id", "request_key");

-- AddForeignKey
ALTER TABLE "fiado_charges" ADD CONSTRAINT "fiado_charges_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fiado_charges" ADD CONSTRAINT "fiado_charges_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fiado_charges" ADD CONSTRAINT "fiado_charges_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fiado_payments" ADD CONSTRAINT "fiado_payments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fiado_payments" ADD CONSTRAINT "fiado_payments_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

