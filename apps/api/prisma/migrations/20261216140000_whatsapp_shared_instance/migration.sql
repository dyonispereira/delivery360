-- Uma loja pode usar a conexão de WhatsApp de outra (WHATSAPP_SHARED_CONNECTIONS): o nome da instância pode repetir.
-- DropIndex
DROP INDEX "whatsapp_accounts_instance_name_key";

-- CreateIndex
CREATE INDEX "whatsapp_accounts_instance_name_idx" ON "whatsapp_accounts"("instance_name");
