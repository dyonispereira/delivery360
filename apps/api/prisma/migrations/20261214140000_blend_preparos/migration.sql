-- AlterTable
ALTER TABLE "preps" ADD COLUMN     "blend_unit_grams" INTEGER;

-- CreateTable
CREATE TABLE "prep_productions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "prep_id" UUID,
    "prep_name" TEXT NOT NULL,
    "qty" INTEGER NOT NULL,
    "unit_grams" INTEGER,
    "lines" JSONB NOT NULL DEFAULT '[]',
    "planned_cents" INTEGER NOT NULL,
    "real_cents" INTEGER NOT NULL,
    "has_actual" BOOLEAN NOT NULL DEFAULT false,
    "ref_key" TEXT NOT NULL,
    "user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "prep_productions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "prep_productions_tenant_id_created_at_idx" ON "prep_productions"("tenant_id", "created_at");

-- AddForeignKey
ALTER TABLE "prep_productions" ADD CONSTRAINT "prep_productions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

