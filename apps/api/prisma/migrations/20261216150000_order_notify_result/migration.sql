-- CreateEnum
CREATE TYPE "NotifyResult" AS ENUM ('SENT', 'FAILED', 'SKIPPED');

-- AlterTable
ALTER TABLE "order_status_history" ADD COLUMN     "notify_attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "notify_note" TEXT,
ADD COLUMN     "notify_result" "NotifyResult";

