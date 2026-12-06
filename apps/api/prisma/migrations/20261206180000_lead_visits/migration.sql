CREATE TABLE "lead_visits" (
  "id" UUID NOT NULL,
  "lead_id" UUID NOT NULL,
  "author_id" UUID NOT NULL,
  "outcome" TEXT NOT NULL,
  "notes" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "lead_visits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "lead_visits_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "lead_visits_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "lead_visits_lead_id_created_at_idx" ON "lead_visits"("lead_id", "created_at");
