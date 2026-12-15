-- CreateTable
CREATE TABLE "preps" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "yield_qty" INTEGER NOT NULL,
    "yield_label" TEXT NOT NULL DEFAULT 'unidade',
    "inputs" JSONB NOT NULL DEFAULT '[]',
    "unit_cost_cents" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "preps_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "preps_tenant_id_name_idx" ON "preps"("tenant_id", "name");

-- AddForeignKey
ALTER TABLE "preps" ADD CONSTRAINT "preps_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

