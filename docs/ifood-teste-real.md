# iFood de verdade: teste com a loja de teste

Atualizado em 01/12/2026.

## O que já existe
- Cliente da API oficial: `apps/api/src/cardapio/ifood-api.ts` (login, lojas, polling de eventos, "recebido", pedido completo, confirmar/preparo/pronto/despachar).
- Polling a cada 30 s: `ifood-polling.service.ts`. Cada evento passa pelo mesmo Hub do webhook (`ChannelHubService.ingestIfood`): grava uma vez só, acha o restaurante pelo merchantId, cria o pedido.
- Rotas (dono/gerente):
  - `POST /cardapio/canais/ifood/testar-conexao`: login + lojas que autorizaram o app;
  - `POST /cardapio/canais/ifood/buscar-eventos`: uma rodada de polling agora;
  - `POST /cardapio/canais/ifood/pedidos/:orderId/(confirm|startPreparation|readyToPickup|dispatch)`.
- Script sem subir a API: `node apps/api/scripts/ifood-teste.mjs` (`--ack`, `--pedido <id> --acao confirm`).

## Variáveis de ambiente
`IFOOD_CLIENT_ID`, `IFOOD_CLIENT_SECRET` (app **Teste (C)**, centralizado, do iFood Developer), `IFOOD_API_URL` (opcional) e `IFOOD_POLLING_ENABLED=true` para ligar o polling.
Na nuvem do Claude: guardar as chaves nas configurações do ambiente e liberar `merchant-api.ifood.com.br` em Allowed domains. Atrás de proxy, o script roda com `NODE_USE_ENV_PROXY=1`.

## Roteiro do teste
1. Rodar o script: login OK e a loja de teste aparece na lista.
2. Ligar o merchantId da loja de teste a um restaurante (Cardápio > Canais, iFood).
3. Fazer um pedido na loja de teste do iFood; rodar o script ou "buscar eventos": o pedido entra no painel com origem iFood.
4. Confirmar e despachar pela rota de ações; o iFood mostra a mudança.
5. Cancelar um pedido de teste no iFood: o pedido interno é cancelado.

## Resultado do teste real (01/12/2026)
- Login OK; loja de teste "Teste - dyonis-pereira" (merchantId `0b613f68-7448-49b3-8e91-f529fbd89ffc`).
- A loja só aparece aberta no iFood enquanto há polling a cada 30 s ("Gestor de Pedidos ou PDV desconectado" sem ele).
- Pedido de teste #4477: chegou como PLACED, "recebido" (202), confirmado e despachado; o iFood devolveu CONFIRMED, DELIVERY_DROP_CODE_REQUESTED e DISPATCHED.
- Com a API rodando (merchantId ligado à Fornalha, polling ligado): pedidos entraram no painel com origem iFood (#50, #51, #52). Prints em `/mnt/project-files/ifood-teste-real/`.
- A loja de teste do iFood gera `externalCode` diferente a cada pedido, então o Hub recusa ("Itens sem código PDV"); no teste, ajustar o código PDV e usar "reprocessar". Loja real tem código fixo.
- Pedido não confirmado em ~8 min é cancelado pelo iFood: o evento CANCELLED cancelou o pedido interno e estornou venda e imposto.
- Pedido confirmado (#52): a receber 1.3 iFood no prazo do repasse; comissão 2.2, taxa 2.3 e imposto 2.1 em contas a pagar; DRE e Resumo certos.

## Pendências
- Perfil Pessoal no iFood Developer não cria nem homologa app; para produção é preciso o perfil Profissional (CNAE de software na GestorPec).
- Ainda não liga sozinho o confirmar/despachar aos botões do painel (vem depois do teste real).
- Keeta (Open Delivery) e 99Food: dependem de cadastro e parceria (ver memória do projeto).
