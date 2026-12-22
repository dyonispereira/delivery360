# Portal de vendas (time comercial da GestorPec)

PR #64 (anual à vista: PR #69). Depende do PR #65 (planos e módulos com preço, `Tenant.billingStartsAt`).

## Para que serve
O vendedor capta o restaurante, monta o pacote na hora (um plano pronto ou módulos avulsos),
coleta os dados do cliente, apresenta o contrato e coleta a assinatura presencial no celular. O cliente paga pelo link da proposta
(Pix ou cartão) no **Asaas da GestorPec**. Pago, o sistema cria o acesso do restaurante com os módulos contratados,
mas em **"aguardando implantação"** até a equipe configurar e liberar.

## Fluxo
1. **Lead** (`/vendas`): restaurante, ramo (busca ao digitar; fora da lista, cadastra um novo), contato, WhatsApp, cidade, origem. Funil: Novo, Em contato, Proposta enviada, Ganho, Perdido.
   O vendedor só vê os próprios leads; o super admin vê todos.
2. **Proposta**: plano e/ou módulos avulsos. Preços do cadastro (`/admin/planos`), congelados na proposta.
   Módulo que já vem no plano não cobra de novo. Desconto até o limite do admin (o super admin não tem limite).
   Proposta nova cancela a anterior do mesmo lead. Validade em dias (padrão 7).
3. **Contrato presencial**: no lead, abra a proposta e escolha **Coletar assinatura presencial**. Preencha os dados cadastrais e deixe o cliente escolher a senha. CPF, CNPJ, e-mail e WhatsApp são conferidos enquanto digita, e o CPF precisa ser de sócio, administrador ou titular do CNPJ (ver "Conferência do CPF com o CNPJ"). Mostre o texto gerado para leitura e aceite, depois entregue o celular para o responsável desenhar sua assinatura.
4. **Confirmação**: o servidor guarda o PDF com a assinatura e o registro do vendedor e horário. A cópia é enviada por e-mail. Se o envio falhar, o vendedor pode baixar o PDF e tentar enviar de novo. Propostas antigas ainda pendentes podem ser assinadas nesse fluxo se estiverem dentro da validade.
5. **Pagamento**: assinado, gera a cobrança no Asaas da GestorPec = **implantação + 1ª mensalidade** (com desconto).
   Pix (QR na própria página) ou cartão (checkout transparente). Baixa pelo webhook do Asaas da GestorPec
   (o mesmo da fatura mensal) ou pela conferência.
6. **Acesso**: pago → cria o restaurante com status `ONBOARDING`, plano, módulos contratados, `billingStartsAt` = 1 mês
   depois do pagamento (da 2ª mensalidade em diante vai na fatura mensal) e o dono com a senha que ele escolheu.
   O dono entra e vê "estamos configurando". A equipe libera em `/admin/vendas` (Fila de implantação → Liberar acesso).

## Conferência do CPF com o CNPJ
- Regras em `shared/documents.ts` (dígitos verificadores, aceita o CNPJ novo com letras) e `shared/company-owner.ts`; consulta em `vendas/company-lookup.service.ts` (`POST /sales/owner-check` enquanto digita; de novo na revisão e na assinatura).
- Fonte: base pública da Receita (Minha Receita e, se falhar, BrasilAPI). Só o CNPJ sai daqui, nunca o CPF.
- Sócios vêm com o CPF escondido (`***456789**`): comparamos os 6 números visíveis de sócio, administrador ou representante.
- MEI não tem sócios na base: confere o CPF na razão social antiga ou o nome completo do titular na atual.
- CPF de outra pessoa **trava**. Procurador que não está no quadro também trava.
- Consulta fora do ar, empresa recém-aberta ou sem sócios na base: **avisa e deixa seguir**. O resultado fica no `AuditLog` da assinatura (`ownerCheck`).

## Anual à vista (PR #69)
- Na montagem da proposta aparecem dois cards: **Anual à vista** (destaque, vem primeiro no celular) e **Mensal**.
- Conta: 12 × mensalidade do pacote (plano + avulsos fora do plano), menos o % anual, arredondado uma vez no total.
  A implantação fica fora da base e soma no "Total a pagar hoje". No anual não tem desconto em R$ na mensalidade.
