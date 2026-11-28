ALTER TABLE "delivery_batches"
ADD COLUMN "route_order_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];
