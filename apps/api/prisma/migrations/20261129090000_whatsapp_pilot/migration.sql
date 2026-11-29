CREATE TABLE "whatsapp_pilot_receipts" (
    "account_id" UUID NOT NULL,
    "message_id" TEXT NOT NULL,
    CONSTRAINT "whatsapp_pilot_receipts_pkey" PRIMARY KEY ("account_id", "message_id"),
    CONSTRAINT "whatsapp_pilot_receipts_account_id_fkey"
        FOREIGN KEY ("account_id") REFERENCES "whatsapp_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
