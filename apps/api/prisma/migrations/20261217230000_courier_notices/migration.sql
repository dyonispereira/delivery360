-- AlterTable
ALTER TABLE "couriers" ADD COLUMN     "notes" TEXT,
ADD COLUMN     "pix_key" TEXT,
ADD COLUMN     "vehicle" TEXT;

-- CreateTable
CREATE TABLE "courier_notices" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "courier_id" UUID,
    "expires_at" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "user_id" UUID,
    "user_name" TEXT,
    "whatsapp_sent" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courier_notices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courier_notice_reads" (
    "notice_id" UUID NOT NULL,
    "courier_id" UUID NOT NULL,
    "read_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courier_notice_reads_pkey" PRIMARY KEY ("notice_id","courier_id")
);

-- CreateIndex
CREATE INDEX "courier_notices_tenant_id_active_created_at_idx" ON "courier_notices"("tenant_id", "active", "created_at");

-- AddForeignKey
ALTER TABLE "courier_notices" ADD CONSTRAINT "courier_notices_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_notice_reads" ADD CONSTRAINT "courier_notice_reads_notice_id_fkey" FOREIGN KEY ("notice_id") REFERENCES "courier_notices"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_notice_reads" ADD CONSTRAINT "courier_notice_reads_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "couriers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

