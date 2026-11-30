-- AlterTable
ALTER TABLE "commission_invoices" ADD COLUMN     "plan_fee_cents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "plan_name" TEXT;

-- AlterTable
ALTER TABLE "plans" ADD COLUMN     "active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "commission_bps" INTEGER,
ADD COLUMN     "commission_fixed_cents" INTEGER,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "highlight" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "monthly_cents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "sort_order" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "platform_settings" ADD COLUMN     "trial_days" INTEGER NOT NULL DEFAULT 7;

