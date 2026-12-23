# Link de teste no Render

Um serviço só (API + site) e um banco Postgres, nos planos grátis do Render. Serve para testar e
mostrar ao restaurante piloto; não é a hospedagem de produção.

## Passo a passo

1. Crie uma conta em https://render.com (pode entrar com o GitHub).
2. Em **New > Blueprint**, conecte o GitHub e escolha o repositório `delivery360`.
3. O Render lê o `render.yaml` e mostra o serviço `delivery360` (o banco é o Supabase: preencha `DATABASE_URL`, ver `docs/banco-supabase.md`). Clique em **Apply**.
4. A primeira publicação leva uns 5 a 10 minutos. O link aparece no serviço `delivery360`
   (algo como `https://delivery360-xxxx.onrender.com`).

## Acessos

As senhas são geradas pelo Render. Veja em **delivery360 > Environment**:

| Quem | E-mail | Senha (variável) |
| --- | --- | --- |
| Super admin | `admin@delivery360.app` | `SEED_ADMIN_PASSWORD` |
| Dono da Pizzaria Demo | `dono@pizzaria-demo.local` | `SEED_DEMO_PASSWORD` |
| Dono da Pizzaria Simulada | `dono@pizzaria-simulada.local` | `SEED_SIMULATION_PASSWORD` |
| Dono da franquia Pizza Cerrado (6 unidades em MT) | `dono@pizzacerrado.local` | `SEED_FRANQUIA_PASSWORD` |
| Dono da Fornalha Pizzaria (loja modelo) | `dono@fornalha.local` | `SEED_DEMO_PASSWORD` |
| Dono da Lobão Burger (loja fixa de teste) | `dono@lobaoburger.local` | `SEED_LOBAO_PASSWORD` |

Loja de demonstração: `<link>/loja/pizzaria-demo`. O PIX é simulado (botão "Simular pagamento").

Loja modelo para apresentar a clientes: `<link>/loja/fornalha`. É uma pizzaria fictícia completa, com logo, capa, fotos ilustradas dos
produtos, banners, ofertas de/por, cupons, combo e avaliações. As imagens ficam em `apps/web/public/vitrine/fornalha` e são
geradas por `node apps/web/scripts/vitrine/render.mjs` (desenhadas em SVG, sem fotos de terceiros).

A **Pizzaria Simulada** (`<link>/loja/pizzaria-simulada`) é criada uma vez, no primeiro deploy, com 30 dias de operação
até aquele dia: cerca de R$ 80 mil em vendas (loja, iFood, 99Food e Keeta), 10 funcionários (2 de férias, 2 com férias
vencendo no mês seguinte), 5 motoboys, aluguel, energia, água, internet, compras de fornecedores, folha do mês anterior
fechada e a do mês atual em rascunho. Também deixa pedidos em andamento (novos, em preparo, prontos e na rua).
Para não criar, use `SEED_SIMULATION=false`. Localmente: `pnpm --filter @delivery360/api build && node apps/api/dist/simulation/run.js`.

A **franquia Pizza Cerrado** tem 6 unidades em Mato Grosso (Cuiabá, Várzea Grande, Nova Mutum, Lucas do Rio Verde, Sorriso e
Sinop), cada uma com cerca de 3 meses de operação (do dia 1º de dois meses atrás até hoje): pedidos da loja e dos apps,
motoboys com quantidades diferentes de entregas, bairros da cidade, equipe com organograma, folhas fechadas e despesas.
O dono entra em todas com o mesmo login e troca de unidade no menu. **Não roda sozinha** (é pesada para o plano grátis):
- no Render: `SEED_FRANQUIA=true` em Environment e um novo deploy. Roda antes de o site subir, uma unidade por vez; cada
  início do serviço gasta no máximo uns 8 minutos nisso e as que faltarem saem nos próximos inícios (o serviço grátis
  reinicia sozinho quando acorda). Quando as 6 aparecerem, volte para `false`;
- localmente: `pnpm --filter @delivery360/api build && node apps/api/dist/simulation/franquia-run.js` (todas) ou
  `... franquia-run.js sinop` (uma). `--listar` mostra as unidades.

## Limites do plano grátis

- O serviço dorme após 15 minutos sem uso; o primeiro acesso depois disso demora cerca de 1 minuto.
- O banco grátis do Render expira em 30 dias. Para continuar, troque para um plano pago ou outro banco.
- Cada `git push` na `main` publica de novo automaticamente.

## WhatsApp da loja (status do pedido)

O cliente recebe no WhatsApp cada etapa do pedido (aprovado, em preparo, aguardando entregador, saiu para entrega, entregue com o link da avaliação). As mensagens saem do número do próprio restaurante, conectado por QR Code em **Cardápio > Loja online > WhatsApp da loja**.

Para isso o Restora360 usa um servidor [Evolution API](https://github.com/EvolutionAPI/evolution-api) (código aberto), que mantém o WhatsApp de cada loja conectado. Ele precisa ficar ligado o tempo todo, então **não** roda no plano grátis do Render (que dorme depois de 15 minutos).

1. Suba a Evolution API v2 (imagem Docker oficial) num serviço sempre ligado. A produção usa um Private Service no Render: veja `docs/whatsapp-servidor.md`. Ela precisa de um Postgres próprio (`DATABASE_PROVIDER=postgresql` e `DATABASE_CONNECTION_URI`) e de uma chave (`AUTHENTICATION_API_KEY`).
2. No serviço `delivery360` do Render, preencha `WHATSAPP_API_URL` (endereço da Evolution, por exemplo `https://evolution.suaempresa.com.br`) e `WHATSAPP_API_KEY` (a mesma `AUTHENTICATION_API_KEY`).
3. Faça o deploy e, no painel da loja, clique em **Conectar WhatsApp** e leia o QR Code com o celular da loja.

Observações:
- É uma conexão não oficial (como Anota AI e outros fazem). Use um número do restaurante e evite mandar mensagens em massa, para o WhatsApp não bloquear o número.
- Se o WhatsApp cair, os avisos esperam na fila por até 2 horas e saem em ordem quando ele volta. O painel mostra "Desconectado".
- Em desenvolvimento, `WHATSAPP_FAKE_ENABLED=true` simula a conexão (o QR "conecta" sozinho) e não manda nada de verdade.

## Endereço da marca

A marca pública é **Restora360** e o domínio adquirido é `restora360.com.br`.
Aponte o domínio para o projeto do site quando estiver pronto para publicação.
O serviço de homologação, o endereço público da API e o webhook do Asaas continuam usando os valores
já cadastrados. Se a API mudar de endereço, atualize os URLs no ambiente e nos provedores em conjunto.
