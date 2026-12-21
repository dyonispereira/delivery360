-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "order_bot_enabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "whatsapp_bot_chats" (
    "tenant_id" UUID NOT NULL,
    "phone" TEXT NOT NULL,
    "last_bot_at" TIMESTAMP(3),
    "paused_until" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "whatsapp_bot_chats_pkey" PRIMARY KEY ("tenant_id","phone")
);

