# Login pelo Google e 2 fatores

## Ligar o Google (uma vez só, com a conta Google da empresa)
1. Abra https://console.cloud.google.com/auth e crie (ou escolha) um projeto, por exemplo "Restora360".
2. **Branding**: nome do app "Restora360", e-mail de suporte, domínio autorizado `restora360.com.br`.
3. **Público-alvo**: Externo. Depois de testar, publique o app ("Em produção"); em teste só entram os e-mails cadastrados lá.
4. **Clientes** > Criar cliente > **Aplicativo da Web**. Em "URIs de redirecionamento autorizados" coloque exatamente:
   `https://app.restora360.com.br/login/google` (é o `PUBLIC_WEB_URL` + `/login/google`).
5. Copie o ID e a chave secreta para o painel do Render > Environment: `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET`.
   Nunca por chat, print ou código. Ao salvar, o Render reinicia e o botão aparece sozinho. Vazio = botão escondido.

O sistema pede ao Google só o e-mail (`openid email`).

## Regras
- Gmail (ou empresa no Google Workspace) igual ao e-mail da conta entra e fica ligado na primeira vez. Outro e-mail:
  entrar com a senha e ligar em **Segurança da conta** (`/conta`). O Google não cria conta nova.
- Quem tem 2 fatores digita o código também quando entra pelo Google.
- 2 fatores: cada pessoa liga em `/conta` com um app autenticador. Recebe 10 códigos de reserva, cada um vale uma vez.
  5 códigos errados travam por 15 minutos. "Não pedir neste aparelho" vale 30 dias e cai se a senha mudar.
- Perdeu o celular e os códigos: super admin em `/admin/equipe` > "Perdeu o celular dos 2 fatores?" (fica na auditoria).
- O segredo do app fica cifrado com `PAYMENTS_SECRET`: trocar essa variável invalida os 2 fatores de todos.
