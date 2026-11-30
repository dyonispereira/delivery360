-- AlterTable
ALTER TABLE "modules" ADD COLUMN     "active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "monthly_cents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "service" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "setup_cents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "sort_order" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "plans" ADD COLUMN     "setup_cents" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "billing_starts_at" TIMESTAMP(3);


-- Módulos novos: PDV e Salão saem de dentro do Cardápio; Redes sociais e Consultoria são serviços da equipe.
INSERT INTO "modules" ("code", "name", "description", "service") VALUES
  ('pdv', 'PDV e NFC-e', 'Caixa do balcão, cupom não fiscal ou NFC-e, vários pagamentos e totem.', false),
  ('salao', 'Salão e garçom', 'Mesas, pedidos do garçom pelo celular e conta dividida.', false),
  ('redes', 'Redes sociais', 'Nossa equipe cuida do Instagram e do Facebook: posts, stories, Reels e criativos dos anúncios.', true),
  ('consultoria', 'Consultoria mensal', 'Uma reunião por mês analisando vendas, custos, DRE e marketing, com plano de ação.', true)
ON CONFLICT ("code") DO NOTHING;

-- Preço avulso inicial (depois quem manda é o admin em /admin/planos).
UPDATE "modules" SET "monthly_cents" = 14900, "sort_order" = 1 WHERE "code" = 'cardapio';
UPDATE "modules" SET "monthly_cents" = 7900, "sort_order" = 2 WHERE "code" = 'pdv';
UPDATE "modules" SET "monthly_cents" = 6900, "sort_order" = 3 WHERE "code" = 'salao';
UPDATE "modules" SET "monthly_cents" = 5900, "sort_order" = 4 WHERE "code" = 'entregas';
UPDATE "modules" SET "monthly_cents" = 24900, "sort_order" = 5 WHERE "code" = 'gestao';
UPDATE "modules" SET "monthly_cents" = 119000, "sort_order" = 6 WHERE "code" = 'trafego';
UPDATE "modules" SET "monthly_cents" = 149000, "sort_order" = 7 WHERE "code" = 'redes';
UPDATE "modules" SET "monthly_cents" = 149000, "sort_order" = 8 WHERE "code" = 'consultoria';

-- Quem já usa o Cardápio continua com PDV e Salão (nada some da tela de ninguém).
INSERT INTO "tenant_modules" ("tenant_id", "module_code", "active", "starts_at", "ends_at", "updated_at")
SELECT tm."tenant_id", m.code, tm."active", tm."starts_at", tm."ends_at", CURRENT_TIMESTAMP
FROM "tenant_modules" tm CROSS JOIN (VALUES ('pdv'), ('salao')) AS m(code)
WHERE tm."module_code" = 'cardapio'
ON CONFLICT DO NOTHING;

-- Planos que já têm o Cardápio ganham PDV e Salão.
INSERT INTO "plan_modules" ("plan_id", "module_code")
SELECT pm."plan_id", m.code FROM "plan_modules" pm CROSS JOIN (VALUES ('pdv'), ('salao')) AS m(code)
WHERE pm."module_code" = 'cardapio'
ON CONFLICT DO NOTHING;
