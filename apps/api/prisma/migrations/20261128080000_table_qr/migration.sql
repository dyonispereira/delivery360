ALTER TABLE "tab_payments" ADD COLUMN "online_payment_id" UUID;
CREATE UNIQUE INDEX "tab_payments_online_payment_id_key" ON "tab_payments"("online_payment_id");
