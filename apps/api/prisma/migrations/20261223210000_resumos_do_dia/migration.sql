-- AlterTable
ALTER TABLE "profit_menu_sends" DROP CONSTRAINT "profit_menu_sends_pkey",
ADD COLUMN     "item" INTEGER NOT NULL DEFAULT 0,
ADD CONSTRAINT "profit_menu_sends_pkey" PRIMARY KEY ("tenant_id", "date", "phone", "item");

