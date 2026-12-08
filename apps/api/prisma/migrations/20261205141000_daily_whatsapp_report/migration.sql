CREATE TABLE "whatsapp_daily_reports" (
  "account_id" UUID NOT NULL,
  "date" DATE NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 1,
  "error" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "sent_at" TIMESTAMP(3),
  CONSTRAINT "whatsapp_daily_reports_pkey" PRIMARY KEY ("account_id", "date"),
  CONSTRAINT "whatsapp_daily_reports_account_id_fkey" FOREIGN KEY ("account_id")
    REFERENCES "whatsapp_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
