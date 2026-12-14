-- AlterTable
ALTER TABLE "finance_settings" ADD COLUMN     "op_monthly_cents" INTEGER,
ADD COLUMN     "op_source_month" TEXT,
ADD COLUMN     "op_units_per_day" INTEGER,
ADD COLUMN     "op_work_days" INTEGER;
