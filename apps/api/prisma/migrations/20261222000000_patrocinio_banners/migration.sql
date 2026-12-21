-- AlterTable
ALTER TABLE "campaigns" ADD COLUMN     "sponsor_fee_cents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "sponsor_name" TEXT,
ADD COLUMN     "sponsor_segment" TEXT;

-- CreateTable
CREATE TABLE "campaign_stats" (
    "campaign_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "day" DATE NOT NULL,
    "views" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "campaign_stats_pkey" PRIMARY KEY ("campaign_id","tenant_id","day")
);

-- AddForeignKey
ALTER TABLE "campaign_stats" ADD CONSTRAINT "campaign_stats_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

