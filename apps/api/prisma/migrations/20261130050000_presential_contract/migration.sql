ALTER TABLE "sales_contracts"
  ADD COLUMN "signed_pdf" BYTEA,
  ADD COLUMN "signed_by_staff_id" UUID,
  ADD COLUMN "email_sent_at" TIMESTAMP(3);
