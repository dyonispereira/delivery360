-- DropIndex
DROP INDEX "delivery_zones_tenant_id_name_key";

-- AlterTable
ALTER TABLE "delivery_zones" ADD COLUMN     "city" TEXT NOT NULL DEFAULT '';

-- CreateIndex
CREATE UNIQUE INDEX "delivery_zones_tenant_id_city_name_key" ON "delivery_zones"("tenant_id", "city", "name");


-- Quem já cobrava por distância e tinha bairros ligados aceitava os dois: passa para "Bairro e distância".
UPDATE "stores" SET "delivery_fee_mode" = 'BOTH'
WHERE "delivery_fee_mode" = 'DISTANCE'
  AND EXISTS (SELECT 1 FROM "delivery_zones" z WHERE z."tenant_id" = "stores"."tenant_id" AND z."active");
