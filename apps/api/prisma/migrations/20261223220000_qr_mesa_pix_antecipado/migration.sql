-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "table_qr_prepaid" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "table_qr_charges" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "table_id" UUID NOT NULL,
    "table_name" TEXT NOT NULL,
    "request_key" TEXT,
    "snapshot" JSONB NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "external_id" TEXT NOT NULL,
    "pix_copy_paste" TEXT,
    "pix_qr_image" TEXT,
    "expires_at" TIMESTAMP(3),
    "paid_at" TIMESTAMP(3),
    "fee_cents" INTEGER NOT NULL DEFAULT 0,
    "order_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "table_qr_charges_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "table_qr_charges_order_id_key" ON "table_qr_charges"("order_id");

-- CreateIndex
CREATE INDEX "table_qr_charges_tenant_id_created_at_idx" ON "table_qr_charges"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "table_qr_charges_provider_external_id_key" ON "table_qr_charges"("provider", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "table_qr_charges_table_id_request_key_key" ON "table_qr_charges"("table_id", "request_key");


-- RLS ligado (Supabase): a API, dona da tabela, não é afetada.
ALTER TABLE "table_qr_charges" ENABLE ROW LEVEL SECURITY;
