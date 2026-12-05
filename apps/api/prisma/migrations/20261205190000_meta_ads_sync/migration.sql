-- AlterTable
ALTER TABLE "ad_campaigns" ADD COLUMN     "meta_campaign_id" TEXT;

-- AlterTable
ALTER TABLE "ad_metrics" ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'MANUAL';

-- CreateTable
CREATE TABLE "meta_ad_accounts" (
    "tenant_id" UUID NOT NULL,
    "ad_account_id" TEXT NOT NULL,
    "synced_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "meta_ad_accounts_pkey" PRIMARY KEY ("tenant_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ad_campaigns_tenant_id_meta_campaign_id_key" ON "ad_campaigns"("tenant_id", "meta_campaign_id");

-- AddForeignKey
ALTER TABLE "meta_ad_accounts" ADD CONSTRAINT "meta_ad_accounts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

