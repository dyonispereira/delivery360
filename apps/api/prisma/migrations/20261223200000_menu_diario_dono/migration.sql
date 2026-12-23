-- AlterTable
ALTER TABLE "stores" ADD COLUMN     "profit_menu_enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "profit_menu_hour" INTEGER NOT NULL DEFAULT 9;

-- CreateTable
CREATE TABLE "profit_menu_sends" (
    "tenant_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "phone" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMP(3),

    CONSTRAINT "profit_menu_sends_pkey" PRIMARY KEY ("tenant_id","date","phone")
);

-- AddForeignKey
ALTER TABLE "profit_menu_sends" ADD CONSTRAINT "profit_menu_sends_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;


ALTER TABLE "profit_menu_sends" ENABLE ROW LEVEL SECURITY;
