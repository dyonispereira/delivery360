ALTER TABLE "ad_campaigns"
  ADD COLUMN "destination" TEXT NOT NULL DEFAULT 'MENU',
  ADD COLUMN "creative_source" TEXT NOT NULL DEFAULT 'CUSTOM',
  ADD COLUMN "asset_id" UUID,
  ADD COLUMN "creatives" JSONB NOT NULL DEFAULT '{}';

ALTER TABLE "whatsapp_pilot_receipts"
  ADD COLUMN "ad_campaign_id" UUID,
  ADD COLUMN "replied_at" TIMESTAMP(3);

ALTER TABLE "whatsapp_pilot_receipts" ADD CONSTRAINT "whatsapp_pilot_receipts_ad_campaign_id_fkey"
  FOREIGN KEY ("ad_campaign_id") REFERENCES "ad_campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "whatsapp_pilot_receipts_ad_campaign_id_replied_at_idx"
  ON "whatsapp_pilot_receipts"("ad_campaign_id", "replied_at");