- Limites em Admin → Vendas → "Desconto anual à vista": oferta padrão 35%, vendedor até 40%, super admin até 45%.
  O servidor confere a ordem (padrão ≤ vendedor ≤ admin, máx. 90%) e quem aplica.
- A proposta congela modalidade, %, valor de tabela e total. Proposta antiga continua mensal.
- Contrato: a cláusula 2 usa `{{condicao}}` (modalidade, referência, desconto, economia, 12 meses e total). Modelo próprio sem `{{condicao}}` recebe a condição no fim.
- Pagamento só depois de assinar, numa cobrança única no Asaas (`venda:<id>`): um Pix, cartão em uma vez.
  Cliques repetidos, pedidos simultâneos e webhooks repetidos não criam outra cobrança nem outro restaurante.
- Pago: `prepaidUntil` = `billingStartsAt` = 12 meses depois (fuso de Brasília, fim de mês sem pular).
  A fatura mensal não cobra o pacote pago até lá; módulo ligado depois e comissão sobre vendas seguem normais.
- Recorrência automática no cartão/Pix do mensal: fica para depois (não prometer na tela).

## Plano grátis (Cardápio Digital Grátis)
- Sem anual na assinatura e sem cobrança: o restaurante nasce `ONBOARDING` quando o contrato é assinado (`openRestaurant` em `vendas.service.ts`).
  Com módulo avulso, os avulsos são cobrados normalmente no fechamento.
- A regra do limite (pedidos, preço de 1 mês e desconto anual) fica congelada no item da proposta (`free`) e entra no contrato e na página do cliente.
- Cliente que já passa de 30 pedidos: venda o plano Cardápio Digital, com 12 meses à vista.

## Argumento de venda (PR #70)
- Ao escolher o plano (ou módulos), aparece ao lado o painel **Como apresentar**: do que se trata, o que o restaurante ganha
  e uma pergunta para puxar a conversa. Avulsos fora do plano entram no fim do painel.
- Texto padrão em `packages/shared/src/sales-pitch.ts`, focado em resultado e **sem prometer número** (o spec barra %, "dobra", "garante").
- Admin → Vendas → **Argumentos de venda**: edita cada plano e módulo (colunas `sales_pitch`, `sales_results`, `sales_hook`).
  Campo vazio usa o padrão; "Voltar ao padrão" limpa tudo.

## Admin (`/admin/vendas`, super admin)
- Números do período: vendas, recebido no fechamento, mensalidade nova, aguardando implantação.
- Vendedores: funil, vendas fechadas e comissão (% do fechamento, configurável).
- Propostas em andamento e vendas fechadas.
- Regras: desconto máximo, comissão do vendedor, validade e **modelo do contrato** (editável).
- Vendedores são cadastrados em `/admin/equipe` com o papel "Vendedor".

## Configuração (variáveis de ambiente)
- `RESEND_API_KEY`: chave de envio no Render. Verifique `restora360.com.br` no Resend seguindo os registros DNS indicados no painel. O remetente é `contato@restora360.com.br`.
- Asaas da GestorPec: `ASAAS_PLATFORM_API_KEY` e `ASAAS_PLATFORM_WEBHOOK_TOKEN` (já usados na fatura mensal).
- Teste: `SALES_FAKE_SIGNATURE=true` simula pagamento (ignorado em produção).

## Código
- API: `apps/api/src/vendas/` (`sales-rules.ts` regras puras, `contract-email.ts` envio do PDF, `contract-pdf.ts`, `vendas.service.ts`).
- Web: `apps/web/src/app/vendas`, `apps/web/src/app/proposta/[token]`, `apps/web/src/app/admin/vendas`.
- Testes: `sales-rules.spec.ts`, `test/vendas.e2e-spec.ts`.

## Pendente do Dyonis
1. Comissão do vendedor: valor e base (hoje: % sobre o fechamento, padrão 0).
2. Desconto máximo sem aprovação (hoje 0: só o admin dá desconto).
3. Texto do contrato: o modelo padrão é RASCUNHO, precisa de revisão do jurídico (fidelidade, multa, foro marcados "A CONFIRMAR").
4. Verificar o domínio no Resend e configurar `RESEND_API_KEY` no Render.

