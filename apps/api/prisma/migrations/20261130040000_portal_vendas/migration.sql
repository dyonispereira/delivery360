-- CreateEnum
CREATE TYPE "LeadStatus" AS ENUM ('NEW', 'CONTACT', 'PROPOSAL', 'WON', 'LOST');

-- CreateEnum
CREATE TYPE "ProposalStatus" AS ENUM ('DRAFT', 'SENT', 'SIGNING', 'SIGNED', 'PAID', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SalesContractStatus" AS ENUM ('PENDING', 'SIGNED', 'REFUSED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "SalesChargeStatus" AS ENUM ('PENDING', 'PAID', 'OVERDUE', 'CANCELLED');

-- AlterEnum
ALTER TYPE "StaffRole" ADD VALUE 'SELLER';

-- AlterEnum
ALTER TYPE "TenantStatus" ADD VALUE 'ONBOARDING';

-- CreateTable
CREATE TABLE "leads" (
    "id" UUID NOT NULL,
    "seller_id" UUID NOT NULL,
    "restaurant_name" TEXT NOT NULL,
    "contact_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "city" TEXT,
    "source" TEXT,
    "notes" TEXT,
    "status" "LeadStatus" NOT NULL DEFAULT 'NEW',
    "lost_reason" TEXT,
    "tenant_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "leads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "proposals" (
    "id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "seller_id" UUID NOT NULL,
    "plan_id" UUID,
    "plan_name" TEXT,
    "items" JSONB NOT NULL,
    "module_codes" TEXT[],
    "monthly_cents" INTEGER NOT NULL,
    "setup_cents" INTEGER NOT NULL,
    "discount_monthly_cents" INTEGER NOT NULL DEFAULT 0,
    "discount_setup_cents" INTEGER NOT NULL DEFAULT 0,
    "status" "ProposalStatus" NOT NULL DEFAULT 'DRAFT',
    "public_token" TEXT NOT NULL,
    "valid_until" DATE,
    "legal_name" TEXT,
    "cnpj" TEXT,
    "responsible_name" TEXT,
    "responsible_cpf" TEXT,
    "responsible_email" TEXT,
    "responsible_phone" TEXT,
    "address" TEXT,
    "owner_password_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proposals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_contracts" (
    "id" UUID NOT NULL,
    "proposal_id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "external_id" TEXT,
    "signer_ref" TEXT,
    "sign_url" TEXT,
    "body" TEXT NOT NULL,
    "status" "SalesContractStatus" NOT NULL DEFAULT 'PENDING',
    "signed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_contracts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_charges" (
    "id" UUID NOT NULL,
    "proposal_id" UUID NOT NULL,
    "asaas_customer_id" TEXT,
    "asaas_payment_id" TEXT,
    "value_cents" INTEGER NOT NULL,
    "status" "SalesChargeStatus" NOT NULL DEFAULT 'PENDING',
    "invoice_url" TEXT,
    "paid_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_charges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sales_settings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "max_discount_bps" INTEGER NOT NULL DEFAULT 0,
    "seller_commission_bps" INTEGER NOT NULL DEFAULT 0,
    "proposal_valid_days" INTEGER NOT NULL DEFAULT 7,
    "contract_template" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "leads_tenant_id_key" ON "leads"("tenant_id");

-- CreateIndex
CREATE INDEX "leads_seller_id_status_idx" ON "leads"("seller_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "proposals_public_token_key" ON "proposals"("public_token");

-- CreateIndex
CREATE INDEX "proposals_seller_id_status_idx" ON "proposals"("seller_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "sales_contracts_proposal_id_key" ON "sales_contracts"("proposal_id");

-- CreateIndex
CREATE UNIQUE INDEX "sales_contracts_external_id_key" ON "sales_contracts"("external_id");

-- CreateIndex
CREATE UNIQUE INDEX "sales_charges_asaas_payment_id_key" ON "sales_charges"("asaas_payment_id");

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "proposals" ADD CONSTRAINT "proposals_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_contracts" ADD CONSTRAINT "sales_contracts_proposal_id_fkey" FOREIGN KEY ("proposal_id") REFERENCES "proposals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_charges" ADD CONSTRAINT "sales_charges_proposal_id_fkey" FOREIGN KEY ("proposal_id") REFERENCES "proposals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

