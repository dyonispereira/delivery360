# Restora360: resumo do projeto para outro chat

Anexe este arquivo em qualquer chat (Claude, ChatGPT etc.) para ele ajudar em programação, lógica, estratégia e gestão
sem ler o código. Atualizado em 05/12/2026 (até o PR #91). Detalhe completo: `docs/PROJETO.md` no repositório.

---

## 1. Empresa e produto

- **Empresa:** GestorPec (dono: Dyonis). **Produto:** Restora360. O repositório, os pacotes
  (`@delivery360/*`), as variáveis e o serviço no Render mantêm o nome antigo "delivery360".
- **O que é:** sistema modular para restaurantes e deliverys que junta venda (loja online, salão, PDV, totem, iFood,
  99Food, Keeta), operação (painel, cozinha, entregas), gestão (ficha técnica, CMV, estoque, financeiro, DRE, pessoas)
  e marketing (cupons, fidelidade, cashback, WhatsApp, tráfego pago).
- **Diferencial:** "não só vende mais, mostra quanto você ganhou em cada pedido": lucro real por pedido, produto e canal
  (ficha técnica + taxas de cada app + DRE + caixa que bate).
- **Concorrentes:** Anota AI (R$ 250-390), degusta.ai (R$ 310-400), Saipos (a partir de R$ 219), Goomer, Cardápio Web,
  Bigdim; gestores de iFood cobram R$ 1-2,2 mil/mês. Os gaps levantados em 30/11 já foram feitos (PRs #73-#77).
- **Situação (05/12):** sistema em produção, **ainda sem restaurante piloto**. Meta do Dyonis: piloto no ar o quanto antes.

## 2. Planos e preços (aprovados em 30/11/2026)

- Cadastro e edição em `/admin/planos`. Preço do pacote = plano + módulos ligados fora do plano (`packagePrice`).
- **Cardápio Digital Grátis:** até 30 pedidos/mês do cardápio digital, só a comissão do online; no limite, cobrança automática (12 meses à vista R$ 779,22 ou 1 mês R$ 99,90, só Pix ou cartão) e pausa dos pedidos novos do site até pagar.
- **Planos/mês:** Cardápio Digital R$ 99,90 · Essencial R$ 289 · Gestão 360 R$ 489 (destaque) · Crescimento R$ 1.490 + verba
  · Marketing 360 R$ 2.990 + verba · Resultado 360 R$ 4.290 + verba (com consultoria mensal). Cada um tem implantação.
- **Avulsos/mês:** Cardápio 99,90 · PDV/NFC-e/totem 79 · Salão 69 · Entregas 59 · Gestão 249 · Tráfego 1.190 + verba ·
  Redes sociais 1.490 · Consultoria 1.490.
- **Anual à vista:** 12 mensalidades com desconto (padrão 35%, vendedor até 40%, super admin até 45%), cobrança única.
- **Comissão só nas vendas pagas online** (além da mensalidade; decisão de 21/12/2026): padrão 2,89%, configurável em % ou valor fixo, por plano ou por restaurante.
- Site mostra o grátis e o Cardápio Digital (R$ 99,90); o resto é sob consulta. Argumento de venda por plano, sem prometer número.

## 3. Stack e arquitetura

- Monorepo pnpm + Turborepo. `apps/api`: NestJS 11 + Prisma 6 + PostgreSQL. `apps/web`: Next.js 16 (app router) +
  Tailwind 4. `packages/shared`: tipos e regras puras (preço, comissão, cupom, fidelidade, estoque, origem do pedido).
  `site/`: site institucional estático (GSAP + Lenis).
- **Multi-tenant:** cada restaurante é um tenant; cabeçalho `x-tenant-id`; o admin liga módulos por cliente
  (`MODULE_CODES`: cardapio, pdv, salao, entregas, gestao, trafego, redes, consultoria). Rotas usam `@RequireModule`.
- **Módulos não se importam:** falam por eventos de domínio (`events.publish`). O `GestaoSyncService` transforma
  eventos em lançamentos financeiros idempotentes (`externalKey`). `memo: true` = só aparece na DRE.
- **Convenções:** dinheiro sempre em centavos (Int); fuso Brasília (UTC−3); estoque em milésimos (1 kg = 1000);
  textos, erros e comentários em português simples (o dono não é técnico); segredos só em variável de ambiente.
- **Papéis:** OWNER (dono), MANAGER (gerente), CASHIER (balcão, pedidos, salão, entregas), WAITER (só salão),
  KITCHEN (só cozinha), STAFF (sem financeiro). O dono cria a equipe em `/app/equipe`, sem limite de pessoas. Equipe Restora360: super
  admin, gestor de conta, vendedor (SELLER, só o portal de vendas).
- **Testes:** Jest (unitários `*.spec.ts` + e2e em banco `_test`). CI em todo PR: typecheck, test, test:e2e, build web.

## 4. Módulos (o que já existe)

- **Cardápio Digital** (`/loja/<slug>`): categorias, adicionais, combos, banners; entrega por bairro ou por km;
  Pix/cartão online (Asaas) ou pagar na entrega; cupons e campanhas da rede; fidelidade (pontos, prêmios, clube,
  indique e ganhe, cashback); pedido agendado; Meta Pixel + GA4 por loja; acompanhamento com mapa, avaliação e gorjeta.
- **Painel e cozinha:** colunas por status, alerta sonoro, impressão automática, KDS. Produção pode ir toda para a cozinha
  (padrão) ou separar cozinha e bar (estação por categoria e exceção por produto; KDS Cozinha/Bar/Todas; uma comanda por
  estação; o pedido continua um só para caixa, garçom, estoque e nota; PR #119).
- **PDV (balcão):** caixa (abertura, sangria, suprimento, fechamento conferido); pagamento único por padrão, com opção de
  vários cartões e rateio entre clientes; Pix com QR Code pelo Asaas da loja (sem split); débito/crédito na maquininha integrada (Mercado Pago Point ou Stone); cupom não fiscal ou NFC-e por
  venda; impressão térmica (10 modelos prontos, 58/80 mm) e PDF. Pedido por telefone (retirada ou entrega, origem
  Telefone): mesma regra do cardápio, pagar agora (Pix/link) ou no local; recebimento no caixa em "Pedidos por telefone".
- **Totem:** autoatendimento por toque, senha, comer aqui/levar; paga no caixa (sem maquininha integrada).
- **Salão/garçom:** mesas, rodadas, conta com taxa de serviço e divisão; QR Code na mesa (cliente pede e vê a conta); painel com ocupação, a receber, filtros e prioridade por sinal (pronto, paga para
  liberar), Fechar conta com Recebimento externo, lugares da mesa e pessoas corrigíveis (`shared/salao-panel.ts`).
- **Entregas:** motoboy por link secreto, lotes, código de 4 dígitos (final do telefone do cliente; sorteado no pedido por telefone), ocorrências,
  mapa ao vivo. Painel Motoboy (PR #148): atribuir não põe a caminho; só a "Confirmar retirada" do motoboy (idempotente). App instalável Restora360 Motoboy em `/motoboy` com CPF + senha de 6 números (PR #153, `docs/app-motoboy.md`). Home: botão Abrir/Fechar cardápio digital (pausa só o site, por cima do horário).
  App nativo ainda não existe (tela web).
- **Gestão:** plano de contas, contas a pagar/receber, DRE, indicadores (vendas por origem, horário, curva ABC,
  entregas e motoboys), ficha técnica (produto pronto e Preparos/blend), **estoque** (compra com custo médio, produção,
  baixa na venda pela ficha, "quanto dá para montar"), margem por produto e canal, painel visual de CMV por prato com simulador de preço, alerta de promoção com prejuízo e
  simulador, impostos e taxas, pessoas (funcionários, escala/folgas, folha gerencial com recibos em PDF/Excel, organograma).
- **WhatsApp:** status do pedido e marketing (cliente sumido, aniversário, avaliação, campanhas) pelo número da loja,
  fila lenta anti-bloqueio e link de sair da lista. Ofertas só para quem autorizou no cardápio (convite "Agora não" ou checkout;
  número já cadastrado confirma por código no WhatsApp). Avisos do pedido valem para todos.
- **Tráfego pago:** nossa equipe roda os anúncios e lança os números (`/admin/trafego`: manual, CSV ou automático da Meta, ver `docs/meta-ads.md`; anúncio pode levar ao WhatsApp com robô); o dono vê
  resultado, ROAS e PDF mensal em `/app/trafego`. Pedido conta pela `utm_campaign` do link ou pelo cupom.
- **Admin Restora360** (`/admin`): restaurantes, módulos, planos, comissão, financeiro da plataforma, campanhas, tráfego.
- **Portal de vendas** (`/vendas`): abre na Proposta (montador central, plano → cliente → confirmar → cobrança), abas Leads e Visitas (15 resultados, observações, histórico, visita vira proposta com origem Visita), proposta por link, contrato com assinatura presencial (PDF por e-mail),
  cobrança de implantação + 1ª mensalidade (Asaas GestorPec); pago → restaurante "aguardando implantação" até a equipe liberar.
- **Manual de treinamento** de todas as telas (artifact + PDF, 05/12) para o time treinar o cliente após o contrato.

## 5. Regras de negócio do Dyonis (não quebrar)

1. **Caixa e contas a receber = o valor que o cliente pagou de fato** (para bater no fechamento). Descontos, cupons,
   fidelidade e cashback só como dedução na DRE (2.4).
2. **Pagamento online pelo Asaas ou Mercado Pago, na conta de cada restaurante** (checkout transparente, Pix e cartão). A Restora360 não
   guarda dinheiro. Conectar a conta exige chave Pix ativa no Asaas.
3. **Comissão da Restora360:** split do Asaas nas vendas online (vai para a carteira da GestorPec; DRE 2.6 do
   restaurante). Venda online em que o split falhou: **fatura mensal** pelo Asaas da GestorPec, junto
   com a mensalidade. Balcão, salão, totem, dinheiro, maquininha e apps de delivery não pagam comissão. Falha no split nunca trava a loja.
4. **WhatsApp** sai do número da própria loja via QR Code (Evolution API), não da API oficial da Meta.
5. **Todo cupom (fiscal ou não, térmica ou PDF) mostra a ORIGEM do pedido:** PDV (balcão), Telefone, Cardápio Digital, Salão,
   Totem, iFood, 99Food ou Keeta (`orderOrigin()`).
6. **No PDV, cada venda escolhe cupom não fiscal ou NFC-e.** Emissor: **Focus NFe** (conta GestorPec), token por loja
   ou geral. Teste em homologação funcionou em 02/12; a nota real fica para o piloto (cada loja gera seu CSC na SEFAZ).
7. Fidelidade: pontos só com pedido entregue/retirado; clube não soma com cupom.

**Plano de contas (resumo):** receitas 1.1 Salão, 1.2 Loja online, 1.3 iFood, 1.6 99Food, 1.7 Keeta, 1.8 Balcão,
1.9 Totem · deduções 2.1 Impostos, 2.2 Comissão de apps, 2.3 Taxas de cartão/Pix, 2.4 Descontos (só DRE),
2.5 Cancelamentos, 2.6 Taxa da plataforma · custos 3.x CMV, 4.x Pessoal, 5.x Ocupação, 6.x Entrega, 7.x Marketing,
8.x Administrativas (8.2 inclui a mensalidade) · 11.x fora da DRE (gorjeta e taxa de serviço).

## 6. Integrações com apps de delivery

- **iFood:** ligação real pronta (PRs #79-#83, polling, confirmar/despachar, "Trazer pedido" pelo ID). Testada em
  produção com a loja de teste do iFood (pedido entrou). **Pausado** pelo Dyonis. Pendências: o portal do iFood dava erro
  ao gerar pedido de teste; confirmar busca automática; homologação exige CNAE de software na GestorPec.
  Cuidado: com as mesmas chaves, o pedido vai para quem buscar primeiro (nunca deixar teste local com chaves de produção).
- **Keeta (Open Delivery):** conector pronto no PR #87 (aberto). Falta o Dyonis fazer o cadastro de desenvolvedor e a
  loja de teste e pôr as chaves no Render.
- **99Food:** sem portal público; precisa contato comercial da 99.
- Importação do cardápio do iFood: simulada (PR #38).

## 7. Produção e acessos

- **Render**, serviço `delivery360` (plano free, auto deploy da main ligado: merge publica). Plano free dorme após ~15 min
  e para o polling do iFood: **piloto exige plano Starter**.
- **Domínios:** sistema em `app.restora360.com.br`; site institucional em `restora360.com.br`.
- Produção sem pagamento simulado (`PAYMENTS_FAKE_ENABLED=false`). Senhas e chaves só no painel do Render, nunca em chat.
- **Lojas de teste:** Lobão Burger (`/loja/lobao-burger`, dono `dono@lobaoburger.local`) e Fornalha (`/loja/fornalha`,
  demonstração com fotos, `dono@fornalha.local`). Franquia simulada Pizza Cerrado (6 unidades em MT) sob demanda.
- Guias no repo: `docs/colocar-no-ar.md`, `docs/nfce-focus.md`, `docs/portal-vendas.md`, `docs/dominio-e-marca.md`,
  `SEGURANCA.md`.

## 8. Roadmap e pendências

1. **Piloto real:** escolher o restaurante, plano Starter no Render, conta Asaas da loja, CSC da NFC-e, treinamento.
   Ainda falta tela "Trocar minha senha".
2. **Apps de delivery:** retomar iFood, testar Keeta (PR #87), contato comercial da 99.
3. **Marketing extra:** domínio próprio do restaurante, mapa de calor, impressão direta ESC/POS (sem janela do
   navegador); puxar números do Meta Ads e Google Ads pela API.
4. **Robô de WhatsApp com IA** (por último).
5. Depois do piloto: maquininha integrada (totem/garçom em Android aberta: Stone, PagBank, Cielo, GetNet); app nativo do
   entregador (contas Apple/Google); NFC-e do salão; transferir mesa.

PRs abertos em 05/12: #87 (Keeta), #55 (guia do piloto, rascunho), #50 e #43 (antigos, revisar ou fechar).

## 9. Como contribuir

- **Um PR por item**, branch própria, commits pequenos e push a cada etapa. Descrição do PR sempre com:
  Entregue / Validação / Próximo passo / Bloqueios.
- **Antes de começar, atualize da main remota** (`git fetch` + pull/rebase): o Dyonis alterna entre dois assistentes e
  os dois sobem código. Se o assistente não conseguir dar push (GitHub 403), mande um patch (`git format-patch`); o outro
  lado aplica com `git am` e abre o PR.
- O estado de cada item fica no PR e nos `.md` (`CLAUDE.md` e `docs/PROJETO.md`): atualize-os a cada PR.
- Comandos: `pnpm --filter @delivery360/shared build` (depois de mudar o shared), `pnpm typecheck`,
  `pnpm --filter @delivery360/api test`, `pnpm --filter @delivery360/api test:e2e`, `pnpm --filter @delivery360/web build`.
  Migração: `prisma migrate diff ... --script` + `migrate deploy` (nunca `migrate reset` nem `migrate dev`).
- Formulários travam o botão de salvar durante o envio. Regras puras em arquivos próprios com teste.
- Respostas ao Dyonis curtas, em português, sem termos técnicos sem explicação.
- **Economia de tokens:** um item por mensagem, com tudo junto; texto/.md em vez de muitas imagens; estratégia, preço e
  textos num chat comum com este arquivo; uma conversa nova por assunto.
