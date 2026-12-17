# Restora360 (repo delivery360): guia rápido para o Claude

Lido automaticamente em toda sessão. Mantenha curto. O panorama completo do produto está em `docs/PROJETO.md` (versão curta para outro chat: `docs/PROJETO-resumo.md`).

## Stack
- Monorepo pnpm + Turborepo.
- `apps/api`: NestJS 11, Prisma 6 e Postgres (centavos em `Int`). Os módulos ficam em `src/<modulo>`.
- `apps/web`: Next 16 (app router, client components) e Tailwind 4. Utilitários `card`, `btn-primary`, `btn-ghost`, `input` e `label` em `globals.css`.
- `site/`: site institucional estático (restora360.com.br), sem build; GSAP + ScrollTrigger + Lenis em `site/vendor`. Guia: `docs/site-institucional.md`.
- `packages/shared`: tipos e regras puras usados pela API e pela web. **Recompile depois de mudar** (`pnpm --filter @delivery360/shared build`).

## Comandos
```bash
service postgresql start                       # container: Postgres local (delivery/delivery; bancos delivery360 e delivery360_test)
pnpm --filter @delivery360/shared build
pnpm typecheck                                 # o CI roda: typecheck, test, test:e2e e web build
pnpm --filter @delivery360/api test            # unitários (*.spec.ts ao lado do código)
pnpm --filter @delivery360/api test:e2e        # e2e no delivery360_test (trunca o banco)
pnpm --filter @delivery360/web build
```
Migração nova:
1. `npx prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --script > prisma/migrations/<AAAAMMDDhhmmss>_<nome>/migration.sql`
2. `migrate deploy` nos dois bancos.

Nunca use `migrate reset` nem `migrate dev`.

## Convenções
- Textos de tela, erros e comentários em **português do Brasil**, simples (o dono não é técnico).
- Dinheiro sempre em centavos. Fuso da loja (`shared/timezone.ts`, `Store.timezone`; vazio = pela UF da cidade, ex.: MT = UTC−4): vale no horário de funcionamento, agendamento, dia do caixa e horas das telas da loja (web: `storeTz()` de `lib/timezone.ts`). Relatórios, financeiro e telas da plataforma seguem Brasília (UTC−3 fixo, `gestao/chart.ts`).
- Acesso:
  - `@RequireModule('cardapio')` e cabeçalho `x-tenant-id`;
  - papéis com `@TenantRoles('OWNER','MANAGER')`;
  - o garçom (`WAITER`) só usa o salão (`@WaiterAllowed`).
- Financeiro por eventos de domínio:
  - `events.publish(...)` alimenta o `GestaoSyncService`, que gera `FinancialEntry` idempotente por `externalKey`;
  - `memo: true` = só DRE.
  - evento com erro fica pendente e trava só os seguintes da mesma loja; o erro e as tentativas ficam no evento e aparecem para o super admin em `/admin` (`GET /admin/financeiro-travado`).
