-- Celulares dos motoboys que recebem avisos com o app fechado.
-- CreateTable
CREATE TABLE "courier_push_devices" (
    "id" UUID NOT NULL,
    "courier_id" UUID NOT NULL,
    "session_id" UUID,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "courier_push_devices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "courier_push_devices_endpoint_idx" ON "courier_push_devices"("endpoint");

-- CreateIndex
CREATE INDEX "courier_push_devices_session_id_idx" ON "courier_push_devices"("session_id");

-- CreateIndex
CREATE UNIQUE INDEX "courier_push_devices_courier_id_endpoint_key" ON "courier_push_devices"("courier_id", "endpoint");

-- AddForeignKey
ALTER TABLE "courier_push_devices" ADD CONSTRAINT "courier_push_devices_courier_id_fkey" FOREIGN KEY ("courier_id") REFERENCES "couriers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "courier_push_devices" ADD CONSTRAINT "courier_push_devices_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "courier_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- RLS ligado (Supabase): a API, dona da tabela, não é afetada.
ALTER TABLE "courier_push_devices" ENABLE ROW LEVEL SECURITY;
