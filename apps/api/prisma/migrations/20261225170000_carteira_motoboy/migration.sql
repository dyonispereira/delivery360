-- AlterTable
ALTER TABLE "tips" ADD COLUMN     "settlement_id" UUID;

-- CreateTable
CREATE TABLE "courier_cash_tips" (
    "id" UUID NOT NULL,
    "courier_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "courier_cash_tips_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "courier_cash_tips_order_id_idx" ON "courier_cash_tips"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "courier_cash_tips_courier_id_order_id_key" ON "courier_cash_tips"("courier_id", "order_id");

-- CreateIndex
CREATE INDEX "tips_settlement_id_idx" ON "tips"("settlement_id");

-- AddForeignKey
ALTER TABLE "tips" ADD CONSTRAINT "tips_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "courier_settlements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_cash_tips" ADD CONSTRAINT "courier_cash_tips_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "couriers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_cash_tips" ADD CONSTRAINT "courier_cash_tips_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- RLS ligado (Supabase): a API, dona da tabela, não é afetada.
ALTER TABLE "courier_cash_tips" ENABLE ROW LEVEL SECURITY;
