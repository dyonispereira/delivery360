# Segurança do Delivery360

Análise feita em 29/11/2026, antes de colocar o sistema em produção (PR #56).
Para o passo a passo de colocar no ar, veja o guia de produção (`guias/colocar-no-ar.md`).

## Resumo em 30 segundos

- **Nenhuma senha, token ou chave real** (Asaas, WhatsApp/Evolution, iFood, JWT, banco, admin) está no código hoje.
- **No histórico do git** só apareceu uma coisa com cara de chave real: uma chave do Asaas usada em um teste
  automático (`apps/api/test/cardapio.e2e-spec.ts`, desde o commit `611f8e4`). Ela foi trocada por uma chave
  claramente falsa. Muito provavelmente era inventada (o teste usa um Asaas de mentira), mas veja "O que trocar" abaixo.
- O `render.yaml` não tem nenhum segredo: as chaves são geradas pelo próprio Render (`generateValue`) ou
  preenchidas à mão no painel (`sync: false`).
- Arquivos `.env` de verdade nunca foram versionados (o `.gitignore` bloqueia). Só existem os `.env.example`.
- **O histórico NÃO foi reescrito.** Não é necessário para nada que encontramos.

## O que trocar (rotacionar)

| O quê | Precisa trocar? | Onde |
|---|---|---|
| Chave do Asaas que estava no teste (`$aact_YTU5...ZTk1`) | Só se for a sua. Entre no Asaas (sandbox e produção) > Integrações > Chave de API e veja se a chave ativa termina em **ZTk1**. Se terminar, gere uma nova e cole de novo no painel da loja (Loja online > Pagamento online). | sandbox.asaas.com / asaas.com |
| Senhas padrão de demonstração (`admin123`, `demo1234`, `simulacao123`, `franquia123`) | Não estão em produção. Mas, se alguma conta real usar uma delas, troque. | Painel do sistema |
| JWT_SECRET, PAYMENTS_SECRET, senhas do seed no Render | Não vazaram (o Render gera e guarda). Não troque o PAYMENTS_SECRET depois de conectar contas Asaas: as chaves salvas deixam de abrir. | Render > Environment |

## O que foi feito neste PR

1. **A API confere as variáveis ao ligar** (`apps/api/src/config/env.ts`).
   Com `NODE_ENV=production`, ela **se recusa a subir** e diz no log o que falta quando:
   - `JWT_SECRET` ou `PAYMENTS_SECRET` está vazio, curto (menos de 32 caracteres) ou com valor de exemplo;
   - `PAYMENTS_FAKE_ENABLED=true` ou `WHATSAPP_FAKE_ENABLED=true` (simuladores que deixariam marcar pedido como pago sem pagar);
   - `CORS_ORIGIN` está vazio ou é `*`;
   - `WHATSAPP_API_URL` sem `WHATSAPP_API_KEY`; tokens de webhook (iFood, piloto WhatsApp) fracos.
   Fora de produção (computador, link de teste) os mesmos problemas viram só aviso no log.
2. **Sem senha padrão em produção.** Seed do admin, lojas de demonstração e simulações exigem
   `SEED_ADMIN_PASSWORD`, `SEED_DEMO_PASSWORD` etc. com 12+ caracteres quando `NODE_ENV=production`.
3. **Login com limite**: 10 tentativas por minuto por endereço (IP), contra quem tenta adivinhar senha.
4. **Cabeçalhos de segurança** na API e no site (não abre dentro de outro site, não "adivinha" tipo de arquivo,
   HTTPS obrigatório no navegador, sem revelar o servidor).
5. **`.env.example` sem valores de segredo**, com instruções de como gerar cada um.
6. Chave do Asaas do teste trocada por uma claramente falsa.

## O que já estava bom (conferido)

- **Senhas dos usuários**: guardadas com bcrypt (nunca a senha em si). Mesma mensagem para e-mail ou senha errados.
- **Login**: token JWT assinado; a cada pedido o sistema confere no banco se o usuário ainda está ativo.
- **Separação entre lojas**: toda rota do painel exige o restaurante (`x-tenant-id`) e confere se o usuário tem acesso
  a ele; os serviços conferem que o item pertence à loja antes de editar ou apagar (testes e2e cobrem isso).
- **Chave do Asaas de cada loja**: cifrada no banco (AES-256-GCM) com `PAYMENTS_SECRET`; a tela mostra só os 4 últimos caracteres.
- **Webhooks**: Asaas confere um token aleatório por loja; iFood confere a assinatura HMAC do corpo; piloto do WhatsApp
  confere token. Todos com comparação segura (`timingSafeEqual`).
- **Fotos enviadas**: até 3 MB, tipo conferido pelos bytes do arquivo (só JPG, PNG, WebP; SVG não entra), servidas com `nosniff`.
- **CORS**: só os endereços listados em `CORS_ORIGIN`.
- **Logs**: não imprimem senha, token nem chave.
- **Simuladores de pagamento**: só funcionam com `PAYMENTS_FAKE_ENABLED=true`.

## Checklist antes de produção

- [ ] `NODE_ENV=production` no serviço de produção (liga todas as travas acima).
- [ ] `JWT_SECRET` e `PAYMENTS_SECRET` gerados pelo Render (ou `openssl rand -base64 48`), um diferente do outro.
- [ ] `SEED_ADMIN_PASSWORD` forte; `SEED_DEMO`, `SEED_SIMULATION` e `SEED_FRANQUIA` = `false` (sem lojas de demonstração).
- [ ] `PAYMENTS_FAKE_ENABLED=false` e `WHATSAPP_FAKE_ENABLED=false`.
- [ ] `CORS_ORIGIN` com o endereço real do site (ex.: `https://app.seudominio.com.br`).
- [ ] `TRUST_PROXY=true` (Render), para o limite de login usar o IP real do cliente.
- [ ] `WHATSAPP_API_KEY` igual à senha do servidor Evolution; `IFOOD_WEBHOOK_SECRET` só quando o iFood for ligado.
- [ ] Banco de produção separado do link de teste, com backup ligado.
- [ ] No GitHub: Settings > Code security > ligar **Secret scanning** e **Push protection** (de graça em repositório público;
      em privado depende do plano). Assim o GitHub bloqueia um push que tenha chave.
- [ ] Trocar a senha do admin depois do primeiro login.

## Regras para o dia a dia

- Senha, token ou chave **nunca** no código, em print ou em chat. Só no Render > Environment ou no `.env` local (que não sobe para o git).
- Variável nova com segredo: adicione no `.env.example` **sem valor**, no `render.yaml` com `generateValue: true` ou `sync: false`,
  e, se for obrigatória, em `apps/api/src/config/env.ts`.

## Pontos para depois (não bloqueiam)

- O token de login fica 12 horas válido e não dá para "derrubar" uma sessão antes disso (só desativando o usuário).
- Não há troca de senha obrigatória no primeiro acesso nem bloqueio da conta após muitas tentativas (só limite por IP).
- O link de acompanhamento do pedido e o do entregador funcionam para quem tiver o código: não compartilhar publicamente.
- Rodar uma varredura automática de segredos no CI (ex.: gitleaks) quando der.
