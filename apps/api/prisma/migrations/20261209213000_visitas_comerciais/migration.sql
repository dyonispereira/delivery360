-- CreateEnum
CREATE TYPE "ProposalOrigin" AS ENUM ('LEAD', 'DIRECT', 'VISIT');

-- CreateEnum
CREATE TYPE "VisitResult" AS ENUM ('SCHEDULED', 'PLACE_CLOSED', 'OWNER_ABSENT', 'FIRST_CONTACT', 'DEMO_DONE', 'QUOTE_REQUESTED', 'QUOTE_LEFT', 'WILL_ANALYZE', 'WAITING_PARTNER', 'RETURN_SCHEDULED', 'NEGOTIATING', 'POSTPONED', 'REFUSED', 'COMPETITOR', 'ACCEPTED');

-- AlterTable
ALTER TABLE "proposals" ADD COLUMN     "origin" "ProposalOrigin" NOT NULL DEFAULT 'LEAD',
ADD COLUMN     "request_key" TEXT,
ADD COLUMN     "visit_id" UUID;

-- CreateTable
CREATE TABLE "sales_visits" (
    "id" UUID NOT NULL,
    "seller_id" UUID NOT NULL,
    "lead_id" UUID,
    "restaurant_name" TEXT NOT NULL,
    "contact_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "city" TEXT,
    "visited_at" TIMESTAMP(3) NOT NULL,
    "result" "VisitResult" NOT NULL,
    "notes" TEXT,
    "return_at" TIMESTAMP(3),
    "accepted_at" TIMESTAMP(3),
    "created_by_id" UUID NOT NULL,
    "updated_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_visits_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sales_visits_seller_id_visited_at_idx" ON "sales_visits"("seller_id", "visited_at");

-- CreateIndex
CREATE INDEX "sales_visits_lead_id_idx" ON "sales_visits"("lead_id");

-- CreateIndex
CREATE UNIQUE INDEX "proposals_request_key_key" ON "proposals"("request_key");

-- CreateIndex
CREATE INDEX "proposals_visit_id_idx" ON "proposals"("visit_id");

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "sales_visits"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_visits" ADD CONSTRAINT "sales_visits_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_visits" ADD CONSTRAINT "sales_visits_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

