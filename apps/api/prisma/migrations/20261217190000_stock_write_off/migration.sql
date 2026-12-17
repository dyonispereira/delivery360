-- CreateTable
CREATE TABLE "stock_write_offs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "note" TEXT,
    "order_id" UUID,
    "items" JSONB NOT NULL DEFAULT '[]',
    "total_cents" INTEGER NOT NULL,
    "user_id" UUID,
    "user_name" TEXT,
    "request_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_write_offs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "stock_write_offs_tenant_id_created_at_idx" ON "stock_write_offs"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "stock_write_offs_tenant_id_request_key_key" ON "stock_write_offs"("tenant_id", "request_key");

-- AddForeignKey
ALTER TABLE "stock_write_offs" ADD CONSTRAINT "stock_write_offs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

