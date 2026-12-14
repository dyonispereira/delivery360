-- Metas de CMV por loja: CMV-alvo (saudável e preço sugerido) e CMV aceitável (acima = alerta de CMV alto).
ALTER TABLE "finance_settings" ADD COLUMN     "cmv_alert_bps" INTEGER NOT NULL DEFAULT 4000,
ADD COLUMN     "cmv_target_bps" INTEGER NOT NULL DEFAULT 3000;
