-- AlterTable
ALTER TABLE "menu_categories" ADD COLUMN     "station" TEXT;

-- AlterTable
ALTER TABLE "order_item_options" ADD COLUMN     "station" TEXT;

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN     "station" TEXT;

-- AlterTable
ALTER TABLE "products" ADD COLUMN     "station" TEXT;

-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "bar_output" TEXT NOT NULL DEFAULT 'MONITOR',
ADD COLUMN     "bar_printer_model" TEXT,
ADD COLUMN     "bar_width_mm" INTEGER NOT NULL DEFAULT 80,
ADD COLUMN     "kitchen_output" TEXT NOT NULL DEFAULT 'BOTH',
ADD COLUMN     "printer_seen_at" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "production_mode" TEXT NOT NULL DEFAULT 'KITCHEN_ONLY';

-- CreateTable
CREATE TABLE "order_stations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "station" TEXT NOT NULL,
    "started_at" TIMESTAMP(3),
    "ready_at" TIMESTAMP(3),
    "printed_at" TIMESTAMP(3),
    "print_count" INTEGER NOT NULL DEFAULT 0,
    "print_error" TEXT,
    "cancel_notice_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_stations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "order_stations_tenant_id_created_at_idx" ON "order_stations"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "order_stations_order_id_station_key" ON "order_stations"("order_id", "station");

-- AddForeignKey
ALTER TABLE "order_stations" ADD CONSTRAINT "order_stations_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

