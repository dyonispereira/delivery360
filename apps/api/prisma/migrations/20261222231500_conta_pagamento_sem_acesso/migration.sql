-- Conta de pagamento sem acesso (autorização retirada ou chave recusada): aviso ao dono e à equipe.
ALTER TABLE "payment_accounts" ADD COLUMN "access_error_at" TIMESTAMP(3);
