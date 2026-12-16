-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "address_city" TEXT,
ADD COLUMN     "via_phone" BOOLEAN NOT NULL DEFAULT false;

