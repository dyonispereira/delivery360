# Colocar o Delivery360 no ar (piloto real)

Passo a passo para quem não é técnico. Siga na ordem e marque cada caixinha.
Tempo total: umas 3 horas de cliques, mais a espera da aprovação da conta Asaas do restaurante (1 a 3 dias úteis).

**Ideia geral:** o link de teste atual (`delivery360-wgi4.onrender.com`) continua do jeito que está, com as lojas de demonstração.
A produção é um **serviço novo e um banco novo**, limpos, sem nenhuma loja fictícia. Assim um erro no teste nunca atinge o restaurante.

**Fica fora do piloto:** NFC-e (nota fiscal). O PDV usa só o **cupom não fiscal** até escolhermos o emissor (Focus NFe recomendado).
O Hub iFood também fica para depois (a importação de cardápio hoje só funciona no modo de demonstração).

---

## Etapa 0. Comece hoje: conta Asaas do restaurante

A aprovação da conta é o que mais demora, então peça logo.

- [ ] O restaurante piloto cria a conta em https://www.asaas.com com o **CNPJ dele** (não o seu). O dinheiro cai direto nessa conta.
- [ ] Ele envia os documentos que o Asaas pedir e espera a aprovação.
- [ ] Depois de aprovada: no Asaas, **Integrações > Chaves de API > Gerar chave**. Guarde a chave num lugar seguro.
      **Nunca mande essa chave por chat ou e-mail.** Ela será colada só no painel (Etapa 5).

---

## Etapa 1. Domínio próprio

- [ ] Escolha o endereço, por exemplo `pedido.suamarca.com.br` (ou `suamarca.com.br`).
- [ ] Compre em https://registro.br (`.com.br`, cerca de R$ 40 por ano). Se já tem domínio, pule.
- [ ] Deixe a aba do Registro.br aberta em **DNS**: na Etapa 3 você vai colar um valor que o Render mostrar.

---

## Etapa 2. Banco de dados pago no Render

1. [ ] Entre em https://dashboard.render.com.
2. [ ] **New > Postgres**.
   - Name: `delivery360-prod-db`
   - Database: `delivery360` · User: `delivery360`
   - Region: **a mesma** que você vai usar no serviço (ex.: Ohio ou Virginia; escolha uma e use sempre).
   - Plan: o menor pago (**Basic**, a partir de uns US$ 6 por mês; confira o preço na tela). O grátis apaga o banco em 30 dias, por isso não serve.
3. [ ] **Create Database** e espere ficar "Available".
4. [ ] Abra o banco e copie o **Internal Database URL** (começa com `postgresql://`). Vai usar na Etapa 3.
5. [ ] Em **Recovery** (ou "Backups"), confira que as cópias automáticas estão ligadas. Os planos pagos guardam cópias para voltar no tempo.

---

## Etapa 3. Serviço web pago no Render

1. [ ] **New > Web Service** e escolha o repositório `delivery360`.
2. [ ] Preencha:
   - Name: `delivery360-prod`
   - Branch: `main` · Region: a mesma do banco · Runtime: **Node**
   - Build Command (copie inteiro):
     ```
     corepack enable && pnpm install --frozen-lockfile && pnpm --filter @delivery360/shared build && pnpm --filter @delivery360/api build && pnpm --filter @delivery360/web build
     ```
   - Start Command: `bash scripts/render-start.sh`
   - Plan: **Starter** (uns US$ 7 por mês, não dorme). Se aparecer erro de memória ("out of memory") nos registros, suba para **Standard**.
   - Health Check Path (em Advanced): `/api/health`
   - **Auto-Deploy: Off.** Produção só recebe código depois de testado no link de teste.
3. [ ] Em **Environment**, crie as variáveis da tabela abaixo (botão **Add Environment Variable**).
4. [ ] **Create Web Service.** A primeira publicação leva de 5 a 10 minutos.

### Variáveis de produção

Para gerar uma senha ou segredo forte, use o botão **Generate** do Render, quando aparecer, ou um gerador de senhas com 32 caracteres ou mais.

