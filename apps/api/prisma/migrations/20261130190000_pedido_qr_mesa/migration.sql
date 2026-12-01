-- AlterTable
ALTER TABLE "dining_tables" ADD COLUMN     "qr_token" TEXT;

-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "table_qr_enabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "table_calls" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "table_id" UUID NOT NULL,
    "table_name" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),
    "resolved_by_id" UUID,

    CONSTRAINT "table_calls_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "table_calls_tenant_id_resolved_at_idx" ON "table_calls"("tenant_id", "resolved_at");

-- CreateIndex
CREATE UNIQUE INDEX "dining_tables_qr_token_key" ON "dining_tables"("qr_token");

-- AddForeignKey
ALTER TABLE "table_calls" ADD CONSTRAINT "table_calls_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "dining_tables"("id") ON DELETE CASCADE ON UPDATE CASCADE;

