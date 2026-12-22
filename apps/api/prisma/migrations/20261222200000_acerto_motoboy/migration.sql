-- AlterTable
ALTER TABLE "couriers" ADD COLUMN     "settle_from" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable
CREATE TABLE "courier_settlements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "courier_id" UUID NOT NULL,
    "cash_cents" INTEGER NOT NULL,
    "card_cents" INTEGER NOT NULL DEFAULT 0,
    "fees_cents" INTEGER NOT NULL,
    "tips_cents" INTEGER NOT NULL,
    "net_cents" INTEGER NOT NULL,
    "payout" TEXT,
    "session_id" UUID,
    "user_id" UUID,
    "user_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courier_settlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courier_settlement_items" (
    "id" UUID NOT NULL,
    "settlement_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "cash_cents" INTEGER NOT NULL,
    "fee_cents" INTEGER NOT NULL,

    CONSTRAINT "courier_settlement_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "courier_settlements_tenant_id_created_at_idx" ON "courier_settlements"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "courier_settlements_courier_id_idx" ON "courier_settlements"("courier_id");

-- CreateIndex
CREATE UNIQUE INDEX "courier_settlement_items_order_id_key" ON "courier_settlement_items"("order_id");

-- CreateIndex
CREATE INDEX "courier_settlement_items_settlement_id_idx" ON "courier_settlement_items"("settlement_id");

-- AddForeignKey
ALTER TABLE "courier_settlements" ADD CONSTRAINT "courier_settlements_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_settlements" ADD CONSTRAINT "courier_settlements_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "couriers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_settlement_items" ADD CONSTRAINT "courier_settlement_items_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "courier_settlements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_settlement_items" ADD CONSTRAINT "courier_settlement_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Supabase: tabela nova precisa de RLS ligado (a API, dona das tabelas, não é afetada).
ALTER TABLE "courier_settlements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "courier_settlement_items" ENABLE ROW LEVEL SECURITY;
