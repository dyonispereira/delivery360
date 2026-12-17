-- AlterTable
ALTER TABLE "delivery_attempts" ADD COLUMN     "customer_note" TEXT,
ADD COLUMN     "customer_tags" TEXT[] DEFAULT ARRAY[]::TEXT[];

