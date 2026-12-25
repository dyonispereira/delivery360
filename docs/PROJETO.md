# Restora360 (repo delivery360): panorama do projeto

Documento para passar a qualquer chat (Claude, ChatGPT etc.) e ele entender o projeto sem ler o código.
Atualizado em 05/12/2026 (até o PR #91). Versão curta para anexar em outro chat: `docs/PROJETO-resumo.md`. Repositório: github.com/dyonispereira/delivery360.

---

## 1. O que é

Restora360 é um sistema modular para restaurantes e deliverys, da GestorPec (empresa do Dyonis), que vai
além do "gestor de iFood". Ela junta:

- **Venda:** loja online própria (Cardápio Digital), salão com garçom, PDV de balcão, iFood, 99Food e Keeta.
- **Operação:** painel de pedidos, cozinha (KDS), impressão térmica, entregas com motoboy e mapa ao vivo.
- **Gestão:** ficha técnica e CMV, margem por produto e por canal, financeiro (contas a pagar e receber), DRE,
  funcionários, folgas e folha.
- **Marketing:** cupons, campanhas da rede, fidelidade (pontos, clube, indicação) e tráfego pago (resultado das campanhas, PR #54).

**Diferencial:** "não só vende mais, mostra quanto você ganhou em cada pedido". Concorrentes como Anota AI, degusta.ai
e Saipos vendem o pedido; a Restora360 mostra o lucro real (ficha técnica, taxa de cada canal, DRE e caixa que bate).

Cada restaurante é um *tenant* isolado. O painel admin da Restora360 liga ou desliga módulos por cliente:
`cardapio`, `pdv`, `salao`, `entregas`, `gestao`, `trafego` e os serviços da equipe `redes` e `consultoria`
(sem tela no sistema). Lista em `MODULE_CODES` (`packages/shared/src/modules.ts`).

### Planos e módulos (PR #65, preços de 30/11/2026; Cardápio Digital a R$ 99,90 desde 22/12/2026)
- Cadastro em `/admin/planos` (só super admin): mensalidade, implantação, comissão do plano (vazio = padrão da rede),
  módulos, destaque e "à venda"; preço avulso de cada módulo na mesma tela. Seed só preenche plano/módulo novo.
- Planos: Cardápio Digital R$ 99,90 · Essencial R$ 289 · Gestão 360 R$ 489 (destaque) · Crescimento R$ 1.490 + verba ·
  Marketing 360 R$ 2.990 + verba · Resultado 360 R$ 4.290 + verba (consultoria mensal).
- **Cardápio Digital Grátis** (22/12/2026): sem mensalidade até 30 pedidos por mês; só a comissão do online.
  - Contam: entrega e retirada do cardápio digital (site e robô), no mês de Brasília, menos cancelados e aguardando pagamento.
    iFood e outros apps, balcão, telefone, salão e totem não contam nem param.
  - Aviso a partir de 20 pedidos (faixa no painel, tela Faturas e app do dono), com opção de pagar antes. Não há prazo de carência.
  - Em 30: a cobrança sai sozinha (1 mês, R$ 99,90, Pix) e o dono pode trocar por 12 meses à vista (desconto anual padrão: R$ 779,22) ou cartão.
    Só Pix ou cartão. Até pagar, o cardápio digital não recebe pedido novo; os já feitos seguem. Pagou, libera na hora por 1 ou 12 meses corridos.
  - Sem pagar, a contagem recomeça no mês seguinte e a cobrança é cancelada. Se a cobrança não puder ser emitida (loja sem CNPJ, Asaas fora), a loja não para e o erro aparece em `/admin/comissao`.
  - Limite e preço por plano em `/admin/planos`. Código: `comissao/free-plan.service.ts`, regra `shared/free-plan.ts`, fatura `CommissionInvoice.kind = FREE_LIMIT`.
- Avulsos: Cardápio 99,90 · PDV/NFC-e/totem 79 · Salão 69 · Entregas 59 · Gestão 249 · Tráfego 1.190 + verba ·
  Redes sociais 1.490 · Consultoria 1.490.
- Regra do preço (`packagePrice` em `@delivery360/shared`): plano + módulos ligados fora do plano.
- Comissão: taxa própria do restaurante → taxa do plano → padrão da rede.
- Cobrança: a fatura mensal da GestorPec soma mensalidade + comissão das vendas online em que o split não saiu (a partir de
  `Tenant.billingStartsAt`, ou cadastro + 7 dias grátis; proporcional no 1º mês). No financeiro do restaurante:
  comissão em 2.6 e mensalidade em 8.2 Sistemas e softwares. Implantação (`setupCents`) é cobrada pelo portal de vendas.
- Catálogo público para o portal de vendas: `GET /public/catalog` (planos e módulos à venda, preço e economia). O site mostra só o grátis e o Cardápio Digital (R$ 99,90); os demais são sob consulta.

Referências de mercado:
- Anota AI: R$ 250 a 390.
- degusta.ai: R$ 310 a 400.
- Gestores de iFood: R$ 1 mil a 2,2 mil por mês.

---

## 2. Tecnologia

| Parte | Tecnologia |
| --- | --- |
| API | NestJS 11 + Prisma 6 + PostgreSQL (`apps/api`) |
| Site e painel | Next.js 16 + Tailwind 4 (`apps/web`) |
| Código comum | `packages/shared` (tipos e regras puras) |
| Pagamento | Asaas ou Mercado Pago (conta de cada restaurante), Pix e cartão com checkout transparente |
| WhatsApp | Evolution API (número da loja via QR Code), Private Service `restora360-whatsapp` no Render com Postgres próprio (`docs/whatsapp-servidor.md`) |
| NFC-e | **Focus NFe** (conta GestorPec, PR #86) ou simulado; homologação primeiro. Ver `docs/nfce-focus.md` |
| Hospedagem | Render, serviço `delivery360` (plano grátis, auto deploy da main): sistema em app.restora360.com.br, site em restora360.com.br. Piloto exige plano Starter (o grátis dorme e para o polling do iFood) |
| Testes | Jest: cerca de 110 unitários e 119 e2e; o CI roda em todo PR |

Dinheiro sempre em centavos. O fuso é o da loja (automático pela UF da cidade, ex.: Mato Grosso UTC−4, ou escolhido na configuração da loja) para horário de funcionamento, agendamento, caixa e horas das telas; relatórios e financeiro da plataforma seguem Brasília. Os textos do sistema são em português simples.

---

## 3. Módulos e telas (o que já existe)

### 3.1 Cardápio Digital (loja online): `/loja/<slug>`
- Cardápio com categorias, adicionais, combos, preço de/por, "mais pedidos", banners e avaliações.
- Entrega por bairro (taxa por zona), por distância ou retirada.
- **Taxa por distância (raio)** (PR #73): em Cardápio > Taxa de entrega o dono marca onde fica a loja e as faixas "até X km = R$ Y"
  (`Store.deliveryFeeMode`, `storeLat/storeLng`, `deliveryDistanceTiers`; regra em `shared/delivery-distance.ts`). O cliente toca em
  "Usar minha localização" (ou "Calcular pelo endereço", se o `DELIVERY_GEOCODING_URL` estiver ligado); `POST /public/stores/:slug/delivery-fee`.
  Linha reta; acima da última faixa não entrega. O servidor recalcula a taxa no pedido, guarda `Order.deliveryDistanceMeters` e o ponto
  do cliente já vai para o mapa do motoboy.
- **Três jeitos de cobrar** (`deliveryFeeMode`): ZONE (só bairro), DISTANCE (só raio, lista de bairros ignorada) e BOTH
  (bairro da lista paga a taxa dele; outro bairro paga pela distância). **Bairro por cidade:** `DeliveryZone.city` ("Sinop - MT",
  vazio = cidade da loja); o PDV por telefone e o cardápio só mostram os bairros da cidade do endereço e o servidor recusa bairro
  de outra cidade (regra `shared/delivery-zones.ts`: `zonesForCity`, `sameCity`). Mesmo nome de bairro pode existir em cidades diferentes.
- Pagamento por Pix ou cartão online (Asaas), ou dinheiro ou maquininha na entrega.
- Cupons do restaurante e campanhas da rede; parte delas é bancada pela Restora360 ("Impulso").
- **Fidelidade:** pontos por real gasto, prêmios, clube de níveis com desconto ou entrega grátis, "Indique e Ganhe" e cashback.
  - Cashback: % dos produtos pagos volta em reais quando o pedido é entregue/retirado (extrato `CashbackTransaction`);
    o cliente marca "Usar meu cashback" no checkout, soma com cupom e prêmio e entra por último. No Pix/cartão online
    sobram R$ 5,00 para cobrar. Vence após N dias sem pedir. Pedido cancelado devolve o saldo usado. Usado vai em
    `loyaltyDiscountCents` (DRE 2.4); o caixa recebe só o que o cliente pagou. Regras em `loyalty-rules.ts`.
- **Pedido agendado:** o cliente escolhe dia e hora (só com a loja aberta, desde 23/12/2026). O pedido fica em "Agendados" e só
  entra na cozinha perto da hora.
- **Meta Pixel e Google Analytics 4 por loja** (Cardápio > Loja online; `Store.metaPixelId`, `gaMeasurementId`): a loja carrega os
  scripts só com ID preenchido e manda visita, produto visto, carrinho, carrinho aberto e pedido (com valor; `lib/store-tracking.ts`).
  Domínio próprio do restaurante (ex.: pizzariadoze.com.br abrindo a loja) ainda não existe.
- Acompanhamento em `/pedido/<código>`: status, mapa do motoboy, avaliação e gorjeta via Pix.

### 3.1b Totem de autoatendimento: `/totem/<slug>?t=<id>` (real) e `/totem/<slug>` (demonstração)
- Fluxo por toque: boas-vindas, comer aqui ou levar, cardápio com fotos, adicionais, carrinho, pagamento e senha.
- **Real (PR #36):** cadastro em PDV > Totens (nome, ligado/desligado, comer aqui/levar; modelo `Totem`). O pedido nasce
  `COUNTER` + `AWAITING_PAYMENT` com `totemId`, `consumption`, `ticket` (senha 100 a 999 pelo número) e `payHint`.
  **Sem maquininha integrada:** o cliente paga no caixa (maquininha comum, Pix ou dinheiro); o caixa toca em "Receber"
  na fila do PDV (Vender) e registra o que entrou. Só aí vai para painel/cozinha e entra no caixa (`CounterPayment`).
  Idempotente por `requestKey` (único por loja). Não pago some da fila em 3 h e não entra em nada; "Descartar" cancela.
- Financeiro: `pdv.venda_paga` → **1.9 Totem (autoatendimento)**, linha própria para medir o totem (Dyonis, 28/11). Migração `20261128040000_conta_totem` renumera conta própria 1.9 que já existia.
- Cupom e comanda: "Origem: Totem (autoatendimento)" (`orderOrigin(type, channel, !!totemId)`) + "Senha 136 · Comer aqui".
- Fornalha: totem fixo `7a0e0000-0000-4000-8000-000000000001`.
- **Demonstração:** sem `?t`, não cria pedido nem cobra. Opções `?consumo=aqui|levar|ambos` e `?observacao=nao`.
- Aviso de inatividade em 60 s; sem resposta em mais 20 s, limpa o carrinho e volta ao início.

### 3.2 Painel do restaurante: `/app`
- **Painel de pedidos:** colunas por status, alerta sonoro, impressão automática e detalhe do pedido.
- **Cozinha (KDS):** tela grande com os pedidos em preparo.
- **Cozinha e bar (PR #119):** Cardápio > **Produção e impressão**: "Tudo para a cozinha" (padrão) ou "Separar cozinha e bar";
  estação por categoria com exceção por produto (ordem: modo da loja → produto → categoria → cozinha; regra pura em
  `shared/production.ts`); cada estação usa monitor, impressora ou os dois. A estação de cada item é decidida quando o pedido
  entra na produção (`GET /cardapio/orders/board` chama `ProductionService.assignPending`) e fica gravada em
  `OrderItem.station` / `OrderItemOption.station` (componente de combo com produto de outra estação vai para ela; item de app
  sem produto = cozinha). Cada pedido/rodada ganha uma `OrderStation` por estação com itens (sem comanda vazia): preparo,
  pronto, comanda impressa (`printedAt` idempotente, `printCount`, `printError`) e aviso de cancelamento. O KDS tem Cozinha,
  Bar e Todas; o pedido só fica "pronto" quando todas as estações terminam. Comanda por estação sem preço, com origem e
  mesa/senha; reimpressão marcada "REIMPRESSÃO (2ª via)"; "Não saiu" deixa pendente e a tela da estação imprime de novo.
  **Impressão pelo navegador:** cada impressora precisa de uma tela Cozinha ligada com "Imprimir aqui: Cozinha/Bar" (o
  navegador usa a impressora padrão do aparelho; para sair sem janela, Chrome com `--kiosk-printing`). A tela manda sinal
  (`?impressora=BAR`) e a configuração mostra "tela da impressora ligada/desligada"; comanda que não saiu em 90 s vira alerta
  com "Imprimir aqui". Itens não mudam depois de enviados: mudança vira nova rodada (só a estação afetada recebe) e
  cancelamento avisa só quem já tinha a comanda. Total, pagamento, estoque e NFC-e não mudam.
- **PDV (balcão):** veja a seção 4.
- **Salão (garçom):**
  - pensado para o celular: mesas, rodadas para a cozinha, "pronto para servir";
  - conta da mesa com taxa de serviço opcional, divisão e vários pagamentos;
  - o garçom só vê as mesas dele;
  - QR Code na mesa (liga em "Mesas e taxa de serviço", imprime a folha): o cliente abre `/mesa/<código>`, pede direto
    para a cozinha (entra na conta da mesa, rodada "Cliente (QR)") e vê a conta; a conta é pedida ao garçom. Trocar código invalida o QR antigo. API em `salao.service.ts`.
  - painel (PR #126): cada cartão é a mesa vista de cima, com os lugares em volta. Verde = livre; amarela = em
    atendimento (pessoas, tempo, saldo `total − pago`); laranja = prato pronto; azul = paga, falta liberar; aberta há
    12 h ou mais = esquecida (faixa escura, conta em Precisam de ação); topo com ocupação, a receber e filtros Todas/Livres/Em atendimento/Precisam de ação; ordem por
    prioridade (pronto para servir → paga para liberar → esquecida, empate = espera mais antiga; "chamar garçom" e "pedir a conta" saíram do QR a pedido do Dyonis: o cliente pede ao garçom) ou
    número; filtro por garçom. O botão do cartão é Fechar conta (mesa paga: Liberar mesa); no fechamento, "Recebimento externo" (maquininha por fora, `POST tabs/:id/close { external: true }`) registra o que falta como cartão e libera a mesa, deixando a cozinha terminar; "Na cozinha" conta **rodadas**. Regra pura em
    `shared/salao-panel.ts`. `DiningTable.capacity` opcional (nunca inventado); pessoas com +/− na abertura e corrigidas
    na mesa (`PATCH tabs/:id { people }`). Liberar a mesa encerra os chamados dela. Atualiza pelo polling de 6 s.
- **Fidelidade:** programa, prêmios, níveis, clientes e extrato.
- **Cardápio e pedidos:** cardápio, loja online, horários de agendamento, bairros, cupons, canais (iFood, 99Food, Keeta),
  pagamento online (Asaas) e WhatsApp.
  A conta Asaas do restaurante (aba Loja online) também é conectada pela nossa equipe em Admin > Restaurantes > (restaurante) > "Conta Asaas do restaurante", com passo a passo: implantação entrega a conta pronta (PR #72). Ao conectar, o sistema confere no Asaas se a conta tem **chave Pix ativa** (`GET /pix/addressKeys`); sem ela, não conecta e avisa para cadastrar a chave. Pix que saiu sem QR Code mostra a fatura do Asaas e a página do pedido busca o QR de novo (no máximo a cada 20 s).
- **WhatsApp marketing** (Cardápio > WhatsApp marketing; `whatsapp/marketing.service.ts`, regras em `marketing-rules.ts`): pelo número da loja (Evolution).
  Automáticas: cliente sumido (N dias, uma vez por "sumiço"), aniversário (o carrinho pergunta dia/mês só com ela ligada) e pedir avaliação
  (X min depois de concluído). Campanhas para todos, ativos ou sumidos, com cupom do restaurante e prévia. Fila `whatsapp_outbox` (sem repetir por
  `dedupeKey`): uma mensagem a cada 20 a 40 s por loja, só 9h às 21h de Brasília, até 250 por dia, só quem pediu no último ano. Toda mensagem
  leva o link `/sair/<token>` (assinado) para o cliente sair da lista (`Customer.marketingOptOut`).
  **Cadastro e autorização (PR #120):** campanha, aniversário e cliente sumido vão só para quem autorizou
  (`Customer.marketingConsent = GRANTED`, com data, origem CHECKOUT/CONVITE/PERFIL/LINK_SAIR e versão do texto; histórico em
  `customer_consent_log`). Clientes antigos sem escolha ficam fora até aceitar. A autorização é conferida ao montar o público,
  ao enfileirar e de novo antes de cada envio; revogar tira as ofertas pendentes da fila. Avisos do pedido e pedido de avaliação
  não dependem dela. No cardápio: convite discreto com "Agora não" (some por 30 dias), checkout pede aniversário (opcional, 29/02 vale
  e comemora em 28/02 nos anos sem 29) e a opção de ofertas, desmarcada; sem tocar nela, a escolha anterior continua. Número que já tem
  cadastro só muda nome/aniversário/autorização com o WhatsApp confirmado por código de 6 números (`/public/stores/:slug/cliente`,
  `cardapio/customer-session.ts`; chave assinada por loja e número, 90 dias); sem confirmar, o pedido sai e a tela pede o código.
  Painel mostra só contagens (autorizaram, sem escolha, não querem, aniversariantes do mês).
- **Entregas:** motoboys (link secreto `/entregador/<token>`), lotes, código de 4 dígitos, ocorrências, histórico e mapa ao vivo.
  - **Painel Motoboy** (PR #148, menu próprio `/app/motoboy` e aba em Entregas): colunas Sem motoboy, Aguardando retirada,
    A caminho e Entregues, com itens, tempo na etapa, produção cozinha/bar e link de rastreio. Atribuir o motoboy não tira o
    pedido do restaurante (lote `ASSIGNED`); o motoboy confere os itens e toca **Confirmar retirada** só nos pedidos prontos
    que pegou (tudo ou nada, toque repetido não duplica evento nem mensagem). Aí o pedido fica "A caminho" com horário e quem
    retirou. Reatribuir e tirar do motoboy só antes da retirada. Rastreio do cliente mostra "Pronto · aguardando motoboy" e o
    horário de cada etapa, e atualiza sozinho; o PDV copia o mesmo link nos pedidos por telefone. Retirada no balcão fica fora.
    **Mapa ao vivo no rastreio** (regra `cardapio/tracking-map.ts`): na entrega, do pago até "A caminho", o cliente vê a loja
    (`Store.storeLat/Lng`) e a casa (`Order.destinationLat/Lng`); a caminho, o motoboy aparece andando suave (GPS do app a cada
    10 s, sinal com mais de 3 min some), com linha até a casa e a distância em linha reta. Sem endereço localizado, o cliente pode
    mostrar a própria posição (fica só no navegador). Some depois de entregue.
  - **App Restora360 Motoboy** (PR #153, guia `docs/app-motoboy.md`): endereço fixo `/motoboy` (vai para `/entregador/app`),
    instalável (PWA). Entra com CPF + senha de 6 números (`CourierAccount`, bcrypt; um CPF pode ter várias lojas, uma por
    `Courier.accountId`). Dono/gerente libera em Entregas > Motoboys ("Liberar app") e recebe uma senha provisória, trocada no
    primeiro acesso; "Esqueci minha senha" manda código pelo WhatsApp da loja ao celular cadastrado. Tentativas erradas travam
    por CPF e por IP com espera crescente (`entregas/courier-auth-rules.ts`). As ações chamam as mesmas regras do link secreto,
    que continua valendo. Service worker guarda só ícones e manifesto.
- **Gestão (dono e gerente):**
  - **Indicadores** (PR #45, aba da Gestão, API `GET /gestao/indicadores?from&to`): faturamento pelo valor pago, pedidos, ticket
    médio e comparação com o período anterior; vendas por origem (`orderOrigin()`), por hora, dia da semana e dia a dia
    (Brasília); lucro e margem vindos da DRE; curva ABC dos produtos (A até 80%, B até 95%) com margem pela ficha.
    Salão: a conta da mesa conta como uma venda. Regras puras em `gestao/indicators.ts`;
  - **Indicadores > Entregas e motoboys** (PR #47, `GET /gestao/indicadores/entregas`): entregas por dia, semana e mês,
    dias com mais entregas, tempo médio, ocorrências, ranking dos motoboys (mais e menos entregas) e bairros;
  - **Pessoas > Organograma e salários** (PR #47): setor e "responde a" no funcionário (`Employee.sector`, `managerId`,
    sem ciclo: `orgTree`/`wouldCycle` em `@delivery360/shared`), custo por setor e relação de funcionários para imprimir;
  - plano de contas, lançamentos e DRE;
  - margem dos produtos e canais de venda (repasses);
  - **CMV por prato** (Lucro > CMV por prato, `GET /gestao/painel-cmv?from&to&channel`): marcador do CMV do mês com a meta da loja, resumo em
    frases, mapa do cardápio (Estrelas; Vendem muito, sobra pouco; Joias escondidas; Para repensar) e um cartão com foto por prato, em grade ou lista (preço, margem contra a meta,
    custo, taxas, o que sobra, comparação com o mês anterior). Ao abrir: o que pesa na ficha, quanto sobra em cada canal, conselho e simulador de preço com
    "Mudar o preço". Conta pedidos concluídos com o custo gravado na venda; sem ficha fica fora da conta. Regra em `shared/cmv-panel.ts`;
  - **Promoções e prejuízo** (PR #78, aba da Gestão): alerta das vendas abaixo do custo no mês, por canal e produto
    (`GET /gestao/prejuizo?from&to`; aviso vermelho no Resumo) e simulador de promoção dos apps (lucro ou perda por pedido,
    preço mínimo, preço da meta e desconto máximo; `GET /gestao/simulador-promocao` traz produtos, custo e taxas).
    Mesma conta da DRE: comissão, taxa e imposto sobre o que o cliente pagou; a parte que o app banca volta no repasse.
    Regras puras em `shared/promo-loss.ts` (`orderItemsResult`, `simulatePromo`). Combo vindo do app sem as escolhas usa
    o custo das opções mais baratas (`comboMinCost`); opção de combo segue a ficha do produto ligado (`optionCost`);
  - impostos e taxas;
  - pessoas: funcionários, folgas e folha gerencial.
  - **Pessoas > Funcionários e escala** (PR #48): botões Editar e Excluir (`DELETE /gestao/employees/:id`; quem já está
    em folha fechada não sai, a tela pede "Desligar"); Cargo e Setor são listas com busca (`<Combobox>`, `ROLES`/`SECTORS`
    + `mergeOptions` no shared) que aceitam inserir valor novo; Salvar trava durante o envio (sem cadastro em dobro).
    Escala: vários dias soltos de uma vez (`POST /gestao/absences/days`) e painel de folgas do mês para imprimir/PDF
    ou mandar no grupo do WhatsApp (`FolgasBoard`, impressão via `.print-only-area` no `globals.css`).
  - **Pessoas > Folha do mês: recibos e relatórios** (PR #53): com a folha fechada, `GET /gestao/payroll/:month/recibos.pdf`
    (A4, duas vias para assinar, valor por extenso em `gestao/extenso.ts`; `?funcionario=` para um só). Relatórios
    `relatorio.pdf` e `relatorio.xlsx` com `?tipo=analitico|detalhado` (folha aberta sai como prévia). Geração em
    `gestao/payroll-docs.ts` (pdfkit + exceljs).
- **Informe diário pelo WhatsApp**: a API envia o PNG com faturamento, quantidade de vendas, resultado líquido da DRE e rankings por unidades do dia anterior. Os menos vendidos incluem itens ativos e disponíveis no catálogo atual com zero venda. Os indicadores seguem as mesmas regras da Gestão, incluindo o agrupamento das comandas de salão. Fonte Inter embutida em `apps/api/assets/fonts`. Um registro por loja e dia evita envio em dobro; recusa do servidor (4xx) tenta de novo em 10 min até 3 vezes, sem resposta fica "incerto" e não repete sozinho. A equipe vê a prévia (`GET /admin/informe-diario/:tenantId/previa.png?data=`) e pode enviar na hora (`POST …/enviar`). Variáveis: `WHATSAPP_DAILY_REPORT_RECIPIENTS` e `WHATSAPP_DAILY_REPORT_HOUR_BRT` (padrão 9 = 8h de Cuiabá). Além do resumo, vai uma segunda imagem de gráficos: últimos 7 dias (faturamento, pedidos e entregas, dia mais fraco em vermelho), dias da semana mais fracos (média das últimas 4 semanas), vendas por hora (pico) e por canal; o resumo ganhou o cartão Entregas. Para reenviar um dia como teste, use `WHATSAPP_DAILY_REPORT_RESEND=AAAA-MM-DD@AAAA-MM-DDTHH:MMZ` (só libera envios anteriores ao horário-limite, então não repete a cada deploy) e apague a variável depois.
  Configure `WHATSAPP_DAILY_REPORT_RECIPIENTS` como um objeto JSON de slug para número autorizado e mantenha o WhatsApp da loja conectado.
  O processamento começa às 09h de Brasília (08h em Cuiabá) por padrão. Ajuste com `WHATSAPP_DAILY_REPORT_HOUR_BRT`. Uma reserva por conta e data evita duplicidade.
  Se a imagem não chegar, confira a conexão e o registro em `whatsapp_daily_reports`. Status `UNCERTAIN` exige conferir no celular se chegou; para reenviar, apague a linha do dia.
- **Tráfego (dono e gerente, módulo `trafego`)** (PR #54, `/app/trafego`): "Resultado das campanhas". A equipe Restora360
  roda os anúncios (Meta/Google); o dono só vê investimento, pedidos e faturamento das campanhas, clientes novos, custo
  por pedido, ROAS, alcance e cliques, com gráfico por dia/semana/mês e **relatório mensal em PDF**
  (`GET /trafego/resultados?from&to`, `GET /trafego/relatorio.pdf?month=AAAA-MM`). Pedido conta para a campanha pelo
  link `?utm_campaign=<código>` (a loja guarda o clique por 30 dias) ou pelo cupom da campanha dentro das datas.
  Regras puras em `trafego/attribution.ts`; tabelas `ad_campaigns` e `ad_metrics` (números por dia).
- **Admin Restora360** (`/admin`): restaurantes, módulos por cliente, planos e preços (`/admin/planos`), usuários e campanhas da rede.
- **Admin > Tráfego pago** (`/admin/trafego`, PR #54): por restaurante, cadastra campanhas (código do link, cupom, datas),
  copia o link do anúncio, lança números por dia à mão ou por planilha CSV (`data;campanha;investimento;impressoes;alcance;cliques`,
  `POST /admin/trafego/:tenantId/importar`, nada grava se houver erro) e vê o mesmo painel/PDF do dono.
  Campanhas novas têm destino WhatsApp e aceitam mídia por URL HTTPS para Feed, Stories e Reels. O criativo pode ser avulso ou reutilizar um banner ou produto autorizado para a loja.
  O link gerado inclui o marcador da campanha na mensagem preenchida. O webhook Evolution existente usa esse marcador para enviar o cardápio com UTM e contar respostas enviadas.
  Para ativar, configure `WHATSAPP_ADS_ENABLED=true`, o token `WHATSAPP_PILOT_WEBHOOK_TOKEN`, a URL pública e o evento `MESSAGES_UPSERT` para cada instância vinculada.
  Valide com um clique, uma mensagem e um pedido de teste antes da publicação. O painel destaca maior e menor ROAS e mantém os lançamentos manuais e CSV. A veiculação ocorre no gerenciador de anúncios.
  Números da Meta automáticos: a equipe informa a conta de anúncios (`act_...`) da loja e liga cada campanha do painel à campanha da Meta. O sistema puxa investimento, impressões, alcance e cliques por dia a cada 3 horas (últimos 7 dias) e no botão "Sincronizar agora"; o dia vindo da Meta substitui o lançado à mão. Precisa do token `META_ADS_ACCESS_TOKEN` (usuário do sistema do Business Manager da GestorPec, `ads_read`). Passo a passo: `docs/meta-ads.md`.
- **Ramo do restaurante**: no cadastro (Admin → Novo restaurante, lead e proposta do portal de vendas) escolhe-se o ramo numa lista de alimentação com busca ao digitar; ramo fora da lista é cadastrado na hora e aparece para os próximos. Opcional: cadastro antigo segue sem ramo e pode ser informado depois na página do restaurante ou do lead.
- **Carteira e acompanhamento de leads** (guia `docs/portal-vendas.md`): o vendedor registra a situação do contato e o tempo que o decisor pediu; o lead é de quem cadastrou, só o admin transfere; prazo em "Em contato" configurável em `/admin/vendas` (nasce desligado) e repasse automático ao vendedor de maior conversão.
- **Portal de vendas** (PR #64, guia `docs/portal-vendas.md`): vendedor em `/vendas` cadastra leads (funil), monta o pacote
  (plano ou módulos avulsos, preços do cadastro de planos, desconto até o limite) e manda o link `/proposta/<token>` no WhatsApp.
  O vendedor coleta os dados, a senha e a **assinatura presencial** no celular (PDF salvo e enviado por e-mail, PR #67); o cliente paga implantação + 1ª mensalidade (Pix ou cartão, Asaas da GestorPec).
  Pago: cria o restaurante com status **ONBOARDING** (aguardando implantação), módulos contratados, `billingStartsAt` = 1 mês depois
  (da 2ª mensalidade em diante vai na fatura mensal) e o dono. Admin em `/admin/vendas`: vendedores, comissão, propostas, fila de implantação e "Liberar acesso".
  **Anual à vista** (PR #69): 12 × mensalidade do pacote com desconto (padrão 35%, vendedor até 40%, super admin até 45%,
  em Admin → Vendas), implantação fora da base, uma cobrança só no Asaas. Pago: `prepaidUntil` e `billingStartsAt` 12 meses
  depois; a fatura mensal não cobra o pacote pago (`prepaidModuleCodes`) até lá. Regra pura `annualQuote` em `@delivery360/shared`.
  **Proposta inicial e visitas** (PR #118): `/vendas` abre na aba Proposta, com o montador no centro e o resumo fixo ao lado (no celular, total e
  "Continuar para cadastro" no rodapé). Etapas: plano e valores → cliente (procura lead pelo WhatsApp/nome antes de cadastrar) → confirmar
  (servidor recalcula; preço mudou = nova confirmação) → assinatura presencial e cobrança. Aba Visitas: registrar visita com 15 resultados
  (retorno agendado exige data/hora; recusa, concorrente e aceite exigem observação), filtros, histórico de alterações e de outras visitas.
  Visita → Gerar/Continuar proposta, Ir para pagamento ou Acompanhar pagamento; origem Visita fica na proposta e no painel do admin.

### 3.3 Papéis
- Dono (OWNER).
- Gerente (MANAGER).
- Caixa (CASHIER): balcão, caixa, pedidos, salão e entregas; sem cozinha, cardápio, clientes nem financeiro.
- Garçom (WAITER): só o salão.
- Cozinha (KITCHEN): só a tela da cozinha, sem preço, telefone nem endereço do cliente.
- Funcionário (STAFF): toda a operação, inclusive a cozinha; sem financeiro.
- O dono cria e altera os acessos em **Equipe** (`/app/equipe`), sem limite de pessoas em nenhum plano. O admin cria a loja e o primeiro
  acesso do dono (e sócios que entram como dono).
- Equipe Restora360: super admin, gestor de conta e vendedor (SELLER, só o portal `/vendas`).

---

## 4. PDV e nota fiscal (PR #32)

- **Caixa:**
  - abre com o fundo de troco e registra sangria (tirar) e suprimento (colocar);
  - fecha contando a gaveta e mostra se bateu, faltou ou sobrou;
  - o resumo por forma de pagamento soma balcão e salão.
- **Venda:**
  - itens do cardápio, cliente opcional, CPF/CNPJ na nota e desconto;
  - vai para a cozinha ou sai entregue na hora.
- **Pagamento:**
  - Dinheiro (com troco), Pix, Débito ou Crédito;
  - **vários cartões** na mesma venda;
  - **rateio entre clientes** (divide o total por N pessoas, cada uma com a sua forma e o seu nome);
  - padrão é **pagamento único** na forma escolhida; dividir/ratear só abre no link "Dividir pagamento";
  - **Pix com QR Code** (loja com Asaas conectado): o caixa gera o QR na tela (`PdvPixCharge`, conta Asaas da loja, **sem split** e sem comissão: só venda online paga comissão), confere pelo webhook e por consulta a cada 5 s, e a venda fecha sozinha quando o Pix cai. "Já recebi por fora" registra sem QR. Sem Asaas, o Pix só é registrado.
- **Depois de finalizar:** volta direto para nova venda; aviso no topo com troco, Imprimir cupom e Ver PDF. Impressão automática é opcional (Configurações > Impressoras, desligada por padrão).
- **Cupom:** em cada venda, **não fiscal ou NFC-e**. Sai na térmica (58 ou 80 mm, com vias e rodapé) e em **PDF**.
- **Origem em todo cupom:** PDV (balcão), Telefone, Cardápio Digital, Salão, Totem, iFood, 99Food ou Keeta.
- **Impressoras (PR #84):** o dono escolhe o modelo do caixa e da cozinha numa lista pronta (`shared/printers.ts`: Epson TM-T20, Elgin i9/i8, Bematech MP-4200 TH/MP-100S TH, Daruma DR800, Tanca TP-650, Sweda SI-300, Control iD Print iD, Knup KP-IM607 58 mm + genéricas). O perfil traz papel, colunas, guilhotina, gaveta, acentos (CP850/CP860) e dica de driver; botão "Imprimir página de teste". Impressão hoje: janela do navegador (driver do fabricante); comandos ESC/POS já prontos (`escposDocument`) para a futura impressão direta sem janela (programinha no caixa), que também vai abrir a gaveta.
- **NFC-e:**
  - dados fiscais (CNPJ, IE, UF, regime, CSC, série, NCM/CFOP/CSOSN padrão e por produto);
  - chave de acesso, QR Code, cancelamento em até 30 min;
  - emissor **Focus NFe** (PR #86): emitir, consultar (nota que ficou "processando") e cancelar; token da empresa por loja (cifrado) ou token geral `FOCUS_NFE_TOKEN_HOMOLOG/PROD`; CNPJ, certificado A1 e CSC ficam no cadastro da empresa na Focus. Guia: `docs/nfce-focus.md`;
  - **emissor simulado** continua para teste sem certificado.
- **Maquininha Point (Mercado Pago):** com a conta Mercado Pago conectada e a máquina ligada em PDV > Nota fiscal, impressoras e maquininha, débito e
  crédito vão para a tela da máquina e a venda fecha na aprovação. Sem ela, o cartão continua só registrado. Guia: `docs/mercado-pago.md`.
- **Maquininha Stone (Connect 2.0):** com a chave da conta Stone da loja e o número de série da máquina, o valor vai do PDV para a lista de pedidos da
  máquina (ou direto na tela, se a Stone liberar). Aceita pagamento em partes; o estorno é feito na máquina e o PDV confere. Começa desligada. Guia: `docs/stone.md`.
- **Financeiro:** cada pagamento do balcão entra pago na conta 1.8 Balcão (PDV).
- **Fiado (venda a prazo):** forma "Fiado" no pagamento da venda do balcão (sozinha ou junto com outras). Pede telefone,
  nome e vencimento (padrão 30 dias); a dívida (`FiadoCharge`) fica no nome do cliente. Limite por cliente (dono/gerente).
  Aba **PDV > Fiado**: quem deve, quanto venceu, extrato e "Receber" (parcial ou total, abate a compra que vence antes,
  `FiadoPayment` idempotente). No caixa: a venda fiada aparece em "Fiado (a receber)" e não entra na gaveta; o
  recebimento entra na forma usada no caixa aberto. Financeiro: a venda fica em aberto em 1.8 (sem taxa); cada
  recebimento (`fiado.pagamento`) vira um lançamento pago (competência da venda, caixa no dia do pagamento) e o aberto
  diminui. Venda com parte paga não cancela. Totem e site recusam. NFC-e: tPag 05 (crédito loja).
- **Fiado na entrega/retirada por telefone:** no pedido por telefone, "Pagar na entrega" tem a opção "Fiado (anotar na
  conta do cliente)" com vencimento opcional: a dívida já entra no PDV > Fiado no nome do cliente do pedido (limite
  conferido antes de criar o pedido) e o motoboy vê "Fiado: não cobrar". Na prestação de contas ("Receber") também dá
  para lançar no fiado (cliente não pagou na porta), sozinho ou junto com outra forma. Financeiro (`pedido.recebido_no_local`):
  a parte fiada sai da venda paga (`order:<id>:sale`) e fica em aberto em `pdvpay:<pagamento>:sale`, com o vencimento;
  o `fiado.pagamento` baixa como no balcão. Cancelar o pedido cancela a dívida (com parte paga, não cancela).
- **Pedido por telefone (PR #147):** no Vender, o atendente escolhe Balcão (atalho de sempre), Telefone · Retirada ou
  Telefone · Entrega. Origem (`Order.viaPhone` → "Telefone") e modalidade (`type` PICKUP/DELIVERY) são separadas.
  Usa o mesmo caminho do pedido do cardápio (`createPublicOrder(..., staff)`): preço, taxa por bairro/distância, cupom,
  Pix/link seguro pelo Asaas (só entra na cozinha depois do webhook) ou pagar no local com troco. Não trava pelo horário
  da loja e não agenda. Entrega exige nome, telefone, rua, número e bairro (`shared/phone-order.ts`); CPF opcional,
  conferido; cidade/UF em `Order.addressCity`; o último endereço do cliente aparece para o atendente confirmar.
  Cozinha mostra ENTREGA/RETIRADA e a etiqueta Telefone; pronto de entrega = "Aguardando motoboy" na tela Entregas.
  Código de entrega sorteado (`randomDeliveryCode`): o atendente vê ao registrar e em Pedidos por telefone, o cliente recebe
  no WhatsApp e na página do pedido; o app do motoboy não mostra. Pedido antigo sem código segue nos 4 últimos números.
  Motoboy vê o telefone inteiro (só no pedido por telefone), cidade, CEP, referência e "Pago" ou "Cobrar R$ X" com troco
  (`paymentSituation`). Pago no local **não baixa ao entregar**: o caixa registra em PDV > Pedidos por telefone > Receber
  (retirada ou prestação de contas do motoboy), com forma efetiva, troco e quem recebeu (`CounterPayment` no caixa
  aberto, evento `pedido.recebido_no_local` baixa o 1.2; não lança 1.8). Pix não pago pode virar "pagar no local"
  (cancela a cobrança no Asaas antes). Cancelar depois de receber gera devolução 2.5.

### Chamar motoboy com aceite e ordem pelo GPS (PR #166, itens 05/06/07)
- **Chamar pelo app** (Painel Motoboy, "Chamar motoboy pelo app"): só motoboys da própria loja que ligaram "Disponível para
  chamadas", sem outra corrida e com localização de até 3 min. A oferta toca para um por vez (45 s, som e vibração, Aceitar/Recusar),
  do mais perto da loja para o mais longe; até 5 min só quem está a até 3 km (se não sobrar ninguém perto, já chama o de longe);
  depois de 5 min, todos; 10 min sem aceite = pendência, onde a loja põe acréscimo e chama de novo. O aceite é de um só
  (atômico) e vira lote travado: a loja não troca nem tira o motoboy, só o suporte da Restora360. Acréscimo entra no 6.1.
  Pedido atribuído à mão, cancelado ou já despachado sai da chamada sozinho; sem pedido sobrando, ela é encerrada e para de tocar.
  Código: `entregas/delivery-call.service.ts`, regra `shared/delivery-call.ts`.
- **Ordem pelo GPS (07):** sem trava. O app mostra primeiro a entrega mais perto de onde ele entregou por último (ou da loja);
  entregar outra pede motivo (cliente pediu, caminho, trânsito, endereço próximo, outro), que aparece no detalhe do pedido.
- A posição do motoboy só é guardada com entrega na rua ou com "Disponível para chamadas" ligado.

### Avisos e cadastro do motoboy (Entregas > Avisos / Motoboys)
- **Avisos:** aviso, orientação ou incentivo/bônus, para todos ou um motoboy, com validade opcional e envio opcional no
  WhatsApp da loja. Aparecem no app do motoboy com "Entendi"; a loja vê quantos e quem leu. "Tirar do app" some do
  celular e fica no histórico. Publicar e tirar: dono e gerente.
- **Cadastro:** "Editar cadastro" no card do motoboy (dono e gerente): nome, celular, placa, moto, chave Pix do repasse,
  valor por entrega e observação interna (o funcionário não vê Pix nem observação). CPF e senha do app seguem em
  "App Restora360 Motoboy".

### Acerto do motoboy (Entregas > Acerto, dono e gerente)
- Mostra quanto cada motoboy recebeu em dinheiro, menos o que ganhou em entregas e gorjetas, e dá baixa em um clique
  (`entregas/courier-settlement.service.ts`, regra `shared/courier-settlement.ts`, `GET/POST /entregas/acertos`).
- Saldo positivo: ele devolve em dinheiro. Negativo: a loja paga, por Pix ou em dinheiro da gaveta.
- **Sem contar duas vezes:** a venda em dinheiro do site e dos apps já está no financeiro desde a entrega, então entra na
  gaveta como suprimento; a do telefone só vira recebida no acerto (mesmo caminho do "Receber"). O que ele ganhou sai como
  sangria. A gaveta muda exatamente o que trocou de mão. O 6.1 já pago à mão em Contas a pagar não é pago de novo.
- Cada pedido entra em um acerto só (`CourierSettlementItem.orderId` único). A tela manda os valores que mostrou: se mudaram,
  a API recusa. Sem caixa aberto dá baixa fora da gaveta, menos quando há telefone em dinheiro (precisa abrir o caixa).
- Conta a partir de `Courier.settleFrom` (a publicação desta versão ou o cadastro do motoboy) e até 60 dias. Cartão na
  maquininha aparece só para conferir. O troco que a loja adiantou não entra. Não há desfazer pela tela.

### Chat da entrega (motoboy ↔ cliente)
- Abre quando o motoboy confirma a retirada e fecha na entrega ou no cancelamento (regra `shared/delivery-chat.ts`,
  `entregas/delivery-chat.service.ts`, tabela `DeliveryChatMessage`).
- App do motoboy: "Chat com o cliente" no cartão (com o número de mensagens novas). Com o GPS a até 200 m do endereço
  (sinal de até 3 min), aparece "Cheguei · avisar o cliente", que manda a mensagem pronta e abre a conversa. Respostas
  rápidas dos dois lados; até 300 caracteres e 40 mensagens por lado por pedido.
- Cliente: card "Fale com o entregador" na página do pedido (`/pedido/<código>`), com aviso "chegou na frente do seu
  endereço". Mensagem do motoboy também vai ao WhatsApp do cliente pelo número da loja, com o link para responder (só
  pedidos do próprio cardápio/telefone; no máximo um aviso a cada 3 min; nunca trava o chat).
- Loja: a conversa aparece no detalhe do pedido (só leitura), com o resultado do aviso no WhatsApp.
- Rotas: `GET/POST /public/courier/:token/orders/:id/chat`, `/public/courier-app/couriers/:id/orders/:id/chat`,
  `GET/POST /public/orders/:code/chat`, `GET /entregas/orders/:id/chat`.

### Carteira de clientes (`/app/clientes`, dono e gerente)
- Lista quem já comprou (ou tem fiado): pedidos concluídos, quanto gastou, ticket médio, último pedido e alertas
  (cancelamentos do cliente, reclamações do motoboy, fiado em aberto/vencido). Busca por nome/telefone e filtro por faixa.
- **Score 0 a 100** (`shared/customer-score.ts`): parte de 50; soma por pedido concluído (com teto) e por "tudo certo" do
  motoboy; tira por cancelamento do cliente, reclamação do motoboy, fiado vencido e 60 dias sem pedir. Cada cliente mostra
  "De onde vem o score". Pesos editáveis pela loja (`Store.customerScoreWeights`). Faixas: 75+ Ótimo, 50+ Bom, 30+ Atenção.
- **Cancelamento com causa** (`Order.cancelCause`): ao cancelar no Painel de pedidos, o dono escolhe "Do cliente" ou "Da
  loja"; devolução do motoboy (ninguém atendeu, recusou, endereço não achado) conta como do cliente; Pix/cartão vencido =
  pagamento. Só o do cliente tira ponto.
- **Resumão e recompra** (`shared/customer-insights.ts`, `GET /cardapio/carteira/resumo?dias=`): no topo, clientes
  ativos x sem pedir há mais de X dias (7/15/30/60/90; quantos desses aceitam ofertas), os 10 itens mais pedidos e os
  pedidos por hora (últimos 90 dias, concluídos, fuso da loja). Clicar nos sumidos ou num item filtra a lista
  (`?sumidos=X`, `?produto=<id>`). Cada linha mostra o que o cliente mais pede. No cliente: "O que mais pede", hora em que
  costuma pedir, dica de recompra (favorito parado há muito tempo) e botão "Oferecer no WhatsApp" (wa.me com texto
  pronto) só com `marketingConsent = GRANTED`. Histórico de pedidos com os itens (até 100), abrindo o detalhe do pedido.

---

## 5. Regras de negócio do Dono (não mudar sem falar com o Dyonis)

1. **O caixa e as contas a receber mostram o valor que o cliente pagou de fato**, para bater no fechamento.
   Descontos, cupons, promoções e fidelidade aparecem só como dedução na DRE (conta 2.4).
2. **Pagamento online pelo Asaas ou pelo Mercado Pago (`docs/mercado-pago.md`), na conta de cada restaurante.** A Restora360 não guarda dinheiro. Pix e cartão com
   checkout transparente (sem telas do Asaas).
   - **Comissão da Restora360 por venda online (split do Asaas):** % e/ou valor fixo, padrão da rede e taxa própria por
     restaurante (`/admin/comissao`, só super admin). O Asaas separa a comissão na hora e manda para a carteira da
     Restora360 (`ASAAS_PLATFORM_WALLET_ID` / `_SANDBOX`). Fica em `Order.platformFeeCents` e no DRE do restaurante em
     **2.6 Taxa da plataforma**, já paga; a venda continua pelo valor pago. Se o Asaas recusar o split, a venda sai sem
     comissão (nunca trava a loja). A conta que recebe é a da **GestorPec** (empresa dona da Restora360).
   - **Desde 21/12/2026 (decisão do Dyonis) só venda paga online paga comissão.** Maquininha, dinheiro, balcão, totem,
     salão e Pix do PDV não pagam (faturas antigas continuam valendo). A **fatura mensal** pelo Asaas da GestorPec (`ASAAS_PLATFORM_API_KEY`, boleto/Pix/cartão). Admin
     fecha o mês em `/admin/comissao` (prévia, relatório por venda com a origem, reenviar, marcar paga, cancelar). Dono vê
     em `/app/faturas` e aviso de atraso no painel; na Gestão vira conta a pagar 2.6. Bloqueio da loja online por atraso:
     só se ligado no admin (desligado por padrão). Baixa pelo webhook `/public/webhooks/asaas-platform`
     (`ASAAS_PLATFORM_WEBHOOK_TOKEN`) ou pelo botão "Atualizar pagamentos". Venda no site **sem split** (carteira
     não configurada, taxa 0 na hora ou Asaas recusou) entra na fatura mensal com a mesma taxa.
   - **Financeiro da plataforma** (`/admin/financeiro`, só super admin; PR #63): faturamento por restaurante (site,
     fora do Asaas, apps), comissão = split já recebido + fatura (faturada e "a faturar", prevista com a taxa de hoje),
     faturas pagas/em aberto/atrasadas, gráfico por dia ou mês e planilha CSV. API `GET /admin/commission/report`;
     regras puras em `comissao/platform-report.ts`. A tabela de `/admin/comissao` usa o mesmo cálculo.
3. **WhatsApp de status** sai do número da própria loja (QR Code, Evolution API), não da API oficial da Meta.
4. **Todo cupom (fiscal ou não) mostra a origem do pedido.**
5. **No PDV, a loja escolhe cupom não fiscal ou NFC-e** em cada venda (há donos que não emitem nota).
6. **No PDV pode haver vários cartões e rateio entre clientes.**
7. Escolhas feitas por mim e ainda não confirmadas pelo Dyonis:
   - o clube da fidelidade não soma com cupom;
   - os pontos só entram com o pedido entregue;
   - o pedido agendado continua "pago", com marcação de "agendado".

### Plano de contas (resumo)
- **Receita:**
  - 1.1 Salão;
  - 1.2 Loja online;
  - 1.3 iFood;
  - 1.6 99Food;
  - 1.7 Keeta;
  - 1.8 Balcão (PDV).
- **Dedução 2.6:** taxa da plataforma (comissão da Restora360).
- **Deduções:**
  - 2.1 Impostos;
  - 2.2 Comissão de apps;
  - 2.3 Taxas de cartão e Pix;
  - 2.4 Descontos (só DRE);
  - 2.5 Cancelamentos.
- **Custos e despesas:**
  - 3.x CMV;
  - 4.x Pessoal;
  - 5.x Ocupação;
  - 6.x Entrega;
  - 7.x Marketing;
  - 8.x Administrativas.
- **Fora da DRE:** 11.x Valores de terceiros (gorjetas e taxa de serviço).

---

## 6. Histórico de entregas (PRs)

| PR | O que entregou |
| --- | --- |
| #1 a #5 | Fundação, loja online, painel e cozinha, entregas com motoboy, mapa ao vivo |
| #7 a #11 | Ocorrências e avaliação, Gestão financeira, ficha técnica e CMV, canais (iFood, 99Food, Keeta), pessoas e folha, Pizzaria Simulada |
| #12 a #26 | Ajustes de loja, cupons e campanhas, Asaas (Pix e cartão), WhatsApp, Fornalha (loja modelo com fotos), financeiro pelo valor pago |
| #27, #29, #31 | Salão e garçom, papel Garçom, mesas por garçom |
| #28 | Fidelidade |
| #30 | Pedido agendado |
| #32 | PDV, caixa, cupom não fiscal e NFC-e, PDF, impressoras, origem no cupom, rateio |
| #33 | Totem de autoatendimento em modo demonstração |
| #38 | Importação simulada do cardápio do iFood (prévia, sem duplicar, preço do iFood separado) |
| #36, #37 | Totem real: cadastro, pedido com senha e comer aqui/levar, paga no caixa (sem maquininha), fila no PDV, cozinha; receita em 1.9 Totem |
| #47 | Entregas e motoboys por dia/semana/mês, organograma, relação de funcionários e franquia simulada Pizza Cerrado (6 unidades em MT) |
| #45 | Indicadores: vendas por origem, horários, dias, resultado da DRE e curva ABC |
| #54 | Tráfego pago: campanhas lançadas pela equipe (manual/CSV), resultado por link UTM ou cupom, painel do dono e PDF mensal |
| #65 | Planos e módulos com preço, PDV e Salão como módulos próprios, mensalidade na fatura mensal, `/admin/planos`, `GET /public/catalog`, preços no site |
| #118 | Portal de vendas abre na Proposta (montador central em etapas); aba Visitas com resultados e observações; visita → proposta → cobrança, idempotente |
| #126 | Painel do salão: sinais por mesa, filtros, prioridade, lugares e pessoas |
| #120 | Cadastro do cliente no cardápio (convite, código pelo WhatsApp, aniversário) e campanhas só para quem autorizou ofertas |
| #70 | Argumento de venda ao lado do plano na tela do vendedor (texto padrão sem prometer número, editável em Admin → Vendas) |
| #69 | Plano anual à vista no portal de vendas: cards anual × mensal, limites 35/40/45%, cobrança única (Pix/cartão), 12 meses pagos sem fatura mensal |
| #64 | Portal de vendas: leads, proposta, contrato Autentique, cobrança no fechamento (Asaas GestorPec), restaurante "aguardando implantação", `/vendas`, `/proposta/<token>`, `/admin/vendas` |
| #76 | QR Code na mesa: cliente pede pelo celular, chama o garçom e pede a conta; chamados no salão e folha de QR para imprimir |
| #77 | Cashback na fidelidade: % de volta em reais, uso no checkout, vencimento, devolução no cancelamento e saldo no painel |
| #59 | Site institucional Restora360 em `site/` (estático, GSAP + Lenis, prints reais), serviço `restora360-site` no `render.yaml`, guia `docs/site-institucional.md` |
| #84 | Impressoras térmicas: 10 modelos pré-configurados, página de teste, ESC/POS pronto |
| #34 | Hub iFood (1º PR, simulado): webhook `POST /public/webhooks/ifood` assinado (`IFOOD_WEBHOOK_SECRET`), restaurante pelo merchantId, eventos com estado e reprocessamento, vínculo com situação do iFood, cancelamento, comissão/taxa/desconto do iFood no financeiro |
| #88 | Ficha técnica: "Produto pronto" (revenda), resumo item por item e **Preparos** (aba em Cardápio: matéria-prima + rendimento = custo por unidade; "+ Preparo" na ficha do lanche, custo acompanha a receita). Sem estoque ainda |
| #89 | **Estoque** (aba em Cardápio): compra do mercado entra no estoque com custo médio e vira UMA conta a pagar (3.1/3.2/3.3); produção de preparo tira a matéria-prima e soma o pronto; venda (todos os canais) baixa pela ficha técnica e o cancelamento devolve; contagem/perda; "quanto dá para montar" |
| #95 | Relatório de testes 05/12: caixa do PDV atualiza ao cancelar; compra já usada não cancela; opção "Parar de vender sem insumo" (padrão avisa); horários no fuso de Brasília; lucro gerencial com CMV da ficha; custo do motoboy na baixa pelo painel; PDF de tráfego segue o mês; desconto do PDV validado; carga do motoboy no despacho |
| #73 a #77 | Gaps dos concorrentes: taxa por km, Meta Pixel/GA4 por loja, WhatsApp marketing, QR Code na mesa, cashback |
| #78 | Alerta de promoção com prejuízo e simulador de promoção dos apps |
| #79 a #83 | iFood real: login, polling, confirmar/despachar, item sem código PDV entra no painel, "Trazer pedido" pelo ID (testado em produção, pausado) |
| #85 | Loja fixa de teste Lobão Burger |
| #86 | NFC-e real pela Focus NFe (homologação validada em 02/12) |
| #90 | Cardápio: adicionais sem janelas do navegador |
| #91 | PDV: pagamento único por padrão, volta para nova venda, Pix com QR Code no caixa (Asaas da loja, sem split) |
| #147 | Pedido por telefone no PDV: retirada e entrega, origem Telefone, taxa, Pix/link ou pagar no local, Aguardando motoboy, cobrança no app do motoboy, recebimento no caixa |
| #148 | Painel Motoboy: atribuir separado da saída, Confirmar retirada no app do motoboy (atômica e idempotente), reatribuir antes da saída, rastreio com "Pronto · aguardando motoboy" e horários, link de rastreio no PDV |
| #155 | Rastreio do cliente com mapa ao vivo: loja, motoboy andando e casa do cliente, distância |
| #156 | Alertas no celular do cliente: só a etapa atual, sem repetir, até 5 tentativas, link Acompanhar pedido em todo aviso e resultado do aviso na linha do tempo do pedido |
| #153 | App Restora360 Motoboy instalável: CPF + senha de 6 números, senha provisória da loja, Esqueci minha senha pelo WhatsApp, várias lojas, limite de tentativas, link antigo mantido |
| #149 | Home: botão Abrir/Fechar cardápio digital (pausa só o site, inclusive agendado; validada no servidor; PDV, telefone, totem, mesa e apps seguem) |
| #119 | Cozinha e bar: produção por estação (categoria/produto), KDS Cozinha/Bar/Todas, comanda por estação, reimpressão, falha e aviso de cancelamento |
| #172 | Home: "Você deixou de pagar R$ X ao iFood" no mês (pedidos próprios de entrega e retirada × taxa do iFood da loja ou 12% + 3,2%, menos a comissão da Restora360 do pago online) |
| #173 | Comissão só nas vendas pagas online: a fatura mensal deixa de cobrar balcão, salão, totem, dinheiro e maquininha (decisão de 21/12) |
| #174 | Estoque: alerta de preço do insumo na compra (pratos que perderam margem e preço sugerido que devolve a margem, aplicado com um clique) |
| #175 | Gerente de lucro: o dono pergunta o lucro no painel ou pelo WhatsApp da loja (celulares autorizados); respostas prontas sem IA e pergunta livre com IA barata (Haiku) e limite por loja/dia |
| #176 | Portal de vendas: diagnóstico de lucro grátis com a planilha do iFood do restaurante (quanto o iFood leva e quanto sobra com parte dos pedidos no canal próprio) e PDF para o dono |
| #177 | Robô de pedidos no WhatsApp da loja (liga no Cardápio > Loja): cardápio, horário, entrega, pagamento, sugestão do prato de maior margem com link que abre o prato, IA barata com limite e pausa quando a equipe responde |
| #186 | Minhas lojas: abas Comparar (origem, cancelados, pico, mais vendidos), Resultado (DRE somada), Estoque e Clientes de todas as lojas, e Copiar cardápio (produtos e preços da loja modelo para as outras, com prévia) |
| #178 | Várias lojas num painel: o dono ou gerente de 2+ lojas vê hoje, mês, ticket, parte de cada loja e comparação com o mesmo período do mês passado, e troca de loja com um clique (Minhas lojas) |
| #179 | Patrocínio dos banners da rede por empresas de outros ramos (nunca alimentício; só o admin vende): "Oferecimento" na loja, vistas e toques por loja e relatório pronto para o WhatsApp do patrocinador |
| #180 | Site: case do Lobão Burger (piloto em Várzea Grande-MT), página e PDF; depoimento e números entram por `window.CASE` quando houver 30 dias de movimento |
| case v2 | Case Lobão: linha do tempo do piloto, aviso "números reais em janeiro", quatro números prontos para preencher (período 13/12/2026 a 11/01/2027) e guia `docs/case-lobao.md`; PDF por `scripts/case-pdf.js` |
| #184 | Preço de entrada: Cardápio Digital de R$ 149 para R$ 99,90 (plano e avulso). "Comissão só no que é pago online" com a taxa no site, no portal de vendas, na proposta do cliente e no contrato |
| #198 | Cardápio Digital Grátis até 30 pedidos por mês, só com a comissão do online: contagem, aviso antes, cobrança automática (Pix ou cartão, 12 meses à vista em destaque), pausa do cardápio digital até pagar, venda sem cobrança no portal, contrato e site |
| #187 | Robô de pedidos fecha o pedido dentro da conversa do WhatsApp: entende os itens, pergunta tamanho, endereço e nome, mostra o total com a entrega e manda o Pix copia e cola (chave própria em Cardápio > Loja online, desligada por padrão) |
| #185 | App do dono no celular (`/dono`, instalável): vendas e lucro do dia, pedidos em andamento, alertas, abrir/fechar o cardápio digital e Gerente de lucro; login de 30 dias que cai ao trocar a senha (`docs/app-dono.md`) |
| #218 | Maquininha Mercado Pago Point no PDV: loja, caixa e modo PDV criados pelo painel, débito/crédito na tela da máquina, venda fecha sozinha, devolução ao cancelar (`docs/mercado-pago.md`) |
| #219 | Maquininha Stone no PDV (Connect 2.0): conta por loja, débito e crédito na máquina, pagamento em partes, conferência do estorno; desligada por padrão, falta homologar com a Stone (`docs/stone.md`) |
| #242 | Gerente de lucro com todos os dados: vendas por dia, movimento, horários, origem, pagamentos, estoque, perdas, clientes, entregas, contas, DRE, cancelados, descontos, avaliações e análise geral com o que falta cadastrar; custo das vendas de demonstração da Fornalha corrigido |
| #243 | Menu diário do dono: o menu do Gerente de lucro sai todo dia em JPG no WhatsApp dos celulares autorizados (hora da loja, padrão 9h); ele responde com o número (ou vários) e recebe cada resumo em imagem, com a marca Restora360 e a logo do restaurante |
| (este PR) | Resumos do dia para o dono: no lugar do menu diário, as 15 opções saem sozinhas em JPG em 5 envios de 3 imagens (7h, 9h, 10h30, 14h30 e 16h30 da loja), uma vez por celular e dia; o painel mostra os horários, com prévia e envio na hora |
| robô por áudio | Robô de pedidos entende áudio do cliente (até 1 minuto): transcreve, mostra o que ouviu e monta o pedido como se fosse texto; opção própria em Cardápio > Loja online, desligada por padrão, até 100 áudios por dia; teste pelo microfone no painel. Precisa de `GROQ_API_KEY` no Render |

---

## 7. O que falta (ordem combinada)

Lista de diferenças para a degusta.ai, um item por vez:
1. ~~Fidelidade~~ (feito)
2. ~~Pedido agendado~~ (feito)
3. ~~PDV e NFC-e~~ (PR #32; emissor real Focus NFe no PR #86: homologação validada em 02/12; nota real fica para o piloto, com o CSC de cada loja)
4. **Hub iFood**: 1º PR (#34, simulado) feito; importação do cardápio simulada (PR #38: Cardápio > Canais de venda, prévia + confirmação, tabela `ifood_catalog_links`, reimportar não duplica, preço novo só em `channelPrices.IFOOD`); ligação real feita (PRs #79-#83, testada em produção com a loja de teste; `docs/ifood-teste-real.md`); pausado pelo Dyonis. Falta o catálogo real e a homologação (CNAE de software na GestorPec)
5. **Tráfego pago:** feito o painel de resultado com lançamento manual/CSV (PR #54); falta puxar números pela API do Meta Ads e Google Ads.
6. **Marketing extra:** site institucional em restora360.com.br (PR #59; falta WhatsApp, preços e publicar), domínio próprio, Meta Pixel e Google Analytics, mapa de calor, várias impressoras (lista de modelos feita no PR #84; cozinha e bar com impressora por estação no PR #119; falta impressão direta ESC/POS sem janela do navegador)
7. **Robô de WhatsApp com IA** (por último, a pedido do Dyonis)

Divisão de trabalho: o Dyonis alterna entre esta thread e outro chat. Se o outro chat não conseguir dar push, ele manda um `.patch` (`git format-patch`), que aplicamos com `git am` e viramos PR. O estado de cada item fica na descrição do PR e neste arquivo.

Outras pendências:
- **Piloto real** (ainda sem restaurante em 05/12): plano Starter no Render, conta Asaas da loja, CSC da NFC-e, tela "Trocar minha senha".
- Keeta: conector no PR #87 (aberto), falta cadastro de desenvolvedor e chaves. 99Food: precisa contato comercial.
- Servidor Evolution (WhatsApp) no ar.
- App nativo do entregador (contas Apple e Google).
- NFC-e do salão.
- Transferir mesa.
- Teste real de entrega.

---

## 8. Acessos de teste

- Franquia simulada **Pizza Cerrado** (Cuiabá, Várzea Grande, Nova Mutum, Lucas do Rio Verde, Sorriso, Sinop; ~3 meses):
  `dono@pizzacerrado.local` / `franquia123` (ou `SEED_FRANQUIA_PASSWORD`). Criada sob demanda: `simulation/franquia-run.js`
  ou `SEED_FRANQUIA=true` no Render (veja `docs/deploy-teste.md`).

- Link: https://app.restora360.com.br (plano grátis dorme após 15 min; o 1º acesso demora cerca de 1 min).
- Loja modelo: `/loja/fornalha`. Dono `dono@fornalha.local` (senha na variável `SEED_DEMO_PASSWORD` do Render).
- Loja fixa de teste: `/loja/lobao-burger` (Lobão Burger, Várzea Grande - MT, hambúrgueres, X-lanches, porções, bebidas e 2 combos). Dono `dono@lobaoburger.local` (senha em `SEED_LOBAO_PASSWORD`). Independe da Fornalha e do `SEED_DEMO`.
  A Fornalha já vem com NFC-e em homologação para testar o PDV.
- As senhas ficam no Render (Environment). Nunca coloque senhas ou chaves em chat.
- Segurança e checklist de produção: `SEGURANCA.md`. Com `NODE_ENV=production` a API não sobe com segredo fraco, simulador ligado ou CORS aberto (`apps/api/src/config/env.ts`).
- Guia de deploy: `docs/deploy-teste.md`.

---

## 9. Como pedir trabalho (para gastar menos)

- Peça **um item por vez**, com tudo o que importa na mesma mensagem (regras, exemplos, telas).
  Pedido fatiado em várias mensagens faz o trabalho ser refeito.
- Prefira **texto ou .md** a muitas imagens. Use print só quando a tela importa.
- Para ideias, estratégia, preço e textos de venda, use um chat comum com este arquivo anexado.
  Deixe o projeto de código só para construir.
- Ao começar um assunto novo, abra uma conversa nova: ela lê o `CLAUDE.md` e a memória em vez de carregar o histórico inteiro.


### Operação de estoque

- Em **Cardápio > Estoque**, compras integram contas a pagar. Entradas e saídas avulsas exigem motivo e movimentam apenas o estoque. A contagem continua disponível para acertar o saldo físico.
- **Perda / uso e consumo** (botão no Estoque): escolhe o tipo, o motivo (vencido, danificado, refeição da equipe, cortesia...) e os itens. Sai do estoque pelo custo médio; na DRE o custo passa da conta da compra para 3.4 Perdas ou 8.6 Uso e consumo interno (o lucro não muda, o caixa não mexe). Relatório "Perdas e uso e consumo" por período e motivo, com quem lançou.
- **Devolução no Painel Motoboy**: pedido que voltou da entrega aparece como "Devolução" com três saídas: Novo despacho (atribuir de novo), Perda ou Uso e consumo (cancela o pedido e tira do estoque o que a ficha técnica usa, sem baixar duas vezes) e Só cancelar.
- **Como foi com o cliente** (app do motoboy): ao entregar ou registrar problema, o motoboy marca (opcional) difícil de localizar, endereço errado, demorou para receber, ausente, grosseria ou tudo certo, com observação. Fica na entrega do pedido (detalhe do pedido) e no cadastro do cliente.
- **Localização do WhatsApp**: no pedido por telefone (PDV) e no mapa de Entregas, cola-se a localização que o cliente mandou (link do Google Maps, link curto ou coordenadas). O sistema acha o ponto, mostra a distância da loja (pela rota quando o servidor de rotas está ligado) e a taxa por distância sai desse ponto.
- Em **Produtos**, Gerenciar estoque dá baixa pelos itens vinculados à ficha técnica na venda. A disponibilidade manual do produto continua valendo. A falta de saldo gera aviso, inclusive para lojas que tinham ativado o bloqueio por insumo em uma versão anterior.
- Itens podem ter custo por medida de referência. O custo médio positivo tem prioridade. O custo de referência alimenta produtos e preparos enquanto não houver custo médio positivo. A ficha converte g/kg e mL/L para a medida cadastrada.
- O relatório mostra saldos valorizados atuais e entradas/saídas pelo custo registrado no movimento, com filtro por data da movimentação. O saldo negativo aparece em separado. As vendas anteriores mantêm os custos salvos no pedido.
- Os alertas de saldo baixo ou zerado ficam no painel e no histórico dos movimentos de saída. Produtos ativos gerenciados e sem insumo para montar aparecem nos alertas. O informe diário por WhatsApp inclui uma prévia das faltas para o número autorizado de cada loja; a relação completa fica no painel.