## Proposta como tela inicial e Visitas (PR #118)
- `/vendas` abre na aba **Proposta**: planos, módulos avulsos, argumento de venda, modalidade e descontos no centro; resumo fixo à direita
  (no celular, total e **Continuar para cadastro** no rodapé). Já abre com o plano em destaque escolhido.
- Etapas: **Plano e valores → Cliente → Confirmar → Assinatura e pagamento**. Voltar não perde nada.
  No cadastro, o sistema procura lead do mesmo vendedor pelo WhatsApp ou nome (`GET /sales/leads/match`); se achar, o vendedor escolhe
  "Usar este" ou marca "cadastrar como cliente novo".
- Confirmar = `POST /sales/proposals` (lead escolhido ou cadastrado na mesma operação). `requestKey` faz o duplo clique devolver a mesma proposta;
  `expectedClosingCents` diferente do cálculo do servidor devolve 409 (`PRICE_CHANGED`) e a tela pede nova confirmação com o total novo.
- Depois de assinar, **Gerar cobrança** (`POST /sales/proposals/:id/charge`) cria ou recupera a cobrança única no Asaas (consulta a referência
  `venda:<id>` antes de criar de novo) e confere se já foi paga.
- Aba **Visitas**: registrar (estabelecimento, contato, WhatsApp, cidade, data/hora, vendedor, resultado, próximo retorno, observações internas),
  busca, filtros por período, resultado e vendedor (super admin). 15 resultados em `shared/sales-visits.ts`. Retorno agendado exige data e hora;
  recusa, concorrente e "Cliente fechou com o Restora360" exigem observação. Edição registra autor e horário (AuditLog `sales_visit`).
- Visita → proposta: **Gerar proposta** abre o montador ligado à visita (cliente já ligado ou dados da visita para conferir). Se já houver
  proposta: **Continuar proposta**, **Ir para pagamento** (assinada sem cobrança) ou **Acompanhar pagamento**. A situação comercial
  (Aguardando pagamento, Cobrança vencida, Pago · Ganho) vem da proposta/cobrança, independente do resultado da visita.
- A proposta guarda `origin` (LEAD antigas, DIRECT, VISIT) e `visitId`; o painel do admin mostra a origem nas vendas fechadas.
- Links antigos `/vendas?lead=<id>` abrem o lead na aba Leads.

## Comissões e metas do vendedor (PR #171)
- **Admin → Vendedores** (`/admin/vendedores`): novo vendedor, lista com meta e saldo do mês, **Comissão comercial padrão** (taxa geral, taxa por plano, fuso comercial e chave "Regra aprovada pelo comercial") e **Retroativo** (prévia e inclusão de contratos assinados antes da ativação, auditado).
- **Editar vendedor** (`/admin/vendedores/:id`): dados, **Comissões por plano** (Usar padrão / Personalizar, taxa efetiva; planos novos e inativos aparecem sozinhos), **Metas mensais** por competência (visitas qualificadas, contratos, faturamento contratado; copiar do mês anterior; sugestão pelo histórico de 90 dias com rampa 50/75/100%; histórico de alterações) e a conferência: extrato, aprovar lançamentos, registrar estorno, definir taxa de contrato sem regra e dar baixa com data e referência.
- Taxa: personalizado do vendedor → padrão do plano → geral. Vazio herda; 0% é regra. Sem regra: o contrato fica "em revisão" e não libera. Percentual de 0 a 100 com 2 casas, guardado em pontos-base.
- Fechamento = contrato assinado: grava vendedor, plano, modalidade, taxa, origem da regra, base e data (`SellerCommission`). Mudar a taxa depois só vale para novos fechamentos. Transferir o lead não muda a autoria.
- Base: mensal = 1ª mensalidade após desconto; anual à vista = total anual após desconto. Implantação fora. O recebido é rateado entre implantação e base (limite = base); o acumulado é arredondado uma vez e só a diferença é lançada (`SellerCommissionEntry`, uma por evento pela `externalKey`, com trava da linha).
- Situações: Prevista (fechamento) → A liberar (pagamento confirmado) → Disponível (admin aprova) → Paga (baixa com data e referência, `SellerCommissionPayout`). Estorno/chargeback do Asaas (`PAYMENT_REFUNDED`, `PAYMENT_CHARGEBACK_*` no webhook da GestorPec) ou registrado pelo admin lança a diferença negativa proporcional; depois do repasse vira "ajuste após repasse" apontando o lançamento pago, e precisa de aprovação.
- Aprovação e baixa só com "Regra aprovada pelo comercial" ligada (padrão desligado).
- Metas: visitas qualificadas = realizadas, com lead, sem agendada/fechado/ausente, uma por lead por dia (retornos aparecem à parte); contratos pela data da assinatura; faturamento contratado = base; recebido pela data do lançamento. Ritmo pelos dias úteis no fuso comercial (padrão Cuiabá).
- **Meu desempenho** no portal (`/vendas?aba=desempenho&mes=AAAA-MM`): metas x realizado, funil, faturamento, conversão (ganhas ÷ ganhas+perdidas dos leads criados no mês), saldo e extrato. A API usa sempre o vendedor do login.
- O antigo "Comissão do vendedor (% do fechamento)" saiu da tela de Regras; o painel de vendas mostra a comissão lançada.
- Pendente de aprovação comercial antes de ligar a regra: base do anual (total anual), taxas, se 0% vale para algum plano e a rampa.

