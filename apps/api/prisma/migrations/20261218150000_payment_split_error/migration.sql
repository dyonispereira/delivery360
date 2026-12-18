-- AlterTable
ALTER TABLE "payment_accounts" ADD COLUMN     "split_error" TEXT,
ADD COLUMN     "split_error_at" TIMESTAMP(3);

