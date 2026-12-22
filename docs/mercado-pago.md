# Mercado Pago: segunda opção de recebimento

Decisão do Dyonis em 22/12/2026: além do Asaas, a loja pode receber as vendas online pelo Mercado Pago. No fechamento, o vendedor pergunta por onde o cliente quer receber.

## Como funciona
1. **Venda**: em `/vendas`, etapa Confirmar, o vendedor marca Asaas ou Mercado Pago (obrigatório quando o pacote tem cardápio digital). Fica em `Proposal.paymentProvider` e passa para `Tenant.preferredPaymentProvider`.
2. **Conexão**: em Admin > Restaurantes > (restaurante) > Conta de pagamento, ou em Loja online no painel do dono, a escolha já vem marcada. No Mercado Pago não há chave para colar: gera-se um link (24 horas, uso único), o dono entra na conta dele e autoriza.
   Ao autorizar, o sistema confere se a conta não é a da própria GestorPec (a comissão precisa ir de uma conta para outra) e gera um Pix de teste de R$ 1,00, cancelado em seguida. Sem chave Pix ou verificação de identidade, a conta não é conectada e a tela explica o que falta.
3. **Pagamento**: Pix e cartão no site, gorjeta e Pix do caixa. O dinheiro cai na conta Mercado Pago da loja.
4. **Comissão**: vai em `application_fee` e cai na conta dona da aplicação (GestorPec). Se o Mercado Pago recusar ou não separar a comissão, a venda segue e a comissão entra na fatura mensal.
5. **Estorno e contestação** seguem a mesma regra do Asaas (devolução 2.5).

## Configurar (uma vez, conta da GestorPec)
1. Em mercadopago.com.br/developers > Suas integrações, criar a aplicação (pagamento online, Checkout Transparente, marketplace).
2. Cadastrar a URL de redirecionamento: `<PUBLIC_API_URL>/public/mercadopago/retorno`.
3. No Render, preencher `MERCADOPAGO_CLIENT_ID`, `MERCADOPAGO_CLIENT_SECRET`, `MERCADOPAGO_PUBLIC_KEY` e `MERCADOPAGO_WEBHOOK_SECRET` (chave secreta em Webhooks). Nunca mandar por mensagem.

## Conferir com dinheiro real antes de liberar para clientes
- Pix de R$ 1: entra como pago e a comissão aparece na conta da GestorPec (a documentação não confirma a divisão no Pix).
- Cartão aprovado e recusado; estorno pelo painel do Mercado Pago.

## Erros já vistos
- `Error in Financial Identity Use Case` ou `Collector user without key enabled for QR render`: tratamos como conta sem chave Pix ou sem verificação. O cliente vê um texto simples e a loja vê o aviso na Conta de pagamento.
- `You cannot use application_fee with this payment` (22/12/2026, Fornalha): causa provável, conta conectada igual à dona da aplicação.

## Detalhes técnicos
- `payments/mercadopago.client.ts` (API), `mercadopago-gateway.ts` (regras), `mercadopago-connect.ts` (link, assinatura).
- Cartão: o navegador gera o token com a biblioteca oficial; o número não passa pelo nosso servidor. No banco a cobrança fica com a nossa referência (`mpcard_...`), porque cada tentativa é um pagamento novo no Mercado Pago.
- Pix: o mínimo do Mercado Pago é de 30 minutos; o prazo da loja (15) é cumprido cancelando a cobrança.
- O acesso vale 180 dias e é renovado sozinho quando faltam menos de 60.

## Maquininha Point no PDV
Débito e crédito vão do PDV direto para a tela da máquina e a venda fecha sozinha. Indicada: Point Smart 2, comprada pela loja, na mesma conta Mercado Pago que está conectada no sistema. Venda presencial não paga comissão da Restora360.

**Ligar (dono ou gerente), em PDV > Nota fiscal, impressoras e maquininha:**
1. Criar o caixa: informe o endereço (só na primeira vez). O sistema cria a loja e o caixa no Mercado Pago.
2. Ligue a máquina, leia o QR dela no aplicativo do Mercado Pago e escolha a loja e o caixa criados. Só o dono da conta consegue fazer este passo.
3. "Já li o QR, procurar a maquininha" e "Ligar no PDV". Depois, desligue e ligue a máquina uma vez.

**No dia a dia:** PDV > Débito ou Crédito > "Cobrar na maquininha". Aprovou, a venda fecha. "Passei em outra maquininha" registra sem cobrar. Se a tela fechar no meio, a cobrança paga aparece no topo do PDV para usar na venda ou devolver (dono e gerente). Cancelar a venda oferece devolver no cartão.

**Aviso automático (uma vez, conta da GestorPec):** em Suas integrações > aplicação > Webhooks > Modo produção, URL `<PUBLIC_API_URL>/public/webhooks/mercadopago` e evento **Order (Mercado Pago)**. A chave secreta é a mesma `MERCADOPAGO_WEBHOOK_SECRET`; se o painel gerar outra, atualizar no Render. Sem isso também funciona: a tela do caixa consulta a cada poucos segundos.

**Falta provar com a conta real:** criação da loja e do caixa, máquina física, devolução e forma exata dos campos do pagamento. Os testes usam um Mercado Pago simulado (`test/fake-point.ts`) feito pela documentação. A nota (NFC-e) ainda sai com cartão "não integrado". Totem, salão e recebimento do pedido por telefone ainda não mandam para a máquina (o pedido do totem recebido no caixa manda).
