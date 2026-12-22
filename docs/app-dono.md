# App do dono no celular

App instalável (PWA) para o dono e o gerente verem o dia da loja. Endereço: **app.restora360.com.br/dono**
(abre `/dono/app`). No painel, o menu **App do dono** leva para a mesma tela.

## Instalar

- **Android (Chrome):** abra o endereço e toque em **Instalar app** (ou menu ⋮ > **Instalar app**).
- **iPhone (Safari):** toque em **Compartilhar** e depois em **Adicionar à Tela de Início**.

Entra com o mesmo e-mail e senha do painel. O celular fica conectado por 30 dias. Perdeu o celular? Troque a senha do
usuário no admin (Restaurante > Usuários): o app desconecta na hora.

## O que mostra

| Aba | Conteúdo |
|---|---|
| Hoje | Vendido hoje, comparação com o mesmo dia da semana passada até esta hora, lucro dos pratos, abrir/fechar o cardápio digital, 7 dias, origem das vendas e mais vendidos |
| Pedidos | Pedidos em andamento e há quanto tempo estão na etapa; os parados vêm primeiro |
| Alertas | O que precisa de atenção, do mais urgente para o menos; o toque abre a tela que resolve |
| Perguntar | O Gerente de lucro (só com o módulo Gestão; o mesmo limite diário de perguntas com IA) |

- **Vendido** = pedidos do dia (Brasília), sem cancelado nem Pix não pago. **Lucro dos pratos** = só pedidos concluídos,
  venda menos ficha técnica e taxas (a mesma conta de Margem dos produtos). Não desconta aluguel nem salários.
- **Alertas:** pedido novo há 10 min sem aceite, na cozinha além do tempo estimado, pronto há 20 min sem sair, na rua há
  1 h, entrega com problema, chamada de motoboy sem aceite, WhatsApp desconectado, conta vencida ou de hoje, fatura da
  Restora360 vencida, insumo acabando, avaliação ruim, caixa de outro dia, cancelados e prato sem ficha técnica.
- Atualiza a cada 45 s com o app aberto. **Não toca nem avisa com o app fechado** (isso pede notificação push).
- Quem tem várias lojas troca no topo. **Esconder valores** cobre os números na tela.

## Técnico

- API: `GET /dono/resumo` (`apps/api/src/dono/`, dono e gerente). Regras dos alertas: `packages/shared/src/owner-app.ts`.
- Sessão longa: `POST /auth/login` com `app: true`. O token leva uma marca da senha (`passwordStamp`); a senha mudou, o
  token cai. Usuário da equipe Restora360 continua com a sessão curta.
- Telas: `apps/web/src/app/dono/`. O service worker (`public/dono/sw.js`) guarda só ícones e manifesto.
