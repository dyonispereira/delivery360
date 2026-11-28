ALTER TABLE "orders"
ADD COLUMN "address_postal_code" TEXT,
ADD COLUMN "destination_lookup_at" TIMESTAMP(3),
ADD COLUMN "destination_lookup_result" TEXT;

CREATE INDEX "orders_geocoding_pending_idx" ON "orders" ("destination_lookup_at", "created_at")
WHERE "type" = 'DELIVERY'
  AND "status" IN ('PAID', 'IN_PREPARATION', 'READY', 'OUT_FOR_DELIVERY')
  AND "destination_lat" IS NULL AND "destination_lng" IS NULL
  AND ("destination_lookup_result" IS NULL OR "destination_lookup_result" = 'RETRY');
