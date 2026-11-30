-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "delivery_distance_meters" INTEGER;

-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "delivery_distance_tiers" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "delivery_fee_mode" TEXT NOT NULL DEFAULT 'ZONE',
ADD COLUMN     "store_lat" DOUBLE PRECISION,
ADD COLUMN     "store_lng" DOUBLE PRECISION;

