# Keeta (Open Delivery): ligação real

Atualizado em 03/12/2026.

## Cadastro (Dyonis)
1. developers.mykeeta.com/#/signup → assinar o NDA → completar o perfil no portal.
2. Criar o aplicativo e a loja de teste ("Ferramenta de Loja de Teste"; credenciais da loja chegam por e-mail, portal merchant.mykeeta.com).
3. A loja autoriza o app: no portal da loja, aba de ativação de apps, informar o APP ID do Restora360 (ou link "Add Authorization" do Developer Portal).
4. Homologação: SOW → autoteste SIT → SIT com a Keeta → credencial de produção → UAT no restaurante piloto.

## Como o sistema faz (`apps/api/src/cardapio/keeta*.ts`)
- Login `POST /oauth/token` (JSON, `grant_type=app_level_token`). Toda chamada leva `X-App-Signature` = HMAC-SHA256 (client_secret, Base64) de `URL&query em ordem&corpo`.
- Nosso código da loja na Keeta = id do restaurante no Restora360. O card guarda o número da loja na Keeta; "Ligar loja na Keeta" faz `PUT /v1/merchantOnboarding?merchantId=<id do restaurante>` com `keetaMerchantId`.
- Pedidos: `GET /v1/events:polling` (`x-polling-merchants`, um restaurante por vez, porque o evento não diz a loja), pedido por `GET /v1/orders/{id}`, "recebido" `POST /v1/events/acknowledgment`. Entra pelo mesmo Hub do iFood (sem duplicar; item sem código PDV entra com aviso).
- Ações: `confirm`, `readyForPickup`, `dispatch` em `POST /cardapio/canais/keeta/pedidos/:orderId/:acao`.
- Variáveis: `KEETA_CLIENT_ID`, `KEETA_CLIENT_SECRET`, `KEETA_API_URL` (opcional), `KEETA_POLLING_ENABLED=true`.

## Pendências (dependem do teste real)
- Não sabemos se o `merchantOnboarding` exige `getMerchantURL` (a Keeta puxar nosso cardápio por `GET /v1/merchant`). Sem ele, o cardápio é cadastrado no portal da Keeta.
- Dados cifrados (`ENC_#...`, entrega própria) ainda não são decifrados (`/v1/batchDecrypt`).
- Webhook (`/v1/newEvent`) e o fluxo de autorização por URL não foram ligados: usamos polling.
- Cuidado: como no iFood, só um sistema pode buscar os eventos com as mesmas chaves.