- Formulários: trave o botão de salvar durante o envio (estado `saving`) para não gravar em dobro. Listas com busca e "inserir novo": `components/combobox.tsx`.
- Regras puras em módulos próprios com spec (`order-pricing.ts`, `coupon-rules.ts`, `loyalty-rules.ts`, `schedule.ts`, `fiscal/nfce.ts`, `trafego/attribution.ts`, `shared/promo-loss.ts`, `shared/prep.ts`, `shared/stock.ts`).
- Estoque (`src/estoque/`): quantidade em milésimos da medida (1 kg = 1000) e custo médio; compra gera a conta a pagar pelo evento `estoque.compra` (não lançar de novo); a venda baixa no `pedido.recebido` (GestaoSync) pela ficha técnica. Compra já usada não cancela (corrigir pela contagem). Falta de insumo registra alerta e nunca bloqueia a venda. A opção Gerenciar estoque no produto controla a baixa da ficha. Perda e uso e consumo (`POST/GET /estoque/baixas`, `StockWriteOff`, regra `write-off-rules.ts`): tira do estoque pelo custo médio e o evento `estoque.baixa` só muda o custo de linha na DRE (memo: sai de 3.1/3.2/3.3 da última compra do item e vai para 3.4 Perdas ou 8.6 Uso e consumo), sem mexer no caixa. Devolução de entrega (`cardapio/order-return.service.ts`, `POST /cardapio/orders/:id/return-treatment`, dono e gerente): Perda ou Uso e consumo cancela o pedido e baixa a ficha técnica uma vez por pedido (`requestKey devolucao:<id>`; o cancelamento devolve a venda, então o estoque sai uma vez só); Novo despacho = atribuir de novo. Ver `docs/PROJETO.md`.
- Planos e módulos com preço em `/admin/planos`; regra `packagePrice` (plano + módulos fora do plano) em `@delivery360/shared`; catálogo `GET /public/catalog`. Módulo novo: código em `MODULE_CODES`, migração e preço no seed.
- Portal de vendas (`src/vendas/`, `docs/portal-vendas.md`): vendedor = `StaffRole SELLER` (`@StaffOnly()` sem papéis = só escritório, sem vendedor); contrato com assinatura presencial e PDF enviado pelo Resend; pago → tenant `ONBOARDING` até a equipe liberar. Anual à vista: `annualQuote` (shared), `Tenant.prepaidUntil` + `prepaidModuleCodes` tiram o pacote da fatura mensal. Argumento de venda por plano/módulo: padrão em `shared/sales-pitch.ts`, editável no admin, sem prometer número. `/vendas` abre na **Proposta** (montador central, etapas plano → cliente → confirmar → assinatura e cobrança); abas Leads e Visitas na URL (`?aba=&lead=&visita=&proposta=`). Visitas: `SalesVisit` com 15 resultados (`shared/sales-visits.ts`), histórico pelo `AuditLog`; proposta guarda `origin` (LEAD/DIRECT/VISIT), `visitId` e `requestKey` (duplo clique devolve a mesma); `expectedClosingCents` diferente → 409 PRICE_CHANGED. Cobrança pelo vendedor: `POST /sales/proposals/:id/charge` (uma ativa por proposta).
- Painel do salão (`/app/salao`, regra `shared/salao-panel.ts`): sinais por mesa (pronto para servir, só depois que a cozinha marca pronto → paga para liberar; sem "chamar garçom" nem "conta pedida": o cliente pede ao garçom); botão do cartão = Fechar conta; "Recebimento externo" (`close { external: true }`) registra o que falta como cartão e libera a mesa sem travar, filtros e ordem por prioridade; saldo = `totalCents − paidCents` do servidor; "Na cozinha" conta rodadas; `DiningTable.capacity` opcional; liberar a mesa encerra os chamados dela (mesa paga continua podendo liberar com a cozinha ativa, PR #99).
- Painel Motoboy (PR #148, `/app/motoboy`, `entregas/pickup-rules.ts`): atribuir (lote `ASSIGNED`) não muda a etapa; só "Confirmar retirada" no app do motoboy (`POST /public/courier/:token/pickup`, atômica, tudo ou nada, repetir devolve o já registrado) põe `OUT_FOR_DELIVERY` com `Order.pickedUpAt`/`pickedUpCourierId`. Reatribuir/tirar só antes da retirada. Saída marcada no painel num pedido atribuído vale como retirada. Painel, app do motoboy e rastreio atualizam sozinhos (5 s, ao voltar à aba e ao reconectar). Atribuir/trocar manda o link do app ao WhatsApp do motoboy (`WhatsappService.notifyCourier`, resposta `courierNotice`; nunca trava a atribuição) e o painel alerta quando o WhatsApp da loja está desconectado.
- Feedback do motoboy sobre o cliente (`shared/customer-feedback.ts`): no app, ao entregar ou na ocorrência, marca `customerTags` (+ `customerNote`) no `DeliveryAttempt`; aparece no detalhe do pedido e alimenta a carteira de clientes. "Tudo certo" some quando há reclamação.
- Reativar pedido cancelado (`cardapio/order-reactivate.ts`, `POST /cardapio/orders/:id/reactivate`, dono e gerente): só entrega/retirada da loja, não pago online, uma vez e até 24 h; volta à etapa anterior (pronto ou na rua → Pronto, sem lote, para atribuir de novo). Evento `pedido.reativado` reabre o a receber, cancela a devolução 2.5 em aberto e baixa o estoque de novo (`reconsumeOrder`).
- App Restora360 Motoboy (PR #153, `docs/app-motoboy.md`): `/motoboy` → `/entregador/app`, CPF + senha de 6 números (`entregas/courier-app.*`, regras `courier-auth-rules.ts`, `shared/courier-login.ts`); sessão no cabeçalho `x-courier-session` (só hash no banco); loja libera com senha provisória (troca no 1º acesso); CPF de outra loja só liga, sem trocar senha. As ações reusam o `EntregasService` do link secreto, que continua valendo. Service worker não grava dados. GPS (`entregador/location-gate.tsx`, regra `shared/courier-gps.ts`): pede a localização depois de entrar, avisa "Abra no Safari/Chrome" no navegador do WhatsApp/Instagram, liga sozinho depois de liberado (`localStorage`) e "Confirmei a retirada" só com GPS ativo.
- Avisos de etapa no WhatsApp do cliente (`WhatsappService.processPending`, regra `whatsapp/status-notify-rules.ts`): fila = `OrderStatusHistory.notifiedAt`; sai só a etapa mais nova do pedido (antigas viram SKIPPED), a mesma etapa não repete, até 5 tentativas e depois FAILED; resultado em `notifyResult`/`notifyNote`, visível na linha do tempo do pedido. Todo aviso leva "Acompanhar pedido" com o link do rastreio. Atribuir motoboy ou uma estação pronta não é etapa.
- Botão "Abrir / Fechar cardápio digital" na Home (`cardapio/digital-menu.ts`, `Store.digitalMenuPaused`, `GET/PUT /cardapio/store/digital-menu`, dono e gerente): pausa só o site (entrega, retirada e agendado), checada no servidor antes de criar pedido ou cobrança; por cima do horário, sem mexer nele. PDV, telefone, totem, mesa pelo QR e apps seguem normais.
- Fiado (`shared/fiado.ts`, `cardapio/fiado.service.ts`, `/cardapio/pdv/fiado`): pagamento `FIADO` só na venda do balcão, com `fiado {phone,name,dueDate?}`; `FiadoCharge` por pagamento, limite `Customer.creditLimitCents`; recebimento abate a dívida que vence antes e entra no caixa aberto (`FiadoPayment.sessionId`). Financeiro: venda fiada = 1.8 em aberto; `fiado.pagamento` lança o pedaço pago (`fiado:<charge>:pay:<id>`) e reduz o aberto (quitado = cancela o aberto). Venda com fiado pago não cancela.
- Carteira de clientes (`/app/clientes`, `cardapio/customer-wallet.*`, `GET /cardapio/carteira`, pesos em `/cardapio/carteira/pesos`, dono e gerente): score pela regra `shared/customer-score.ts` com pesos da loja (`Store.customerScoreWeights`). `Order.cancelCause` (CUSTOMER/STORE/PAYMENT): a tela manda no cancelamento; sem isso, a ocorrência do motoboy define (`causeFromDeliveryIssue`); reativar limpa. Só o cancelamento do cliente tira ponto.
- Pedido por telefone no PDV (PR #147, `cardapio/pdv-phone.service.ts`, regra `shared/phone-order.ts`): `Order.viaPhone` = origem Telefone, `type` = retirada/entrega; cria pelo `createPublicOrder(..., staff)`; pago no local só baixa pelo "Receber" do caixa (`pedido.recebido_no_local`), nunca ao concluir.
- Localização do WhatsApp (`shared/shared-location.ts`, `cardapio/shared-location.service.ts`, `POST /cardapio/location`, componente `components/whatsapp-location.tsx`): cola o link do Google Maps/coordenadas no pedido por telefone (vira `address.lat/lng`, a taxa por distância sai dele) ou no mapa de entregas (vira o destino). Link curto (maps.app.goo.gl) é aberto no servidor só por hosts do Google; distância pela rota quando `DELIVERY_ROUTING_URL` responde, senão linha reta. A taxa continua em linha reta.
- Taxa de entrega (`shared/delivery-zones.ts`, `delivery-distance.ts`): `Store.deliveryFeeMode` ZONE, DISTANCE ou BOTH (bairro da lista, senão raio); `DeliveryZone.city` (vazio = cidade da loja) filtra os bairros pela cidade do endereço e o servidor confere.
- Impressoras térmicas: perfis prontos em `shared/printers.ts` (modelo do caixa, da cozinha e do bar na loja; largura segue o modelo). Impressão pela janela do navegador; `escposDocument` pronto para impressão direta.
- Cozinha e bar (`cardapio/production.service.ts`, regra `shared/production.ts`): `Store.productionMode` KITCHEN_ONLY (padrão) ou SPLIT; estação por categoria/produto; decidida ao entrar na produção (board) e gravada no item; `OrderStation` por pedido e estação (pronto, comanda idempotente, reimpressão, falha, aviso de cancelamento). Não cria venda nem baixa a mais. Cada impressora = uma tela Cozinha com "Imprimir aqui".
- Informe diário (`whatsapp/whatsapp-daily-report.service.ts`, regra pura `daily-report.ts`): PNG do dia anterior às 9h de Brasília, só para o número em `WHATSAPP_DAILY_REPORT_RECIPIENTS` (`{"slug":"5565..."}`, vazio = desligado). Um envio por loja e dia (`whatsapp_daily_reports`: SENT, FAILED tenta de novo, UNCERTAIN não repete). Duas imagens: resumo/rankings e gráficos (`daily-report-charts.ts`: 7 dias com entregas, dias da semana mais fracos, hora, canal). Prévia e envio manual: `/admin/informe-diario/:tenantId`. Reenvio de teste: `WHATSAPP_DAILY_REPORT_RESEND=AAAA-MM-DD@<horário-limite ISO>`.
- Cadastro do cliente e ofertas (PR #120): campanha, aniversário e cliente sumido só com `Customer.marketingConsent = GRANTED` (conferido no público, na fila e antes do envio; `cardapio/customer-consent.ts`). Número que já existe só muda cadastro com código do WhatsApp (`cardapio/customer-session.ts`, `whatsapp/customer-account.*`). Avisos do pedido não dependem da autorização. Pontos e cashback (saldo, prêmio e uso) só com o número confirmado pelo código (`x-customer-token` na prévia e na fidelidade, `customer.token` no pedido); o clube segue pelo telefone.
- Tráfego pago: nossa equipe lança os números em `/admin/trafego`; o dono vê o resultado em `/app/trafego`. Novas campanhas apontam para o WhatsApp. O bot usa o marcador da campanha para enviar o cardápio com UTM. Números do anúncio: à mão/planilha ou automáticos da Meta (`trafego/meta-ads.ts`, `META_ADS_ACCESS_TOKEN`, conta `act_` por loja, campanha ligada por `metaCampaignId`, busca a cada 3 h; guia `docs/meta-ads.md`).
- Marca: nome comercial **Restora360** (empresa GestorPec) em `packages/shared/src/brand.ts`; repo, pacotes `@delivery360/*`, env e Render mantêm o nome antigo. Domínio: `docs/dominio-e-marca.md`.
- Demonstração: a Fornalha (`prisma/showcase.ts`, `addExtras()` idempotente, roda com `SEED_DEMO=true`). Login `dono@fornalha.local`.
- Loja fixa de teste: **Lobão Burger** (Várzea Grande - MT, `/loja/lobao-burger`, `prisma/lobao-burger.ts`). Roda em todo deploy sem depender do `SEED_DEMO`, cria uma vez e não mexe mais. Dono `dono@lobaoburger.local`, senha `SEED_LOBAO_PASSWORD` (8+ caracteres, definida no painel do Render e reaplicada a cada deploy); `SEED_LOBAO=false` desliga.
- Segredos só em variável de ambiente (nunca no código): segredo novo vai no `.env.example` sem valor e, se obrigatório, em `apps/api/src/config/env.ts`. Veja `SEGURANCA.md`.
- Não comite `apps/web/AGENTS.md` nem `apps/web/tsconfig.tsbuildinfo` (gerados pelo `next dev`).

## Regras do dono (Dyonis): não quebrar
1. **Caixa e contas a receber = valor que o cliente pagou de fato.** Descontos, cupons e fidelidade aparecem só como dedução na DRE (2.4).
2. **Pagamento online: Asaas**, na conta de cada restaurante (checkout transparente, Pix e cartão). A Restora360 não guarda dinheiro.
   - Conectar exige chave Pix ativa na conta (`activePixKeys`); Pix sem QR é buscado de novo na página do pedido.
   - Estorno e chargeback avisados pelo Asaas: pagamento vira REFUNDED e `pedido.estornado` lança a devolução 2.5 já paga; chargeback ganho volta (`pedido.estorno_revertido`). Estorno parcial só anota no pedido.
   - Comissão da Restora360: split do Asaas (`payments/commission.service.ts`, `/admin/comissao`), DRE 2.6; regra pura em `@delivery360/shared` (`commissionCents`). Vendas sem split (fora do Asaas ou split que não saiu): fatura mensal pelo Asaas da GestorPec (`src/comissao/`). Relatório da plataforma: `/admin/financeiro` (`comissao/platform-report.ts`).
3. **WhatsApp de status:** número da própria loja via QR Code (Evolution API, Private Service `restora360-whatsapp` no Render com banco próprio; `docs/whatsapp-servidor.md`).
4. **Todo cupom (fiscal ou não, térmica ou PDF) mostra a ORIGEM do pedido:**
   - PDV (balcão), Cardápio Digital, Salão, iFood, 99Food ou Keeta;
   - use `orderOrigin()` de `@delivery360/shared`.
5. No PDV, cada venda escolhe **cupom não fiscal ou NFC-e**. O caixa não tem trava de horário: aberto desde outro dia (no fuso da loja) só mostra aviso e segue vendendo até alguém fechar. O pagamento pode ter vários cartões e rateio entre clientes.
   - Emissor de NFC-e: **Focus NFe** (`fiscal/focus-nfe.ts`, conta GestorPec), um token por loja ou o geral `FOCUS_NFE_TOKEN_*`. Guia: `docs/nfce-focus.md`.

## Fluxo de trabalho
- Um PR por item, com prints em `/mnt/project-files/<item>/`.
- Respostas ao dono curtas e em português.
- O deploy no Render (link de teste) é **manual**: lembre o Dyonis depois de cada merge.
