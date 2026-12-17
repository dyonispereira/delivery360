-- CreateTable
CREATE TABLE "delivery_chat_messages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "sender" TEXT NOT NULL,
    "courier_id" UUID,
    "sender_name" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "read_at" TIMESTAMP(3),
    "whatsapp" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "delivery_chat_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "delivery_chat_messages_order_id_created_at_idx" ON "delivery_chat_messages"("order_id", "created_at");

-- CreateIndex
CREATE INDEX "delivery_chat_messages_tenant_id_created_at_idx" ON "delivery_chat_messages"("tenant_id", "created_at");

-- AddForeignKey
ALTER TABLE "delivery_chat_messages" ADD CONSTRAINT "delivery_chat_messages_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

