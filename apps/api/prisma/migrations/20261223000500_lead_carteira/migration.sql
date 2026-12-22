-- CreateEnum
CREATE TYPE "LeadEventKind" AS ENUM ('FOLLOW_UP', 'TRANSFER', 'AUTO_TRANSFER');

-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "contact_since" TIMESTAMP(3),
ADD COLUMN     "contact_situation" TEXT,
ADD COLUMN     "contact_until" TIMESTAMP(3),
ADD COLUMN     "last_follow_up_at" TIMESTAMP(3),
ADD COLUMN     "transferred_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "sales_settings" ADD COLUMN     "lead_contact_hours" INTEGER,
ADD COLUMN     "lead_max_open" INTEGER NOT NULL DEFAULT 20,
ADD COLUMN     "lead_min_decided" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN     "lead_rule_since" TIMESTAMP(3),
ADD COLUMN     "lead_wait_max_days" INTEGER NOT NULL DEFAULT 7;

-- CreateTable
CREATE TABLE "lead_events" (
    "id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "kind" "LeadEventKind" NOT NULL,
    "user_id" UUID,
    "situation" TEXT,
    "until" TIMESTAMP(3),
    "note" TEXT,
    "from_seller_id" UUID,
    "to_seller_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "lead_events_lead_id_created_at_idx" ON "lead_events"("lead_id", "created_at");

-- CreateIndex
CREATE INDEX "lead_events_kind_created_at_idx" ON "lead_events"("kind", "created_at");

-- AddForeignKey
ALTER TABLE "lead_events" ADD CONSTRAINT "lead_events_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Leads que já estão "Em contato": mostra há quanto tempo. O prazo só passa a contar quando o admin ligar o repasse.
UPDATE "leads" SET "contact_since" = "updated_at" WHERE "status" = 'CONTACT';

-- Tabela nova com RLS ligado (Supabase).
ALTER TABLE "lead_events" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE "lead_events" FROM anon, authenticated';
  END IF;
END $$;
