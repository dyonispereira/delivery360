-- AlterEnum
ALTER TYPE "BatchStatus" ADD VALUE 'ASSIGNED';

-- AlterTable
ALTER TABLE "delivery_batches" ADD COLUMN     "picked_up_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "picked_up_at" TIMESTAMP(3),
ADD COLUMN     "picked_up_courier_id" UUID;


-- Lotes e pedidos que já saíram pelo fluxo antigo (atribuir = sair): a retirada conta do horário do lote.
UPDATE "delivery_batches" SET "picked_up_at" = "created_at" WHERE "status" IN ('OUT', 'DONE');
UPDATE "orders" o SET "picked_up_at" = b."created_at", "picked_up_courier_id" = b."courier_id"
  FROM "delivery_batches" b
  WHERE o."batch_id" = b."id" AND o."status" IN ('OUT_FOR_DELIVERY', 'COMPLETED');
