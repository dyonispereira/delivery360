-- Argumento de venda por plano e módulo (portal do vendedor). Vazio = texto padrão do código.
-- AlterTable
ALTER TABLE "modules" ADD COLUMN     "sales_hook" TEXT,
ADD COLUMN     "sales_pitch" TEXT,
ADD COLUMN     "sales_results" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "plans" ADD COLUMN     "sales_hook" TEXT,
ADD COLUMN     "sales_pitch" TEXT,
ADD COLUMN     "sales_results" TEXT[] DEFAULT ARRAY[]::TEXT[];

