-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "platform_fee_cents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "commission_bps" INTEGER,
ADD COLUMN     "commission_fixed_cents" INTEGER;

-- CreateTable
CREATE TABLE "platform_settings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "commission_bps" INTEGER NOT NULL DEFAULT 0,
    "commission_fixed_cents" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "platform_settings_pkey" PRIMARY KEY ("id")
);

