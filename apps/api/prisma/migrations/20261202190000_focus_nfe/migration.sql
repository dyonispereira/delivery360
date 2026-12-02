-- AlterTable
ALTER TABLE "fiscal_documents" ADD COLUMN     "danfe_url" TEXT;

-- AlterTable
ALTER TABLE "fiscal_settings" ADD COLUMN     "focus_token_homolog_encrypted" TEXT,
ADD COLUMN     "focus_token_prod_encrypted" TEXT;

