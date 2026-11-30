-- Nome comercial novo: renomeia a linha 2.6 do DRE nos restaurantes que já existem.
-- Só troca se o nome ainda é o antigo (quem renomeou à mão fica como está). Rodar de novo não muda nada.
UPDATE "accounts" SET "name" = 'Taxa da plataforma (Restora360)'
WHERE "code" = '2.6' AND "name" = 'Taxa da plataforma (Delivery360)';
