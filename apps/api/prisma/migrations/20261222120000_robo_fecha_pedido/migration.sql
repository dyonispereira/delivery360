-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "order_bot_checkout" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "whatsapp_bot_chats" ADD COLUMN     "draft" JSONB,
ADD COLUMN     "draft_at" TIMESTAMP(3);
