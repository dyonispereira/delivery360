-- Adicional com porção do estoque ou do preparo (custo acompanha e a venda baixa a porção).
ALTER TABLE "options" ADD COLUMN     "cost_items" JSONB NOT NULL DEFAULT '[]';
