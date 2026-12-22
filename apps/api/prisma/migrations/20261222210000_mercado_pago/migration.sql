-- AlterTable
ALTER TABLE "payment_accounts" ADD COLUMN     "gateway_user_id" TEXT,
ADD COLUMN     "public_key" TEXT,
ADD COLUMN     "refresh_token_encrypted" TEXT,
ADD COLUMN     "token_expires_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "proposals" ADD COLUMN     "payment_provider" TEXT;

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "preferred_payment_provider" TEXT;

