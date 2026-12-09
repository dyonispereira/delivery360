-- CreateEnum
CREATE TYPE "MarketingConsent" AS ENUM ('GRANTED', 'REVOKED');

-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "marketing_consent" "MarketingConsent",
ADD COLUMN     "marketing_consent_at" TIMESTAMP(3),
ADD COLUMN     "marketing_consent_source" TEXT,
ADD COLUMN     "marketing_consent_version" TEXT;

-- CreateTable
CREATE TABLE "customer_consent_log" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "status" "MarketingConsent" NOT NULL,
    "source" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_consent_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_phone_codes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "phone" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_phone_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "customer_consent_log_customer_id_created_at_idx" ON "customer_consent_log"("customer_id", "created_at");

-- CreateIndex
CREATE INDEX "customer_phone_codes_tenant_id_phone_created_at_idx" ON "customer_phone_codes"("tenant_id", "phone", "created_at");

-- AddForeignKey
ALTER TABLE "customer_consent_log" ADD CONSTRAINT "customer_consent_log_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Quem já saiu da lista pelo link fica registrado como "não autorizou".
-- Os demais clientes antigos ficam sem escolha (fora das campanhas até aceitarem).
UPDATE "customers" SET "marketing_consent" = 'REVOKED', "marketing_consent_source" = 'LINK_SAIR' WHERE "marketing_opt_out" = true;
