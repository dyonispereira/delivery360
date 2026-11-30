# Portal de vendas (time comercial da GestorPec)

Plano curto. Status: **rascunho, aguardando decisões do Dyonis** (no fim).

## Para que serve
O vendedor capta o restaurante, monta o pacote na hora (um plano pronto ou módulos avulsos),
gera o contrato, o cliente assina pelo celular e paga na hora (Pix ou cartão) pelo **Asaas da GestorPec**.
Pago, o sistema já cria o acesso do restaurante com os módulos contratados, mas em
**"aguardando implantação"** até a nossa equipe configurar e liberar.

## Fluxo
1. **Lead**: vendedor cadastra (restaurante, contato, WhatsApp, cidade, origem). Funil: Novo, Em contato, Proposta enviada, Ganho, Perdido.
2. **Proposta**: escolhe um plano OU marca módulos avulsos. Preços vêm do cadastro de planos/módulos (não ficam no portal).
   Pode dar desconto até um limite (o admin define). Gera link da proposta para mandar no WhatsApp.
3. **Contrato**: com os dados do cliente (razão social, CNPJ, responsável, CPF), o sistema monta o contrato a partir de um modelo
   e manda para assinatura digital. O cliente assina pelo link (WhatsApp/e-mail).
4. **Pagamento**: assinado, o cliente recebe o link de pagamento: taxa de implantação (se houver) + mensalidade recorrente
   (assinatura do Asaas, Pix ou cartão). Checkout transparente, como no resto do sistema.
5. **Acesso**: pagamento confirmado (webhook do Asaas) → cria o restaurante com status **Aguardando implantação**,
   módulos contratados e o usuário dono (convite por e-mail/WhatsApp). O dono entra e vê "estamos configurando sua loja".
   A equipe libera em `/admin/restaurantes` quando terminar.

## Telas
- `/vendas` (vendedor): meus leads, propostas, contratos e status de pagamento.
- `/admin/vendas` (GestorPec): vendedores, funil de todos, propostas, contratos, pagamentos, comissão do vendedor e fila de implantação.

## Técnico
- Papel novo `SELLER` (vendedor) na equipe; vê só os próprios leads.
- Modelos novos: `Lead`, `Proposal` (itens = plano ou módulos, valores congelados no momento da proposta), `SalesContract`, `SalesCharge`.
- `TenantStatus` ganha `ONBOARDING` (aguardando implantação).
- Assinatura digital atrás de uma interface (troca de fornecedor sem mexer no fluxo) e modo simulado para testes.
- Cobrança pela conta Asaas da GestorPec (`ASAAS_PLATFORM_API_KEY`, já usada na fatura da comissão).

## Decisões do Dyonis (pendentes)
1. Serviço de assinatura digital (recomendado: Autentique).
2. Vendedor ganha comissão? Quanto e sobre o quê (implantação, 1ª mensalidade, recorrente)?
3. Desconto máximo que o vendedor pode dar sem aprovação.
4. Texto do contrato (modelo): temos um ou preparo um rascunho para o jurídico revisar?
5. Fidelidade mínima / multa de cancelamento?
