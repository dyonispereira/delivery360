-- Estoque: custo de 1 medida com casas depois do centavo (itens em g/ml custam fração de centavo)
-- e embalagem padrão da compra (caixa com 15 un, garrafa de 900 ml).

-- AlterTable
ALTER TABLE "stock_items" ADD COLUMN     "pack_name" TEXT,
ADD COLUMN     "pack_size_milli" INTEGER,
ALTER COLUMN "avg_cost_cents" SET DEFAULT 0,
ALTER COLUMN "avg_cost_cents" SET DATA TYPE DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "stock_moves" ALTER COLUMN "unit_cost_cents" SET DEFAULT 0,
ALTER COLUMN "unit_cost_cents" SET DATA TYPE DOUBLE PRECISION;

-- Itens em g ou ml: o custo médio antigo foi arredondado para 0 ou 1 centavo. Recalcula pelo preço
-- da última compra válida (valor pago ÷ quantidade), com 4 casas. A ficha técnica se atualiza na subida da API.
UPDATE "stock_items" si
SET "avg_cost_cents" = sub.cost
FROM (
  SELECT DISTINCT ON (m."item_id")
    m."item_id",
    ROUND(((p."items" -> split_part(m."ref_key", ':', 3)::int ->> 'totalCents')::numeric * 1000
      / NULLIF((p."items" -> split_part(m."ref_key", ':', 3)::int ->> 'qtyMilli')::numeric, 0)), 4)::float8 AS cost
  FROM "stock_moves" m
  JOIN "stock_purchases" p ON p."id"::text = split_part(m."ref_key", ':', 2)
  WHERE m."kind" = 'COMPRA' AND m."ref_key" LIKE 'compra:%' AND p."cancelled_at" IS NULL
  ORDER BY m."item_id", m."created_at" DESC
) sub
WHERE si."id" = sub."item_id" AND si."unit" IN ('G', 'ML') AND sub.cost IS NOT NULL;

-- As entradas de compra desses itens também guardam o preço exato da própria nota (usado ao cancelar a compra).
UPDATE "stock_moves" m
SET "unit_cost_cents" = ROUND(((p."items" -> split_part(m."ref_key", ':', 3)::int ->> 'totalCents')::numeric * 1000
  / NULLIF((p."items" -> split_part(m."ref_key", ':', 3)::int ->> 'qtyMilli')::numeric, 0)), 4)::float8
FROM "stock_purchases" p, "stock_items" si
WHERE m."kind" = 'COMPRA' AND m."ref_key" LIKE 'compra:%' AND p."id"::text = split_part(m."ref_key", ':', 2)
  AND si."id" = m."item_id" AND si."unit" IN ('G', 'ML')
  AND (p."items" -> split_part(m."ref_key", ':', 3)::int ->> 'qtyMilli')::numeric > 0;
