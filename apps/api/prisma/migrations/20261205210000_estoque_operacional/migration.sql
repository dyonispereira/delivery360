ALTER TABLE "products" ADD COLUMN "manage_stock" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "stock_items" ADD COLUMN "reference_cost_cents" INTEGER;
ALTER TABLE "stock_moves" ADD COLUMN "balance_after_milli" INTEGER, ADD COLUMN "alert" TEXT;
CREATE INDEX "stock_moves_tenant_id_created_at_idx" ON "stock_moves"("tenant_id", "created_at");
