-- AlterTable
ALTER TABLE "stores" ALTER COLUMN "receipt_auto_print" SET DEFAULT false;

-- CreateTable
CREATE TABLE "pdv_pix_charges" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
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
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "pdv_pix_charges_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "pdv_pix_charges_tenant_id_created_at_idx" ON "pdv_pix_charges"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "pdv_pix_charges_order_id_idx" ON "pdv_pix_charges"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "pdv_pix_charges_provider_external_id_key" ON "pdv_pix_charges"("provider", "external_id");


-- Cupom do PDV não abre mais sozinho ao finalizar: o caixa imprime quando quiser
-- (quem quiser automático liga em PDV > Configurações > Impressoras). Ainda não há loja em produção.
UPDATE "stores" SET "receipt_auto_print" = false;
