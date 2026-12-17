-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "cancel_cause" TEXT;

-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "customer_score_weights" JSONB;

