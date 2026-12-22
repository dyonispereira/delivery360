-- Preço de entrada (decisão do Dyonis, 22/12/2026): Cardápio Digital de R$ 149,00 para R$ 99,90.
-- O módulo avulso acompanha, senão custaria mais que o plano. Só muda quem ainda está no preço antigo.
UPDATE "plans" SET "monthly_cents" = 9990 WHERE "name" = 'Cardápio Digital' AND "monthly_cents" = 14900;
UPDATE "modules" SET "monthly_cents" = 9990 WHERE "code" = 'cardapio' AND "monthly_cents" = 14900;
