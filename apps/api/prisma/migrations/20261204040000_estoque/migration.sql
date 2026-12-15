-- CreateTable
CREATE TABLE "stock_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "qty_milli" INTEGER NOT NULL DEFAULT 0,
    "avg_cost_cents" INTEGER NOT NULL DEFAULT 0,
    "min_qty_milli" INTEGER,
    "prep_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_moves" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "qty_milli" INTEGER NOT NULL,
    "unit_cost_cents" INTEGER NOT NULL DEFAULT 0,
    "ref_key" TEXT,
    "note" TEXT,
    "user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_moves_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_purchases" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "supplier" TEXT,
    "date" DATE NOT NULL,
    "due_date" DATE NOT NULL,
    "account_code" TEXT NOT NULL,
    "paid" BOOLEAN NOT NULL DEFAULT true,
    "payment_method" TEXT,
    "total_cents" INTEGER NOT NULL,
    "items" JSONB NOT NULL DEFAULT '[]',
    "user_id" UUID,
    "cancelled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_purchases_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "stock_items_prep_id_key" ON "stock_items"("prep_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_items_tenant_id_name_key" ON "stock_items"("tenant_id", "name");

-- CreateIndex
CREATE INDEX "stock_moves_tenant_id_item_id_created_at_idx" ON "stock_moves"("tenant_id", "item_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "stock_moves_item_id_ref_key_key" ON "stock_moves"("item_id", "ref_key");

-- CreateIndex
CREATE INDEX "stock_purchases_tenant_id_date_idx" ON "stock_purchases"("tenant_id", "date");

-- AddForeignKey
ALTER TABLE "stock_items" ADD CONSTRAINT "stock_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_moves" ADD CONSTRAINT "stock_moves_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_moves" ADD CONSTRAINT "stock_moves_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "stock_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_purchases" ADD CONSTRAINT "stock_purchases_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

