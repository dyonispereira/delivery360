-- AlterTable
ALTER TABLE "couriers" ADD COLUMN     "available" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "available_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "delivery_attempts" ADD COLUMN     "expected_order_id" UUID,
ADD COLUMN     "out_of_order_note" TEXT,
ADD COLUMN     "out_of_order_reason" TEXT;

-- AlterTable
ALTER TABLE "delivery_batches" ADD COLUMN     "call_id" UUID;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "courier_bonus_cents" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "delivery_calls" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_ids" UUID[],
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "bonus_cents" INTEGER NOT NULL DEFAULT 0,
    "round" INTEGER NOT NULL DEFAULT 1,
    "round_started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "courier_id" UUID,
    "accepted_at" TIMESTAMP(3),
    "batch_id" UUID,
    "pending_at" TIMESTAMP(3),
    "user_id" UUID,
    "user_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "delivery_calls_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_call_offers" (
    "id" UUID NOT NULL,
    "call_id" UUID NOT NULL,
    "courier_id" UUID NOT NULL,
    "round" INTEGER NOT NULL,
    "distance_m" INTEGER,
    "offered_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "response" TEXT,
    "responded_at" TIMESTAMP(3),

    CONSTRAINT "delivery_call_offers_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "delivery_calls_tenant_id_status_idx" ON "delivery_calls"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "delivery_calls_status_idx" ON "delivery_calls"("status");

-- CreateIndex
CREATE INDEX "delivery_call_offers_call_id_round_idx" ON "delivery_call_offers"("call_id", "round");

-- CreateIndex
CREATE INDEX "delivery_call_offers_courier_id_response_idx" ON "delivery_call_offers"("courier_id", "response");

-- AddForeignKey
ALTER TABLE "delivery_calls" ADD CONSTRAINT "delivery_calls_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_call_offers" ADD CONSTRAINT "delivery_call_offers_call_id_fkey" FOREIGN KEY ("call_id") REFERENCES "delivery_calls"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "delivery_call_offers" ADD CONSTRAINT "delivery_call_offers_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "couriers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

