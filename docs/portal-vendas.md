# Portal de vendas (time comercial da GestorPec)

PR #64. Depende do PR #65 (planos e módulos com preço, `Tenant.billingStartsAt`).

## Para que serve
O vendedor capta o restaurante, monta o pacote na hora (um plano pronto ou módulos avulsos),
manda o link da proposta no WhatsApp, o cliente assina o contrato pelo celular (Autentique) e paga na hora
(Pix ou cartão) no **Asaas da GestorPec**. Pago, o sistema cria o acesso do restaurante com os módulos contratados,
mas em **"aguardando implantação"** até a equipe configurar e liberar.

## Fluxo
1. **Lead** (`/vendas`): restaurante, contato, WhatsApp, cidade, origem. Funil: Novo, Em contato, Proposta enviada, Ganho, Perdido.
   O vendedor só vê os próprios leads; o super admin vê todos.
2. **Proposta**: plano e/ou módulos avulsos. Preços do cadastro (`/admin/planos`), congelados na proposta.
   Módulo que já vem no plano não cobra de novo. Desconto até o limite do admin (o super admin não tem limite).
   Proposta nova cancela a anterior do mesmo lead. Validade em dias (padrão 7).
3. **Página do cliente** (`/proposta/<token>`, sem login): confere os valores, preenche razão social, CNPJ, endereço,
   responsável, CPF, e-mail (vira o login), WhatsApp e cria a senha. Ao enviar, o sistema monta o contrato com o modelo
   (`{{campos}}`), gera o PDF e manda para a Autentique (link por e-mail; sem e-mail, por WhatsApp).
4. **Assinatura**: webhook da Autentique + conferência da própria página (a cada 8 s) e botão do admin.
   O sistema nunca confia no corpo do webhook: sempre consulta a Autentique. Recusou: volta para o cliente corrigir.
5. **Pagamento**: assinado, gera a cobrança no Asaas da GestorPec = **implantação + 1ª mensalidade** (com desconto).
   Pix (QR na própria página) ou cartão (checkout transparente). Baixa pelo webhook do Asaas da GestorPec
   (o mesmo da fatura mensal) ou pela conferência.
6. **Acesso**: pago → cria o restaurante com status `ONBOARDING`, plano, módulos contratados, `billingStartsAt` = 1 mês
   depois do pagamento (da 2ª mensalidade em diante vai na fatura mensal) e o dono com a senha que ele escolheu.
   O dono entra e vê "estamos configurando". A equipe libera em `/admin/vendas` (Fila de implantação → Liberar acesso).

## Admin (`/admin/vendas`, super admin)
- Números do período: vendas, recebido no fechamento, mensalidade nova, aguardando implantação.
- Vendedores: funil, vendas fechadas e comissão (% do fechamento, configurável).
- Propostas em andamento e vendas fechadas.
- Regras: desconto máximo, comissão do vendedor, validade e **modelo do contrato** (editável).
- Vendedores são cadastrados em `/admin/equipe` com o papel "Vendedor".

## Configuração (variáveis de ambiente)
- `AUTENTIQUE_API_TOKEN`, `AUTENTIQUE_SANDBOX`, `AUTENTIQUE_WEBHOOK_TOKEN` (webhook em
  `<PUBLIC_API_URL>/public/sales/webhooks/autentique?token=...`).
- Asaas da GestorPec: `ASAAS_PLATFORM_API_KEY` e `ASAAS_PLATFORM_WEBHOOK_TOKEN` (já usados na fatura mensal).
- Teste: `SALES_FAKE_SIGNATURE=true` simula assinatura e pagamento (ignorado em produção).

## Código
- API: `apps/api/src/vendas/` (`sales-rules.ts` regras puras, `signature.ts` Autentique/simulado, `contract-pdf.ts`, `vendas.service.ts`).
- Web: `apps/web/src/app/vendas`, `apps/web/src/app/proposta/[token]`, `apps/web/src/app/admin/vendas`.
- Testes: `sales-rules.spec.ts`, `signature.spec.ts`, `test/vendas.e2e-spec.ts`.

## Pendente do Dyonis
1. Comissão do vendedor: valor e base (hoje: % sobre o fechamento, padrão 0).
2. Desconto máximo sem aprovação (hoje 0: só o admin dá desconto).
3. Texto do contrato: o modelo padrão é RASCUNHO, precisa de revisão do jurídico (fidelidade, multa, foro marcados "A CONFIRMAR").
4. Criar a conta na Autentique e passar o token (no Render).