| Variável | Valor | Observação |
| --- | --- | --- |
| `NODE_VERSION` | `22` | |
| `DATABASE_URL` | o Internal Database URL da Etapa 2 | |
| `JWT_SECRET` | **Generate** | Protege os logins. |
| `JWT_EXPIRES_IN` | `12h` | Tempo até pedir login de novo. |
| `PAYMENTS_SECRET` | **Generate** | Tranca as chaves do Asaas no banco. **Nunca troque depois** (as chaves salvas deixam de abrir). Anote num cofre de senhas. |
| `NEXT_PUBLIC_API_URL` | `/api` | |
| `API_INTERNAL_URL` | `http://127.0.0.1:3333` | |
| `CORS_ORIGIN` | `http://127.0.0.1:3333` | |
| `TRUST_PROXY` | `true` | |
| `PUBLIC_API_URL` | `https://SEU-DOMINIO/api` | Ex.: `https://pedido.suamarca.com.br/api`. É para onde o Asaas manda o aviso de pagamento. Coloque já com o domínio final. |
| `PUBLIC_WEB_URL` | `https://SEU-DOMINIO` | Link do pedido nas mensagens de WhatsApp. |
| `SEED_ADMIN_EMAIL` | seu e-mail de super admin | Ex.: `admin@suamarca.com.br`. |
| `SEED_ADMIN_PASSWORD` | senha forte sua | Sem ela a senha vira `admin123`. **Obrigatória.** |
| `SEED_DEMO` | `false` | Não cria lojas de demonstração. |
| `SEED_SIMULATION` | `false` | **Obrigatória.** Sem ela o sistema cria a Pizzaria Simulada. |
| `SEED_FRANQUIA` | `false` | |
| `PAYMENTS_FAKE_ENABLED` | `false` | Desliga o Pix simulado e os botões de teste. |
| `WHATSAPP_API_URL` | o mesmo endereço da Evolution já validada | |
| `WHATSAPP_API_KEY` | a mesma chave da Evolution | |

**Não crie** em produção: `WHATSAPP_FAKE_ENABLED`, `SEED_DEMO_PASSWORD`, `SEED_SIMULATION_PASSWORD`, `SEED_FRANQUIA_PASSWORD`,
`WHATSAPP_PILOT_*` (eram do teste de WhatsApp) e `IFOOD_WEBHOOK_SECRET` (Hub iFood fica para depois).
`DELIVERY_GEOCODING_URL` e `DELIVERY_ROUTING_URL` são opcionais: sem elas, o pino do endereço no mapa é marcado à mão.

### Ligar o domínio

1. [ ] No serviço `delivery360-prod`: **Settings > Custom Domains > Add Custom Domain** e digite o domínio.
2. [ ] O Render mostra um registro (normalmente **CNAME** apontando para `delivery360-prod.onrender.com`, ou um **A** para o domínio sem "www").
3. [ ] No Registro.br, em **DNS > Editar zona**, crie exatamente esse registro e salve.
4. [ ] Volte ao Render e clique em **Verify**. O cadeado (HTTPS) é criado sozinho em alguns minutos (pode levar até umas horas para o DNS espalhar).
5. [ ] Abra `https://SEU-DOMINIO/api/health`. Tem que aparecer uma resposta "ok". Se der erro, espere o DNS e tente de novo.

---

## Etapa 4. Cadastrar o restaurante piloto

1. [ ] Entre em `https://SEU-DOMINIO/login` com o `SEED_ADMIN_EMAIL` e a `SEED_ADMIN_PASSWORD`.
2. [ ] **Admin > Restaurantes > Novo:** nome, razão social, CNPJ, telefone, e-mail e o plano com os módulos que ele vai usar.
3. [ ] Dentro do restaurante, **adicione o usuário dono** (e-mail dele e uma senha provisória). Entregue a senha pessoalmente ou por telefone.
4. [ ] Entre como dono (ou junto com ele) e configure:
   - [ ] **Cardápio:** categorias, produtos, preços, adicionais, fotos (até 3 MB cada).
   - [ ] **Loja online:** nome do link da loja, endereço com cidade e UF, horários de funcionamento, pedido mínimo, taxas ou zonas de entrega, formas de pagamento (Pix online, cartão online, dinheiro, maquininha na entrega).
   - [ ] **Equipe:** gerente e garçons (o garçom só vê o salão).
   - [ ] **Motoboys** e, se usar, o link do entregador.
   - [ ] **PDV > Nota fiscal e impressoras:** deixe a **NFC-e desligada** e cadastre as impressoras térmicas.
   - [ ] **Salão:** mesas, se o restaurante usar.
   - [ ] Fidelidade e cupons: só se o dono quiser já no piloto.
5. [ ] Gere o QR Code do cardápio e imprima para as mesas ou o balcão.

---

## Etapa 5. Pagamento online (Asaas em produção)

1. [ ] Como dono: **Cardápio > Loja online > Pagamento online > Conectar Asaas**.
2. [ ] Cole a chave de produção da Etapa 0. **Deixe desmarcada a opção de teste (sandbox).**
3. [ ] Confirme que o painel mostra "Conectado" e o aviso de pagamento (webhook) ativo. O Delivery360 cadastra o webhook sozinho, usando o `PUBLIC_API_URL`.
4. [ ] Marque **Cartão de crédito (online)** se o restaurante quiser cartão.
5. [ ] Teste com dinheiro de verdade: faça um pedido de R$ 5 com Pix pelo seu celular e outro com cartão.
   O pedido tem que mudar sozinho para **pago** em menos de 1 minuto. Depois devolva o valor no Asaas (**Cobranças > Estornar**).