## Acompanhamento e carteira de leads
- **Registrar contato** (no lead): conversando com o decisor, decisor não responde, ainda não falei com o decisor, decisor pediu tempo (até que dia), reunião marcada (dia) ou aguardando sócio, com observação. Lead novo ou perdido passa para "Em contato". Tudo fica no histórico do lead. No filtro "Em contato" dá para ver por situação e quem está na "Hora de cobrar" (a data combinada passou).
- **Carteira**: o lead é de quem cadastrou. Outro vendedor não consegue cadastrar lead, proposta nem visita com o mesmo WhatsApp (com ou sem 55 e nono dígito). Lead perdido fica livre.
- **Transferência**: só o admin, dentro do lead. Vai junto a proposta ainda não assinada. Contrato já assinado continua com a autoria (e a comissão) de quem fechou, e o novo dono consegue acompanhar o pagamento. Venda ganha não transfere.
- **Prazo e repasse automático** (Admin → Vendas → "Prazo dos leads e repasse automático"): nasce desligado. Ligado, o lead que passar do prazo (dias ou horas) em "Em contato" vai para outro vendedor, que recebe o prazo inteiro.
  - Ao ligar, os leads que já estavam em contato começam a contar daquele momento. Mudar o prazo depois não recomeça a contagem; a tela avisa quantos venceriam na hora.
  - Registrar contato não renova o prazo. Se o decisor pediu tempo ou há reunião marcada, o lead espera até a data, no máximo os dias extras configurados (padrão 7).
  - Quem recebe: vendedor ativo de maior conversão em 90 dias, ganhos ÷ (ganhos + perdidos + vencidos por prazo). Com menos leads decididos que o mínimo (padrão 5), fica depois dos outros. Quem está com a carteira cheia (padrão 20 em contato) é pulado.
  - O lead não volta para quem já deixou vencer. Sem ninguém disponível, fica onde está e aparece para o admin.
  - Não entram: Novo, Proposta enviada, contrato assinado e leads do próprio admin.

## Diagnóstico de lucro grátis

Aba **Diagnóstico grátis**: peça ao dono a planilha de pedidos do Portal do Parceiro iFood (último mês, .xlsx ou .csv) e suba. O sistema acha as colunas (valor dos itens, comissão, taxa de pagamento, promoção da loja, data e status), pula os cancelados e preenche os totais. Confira, ajuste a mensalidade do iFood e a parte dos pedidos que pode vir pelo canal próprio, e baixe o PDF para deixar com o dono. Sem planilha, digite os totais. Nada fica gravado. É uma estimativa: não inclui custo dos produtos nem despesas fixas.

## Por onde o cliente quer receber
Na etapa Confirmar, quando o pacote tem cardápio digital, o vendedor pergunta por onde o cliente quer receber as vendas online: **Asaas** ou **Mercado Pago**. A resposta fica na proposta, aparece no detalhe dela e já vem marcada na conta de pagamento do restaurante quando a equipe vai conectar. Dá para trocar depois. Ver `docs/mercado-pago.md`.
