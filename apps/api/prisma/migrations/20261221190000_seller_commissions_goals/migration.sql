-- CreateEnum
CREATE TYPE "CommissionRateSource" AS ENUM ('SELLER_PLAN', 'COMMERCIAL_PLAN', 'COMMERCIAL_DEFAULT', 'ADMIN_REVIEW', 'NONE');

-- CreateEnum
CREATE TYPE "CommissionEntryKind" AS ENUM ('ACCRUAL', 'REVERSAL');

-- CreateEnum
CREATE TYPE "CommissionEntryStatus" AS ENUM ('PENDING_RELEASE', 'AVAILABLE', 'PAID');

-- AlterTable
ALTER TABLE "sales_settings" ADD COLUMN     "commercial_default_bps" INTEGER,
ADD COLUMN     "commercial_timezone" TEXT NOT NULL DEFAULT 'America/Cuiaba',
ADD COLUMN     "commission_rule_approved" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "commercial_plan_rates" (
    "plan_id" UUID NOT NULL,
    "bps" INTEGER NOT NULL,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "commercial_plan_rates_pkey" PRIMARY KEY ("plan_id")
);

-- CreateTable
CREATE TABLE "seller_plan_rates" (
    "seller_id" UUID NOT NULL,
    "plan_id" UUID NOT NULL,
    "bps" INTEGER NOT NULL,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "seller_plan_rates_pkey" PRIMARY KEY ("seller_id","plan_id")
);

-- CreateTable
CREATE TABLE "seller_goals" (
    "id" UUID NOT NULL,
    "seller_id" UUID NOT NULL,
    "month" TEXT NOT NULL,
    "qualified_visits" INTEGER,
    "contracts" INTEGER,
    "revenue_cents" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "seller_goals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seller_commissions" (
    "id" UUID NOT NULL,
    "proposal_id" UUID NOT NULL,
    "seller_id" UUID NOT NULL,
    "plan_id" UUID,
    "plan_name" TEXT,
    "billing_mode" "BillingMode" NOT NULL,
    "rate_bps" INTEGER,
    "rate_source" "CommissionRateSource" NOT NULL,
    "base_cents" INTEGER NOT NULL,
    "charge_total_cents" INTEGER NOT NULL,
    "closed_at" TIMESTAMP(3) NOT NULL,
    "received_eligible_cents" INTEGER NOT NULL DEFAULT 0,
    "reversed_eligible_cents" INTEGER NOT NULL DEFAULT 0,
    "retroactive" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "seller_commissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seller_commission_entries" (
    "id" UUID NOT NULL,
    "commission_id" UUID NOT NULL,
    "seller_id" UUID NOT NULL,
    "kind" "CommissionEntryKind" NOT NULL,
    "status" "CommissionEntryStatus" NOT NULL DEFAULT 'PENDING_RELEASE',
    "amount_cents" INTEGER NOT NULL,
    "eligible_delta_cents" INTEGER NOT NULL,
    "external_key" TEXT NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "note" TEXT,
    "ref_entry_id" UUID,
    "approved_by_id" UUID,
    "approved_at" TIMESTAMP(3),
    "payout_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seller_commission_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seller_commission_payouts" (
    "id" UUID NOT NULL,
    "seller_id" UUID NOT NULL,
    "paid_on" DATE NOT NULL,
    "reference" TEXT NOT NULL,
    "total_cents" INTEGER NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seller_commission_payouts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "seller_goals_seller_id_month_key" ON "seller_goals"("seller_id", "month");

-- CreateIndex
CREATE UNIQUE INDEX "seller_commissions_proposal_id_key" ON "seller_commissions"("proposal_id");

-- CreateIndex
CREATE INDEX "seller_commissions_seller_id_closed_at_idx" ON "seller_commissions"("seller_id", "closed_at");

-- CreateIndex
CREATE UNIQUE INDEX "seller_commission_entries_external_key_key" ON "seller_commission_entries"("external_key");

-- CreateIndex
CREATE INDEX "seller_commission_entries_seller_id_status_idx" ON "seller_commission_entries"("seller_id", "status");

-- CreateIndex
CREATE INDEX "seller_commission_entries_commission_id_idx" ON "seller_commission_entries"("commission_id");

-- CreateIndex
CREATE INDEX "seller_commission_payouts_seller_id_paid_on_idx" ON "seller_commission_payouts"("seller_id", "paid_on");

-- AddForeignKey
ALTER TABLE "seller_plan_rates" ADD CONSTRAINT "seller_plan_rates_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_goals" ADD CONSTRAINT "seller_goals_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_commissions" ADD CONSTRAINT "seller_commissions_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_commissions" ADD CONSTRAINT "seller_commissions_proposal_id_fkey" FOREIGN KEY ("proposal_id") REFERENCES "proposals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_commission_entries" ADD CONSTRAINT "seller_commission_entries_commission_id_fkey" FOREIGN KEY ("commission_id") REFERENCES "seller_commissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_commission_entries" ADD CONSTRAINT "seller_commission_entries_payout_id_fkey" FOREIGN KEY ("payout_id") REFERENCES "seller_commission_payouts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seller_commission_payouts" ADD CONSTRAINT "seller_commission_payouts_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