Se um dia mudar o domínio, troque o `PUBLIC_API_URL`, publique e clique em **Conectar Asaas** de novo com a mesma chave: o aviso antigo sai e o novo entra.

---

## Etapa 6. WhatsApp da loja (já validado, só conferir)

- [ ] A Evolution continua ligada o tempo todo (não pode ser serviço grátis que dorme).
- [ ] No painel do restaurante piloto: **Cardápio > Loja online > WhatsApp da loja > Conectar WhatsApp** e leia o QR Code com o celular **da loja**.
- [ ] Faça um pedido de teste e confira as mensagens: aprovado, em preparo, saiu para entrega, entregue com o link da avaliação.

---

## Etapa 7. Teste de ensaio (antes de abrir ao público, 1 hora)

Faça tudo com o seu celular e o do dono, no domínio de produção:

- [ ] Pedido delivery com Pix online, do QR Code até "entregue" (cozinha, motoboy, WhatsApp).
- [ ] Pedido com cartão online.
- [ ] Pedido para retirar, pago na hora.
- [ ] Venda no **PDV** com cupom não fiscal, com dois cartões e troco em dinheiro. Confira que o cupom mostra a **origem** (PDV).
- [ ] Pedido no **salão** pelo garçom, conta dividida.
- [ ] Impressão na térmica de cada tipo.
- [ ] Abrir e fechar o caixa: o valor esperado tem que bater com o que entrou.
- [ ] **Gestão > Contas a receber:** os valores são os que o cliente pagou de fato.
- [ ] Cancele os pedidos de teste e estorne os pagamentos no Asaas.

---

## Etapa 8. Piloto de 1 a 2 dias

- [ ] Esteja disponível (ou alguém da equipe) durante os horários de pico do primeiro dia.
- [ ] Combine com o dono um plano B no papel: se o sistema cair, anota no bloco e lança depois.
- [ ] Anote cada problema com hora, tela e o que aconteceu (um print ajuda muito).
- [ ] No fim de cada dia: fechamento de caixa conferido, pedidos sem pagamento pendente, Asaas mostrando os mesmos valores.
- [ ] Depois de 2 dias: reunião rápida com o dono e lista do que corrigir.

---

## Checklist final de go-live

- [ ] `/api/health` responde no domínio com cadeado.
- [ ] `SEED_DEMO`, `SEED_SIMULATION`, `SEED_FRANQUIA` e `PAYMENTS_FAKE_ENABLED` em `false`.
- [ ] `SEED_ADMIN_PASSWORD`, `JWT_SECRET` e `PAYMENTS_SECRET` fortes e guardados num cofre de senhas.
- [ ] Nenhuma loja de demonstração aparece em **Admin > Restaurantes**.
- [ ] Asaas de produção conectado e um Pix real de teste confirmado e estornado.
- [ ] WhatsApp da loja conectado e mensagem de teste recebida.
- [ ] NFC-e desligada; PDV emitindo cupom não fiscal com a origem.
- [ ] Cópias automáticas do banco ligadas e uma exportação manual feita antes de abrir (no banco: **Recovery > Export**).
- [ ] Auto-Deploy desligado no serviço de produção.

## Se der errado (voltar atrás)

- **Uma atualização quebrou algo:** no serviço `delivery360-prod`, aba **Events**, escolha a publicação anterior que funcionava e clique em **Rollback**. Leva poucos minutos.
- **Site fora do ar:** veja a aba **Logs** e mande um print para o Claude. Enquanto isso, o restaurante segue no papel.
- **Pagamento online com problema:** no painel da loja, desmarque Pix e cartão online. O cliente paga na entrega ou no balcão até resolver.
- **WhatsApp desconectou:** conecte de novo pelo QR Code. Os avisos esperam na fila por até 2 horas.
- **Dados apagados ou estragados:** no banco, **Recovery**, volte para um horário anterior ao problema (cria um banco novo; depois troque o `DATABASE_URL` do serviço para ele).
- **Desistir do piloto:** desligue o serviço em **Settings > Suspend**. O banco fica guardado.

## Como publicar atualizações depois

1. A mudança é aprovada e entra na `main`.
2. Publique primeiro no link de teste e confira.
3. No `delivery360-prod`: **Manual Deploy > Deploy latest commit**, de preferência fora do horário de pico.
4. Abra o site e faça um pedido rápido de teste.

## Custos mensais aproximados

| Item | Valor |
| --- | --- |
| Render serviço Starter | ~US$ 7 |
| Render Postgres Basic | ~US$ 6 |
| Servidor da Evolution (WhatsApp) | conforme o que já está rodando |
| Domínio `.com.br` | ~R$ 40 por ano |
| Asaas | taxa por cobrança, paga pelo restaurante |

Confira os preços nas telas do Render antes de confirmar; eles mudam.
