-- AlterTable
ALTER TABLE "couriers" ADD COLUMN     "account_id" UUID;

-- CreateTable
CREATE TABLE "courier_accounts" (
    "id" UUID NOT NULL,
    "cpf" TEXT NOT NULL,
    "pin_hash" TEXT NOT NULL,
    "must_change_pin" BOOLEAN NOT NULL DEFAULT true,
    "pin_changed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "courier_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courier_sessions" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "courier_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courier_reset_codes" (
    "id" UUID NOT NULL,
    "account_id" UUID NOT NULL,
    "code_hash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "courier_reset_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "courier_login_guards" (
    "key" TEXT NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "courier_login_guards_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "courier_accounts_cpf_key" ON "courier_accounts"("cpf");

-- CreateIndex
CREATE UNIQUE INDEX "courier_sessions_token_hash_key" ON "courier_sessions"("token_hash");

-- CreateIndex
CREATE INDEX "courier_sessions_account_id_idx" ON "courier_sessions"("account_id");

-- CreateIndex
CREATE INDEX "courier_reset_codes_account_id_created_at_idx" ON "courier_reset_codes"("account_id", "created_at");

-- CreateIndex
CREATE INDEX "couriers_account_id_idx" ON "couriers"("account_id");

-- CreateIndex
CREATE UNIQUE INDEX "couriers_tenant_id_account_id_key" ON "couriers"("tenant_id", "account_id");

-- AddForeignKey
ALTER TABLE "couriers" ADD CONSTRAINT "couriers_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "courier_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_sessions" ADD CONSTRAINT "courier_sessions_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "courier_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_reset_codes" ADD CONSTRAINT "courier_reset_codes_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "courier_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

