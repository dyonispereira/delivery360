# App Restora360 Motoboy

App instalável (PWA) para o motoboy ver e confirmar as entregas. Funciona no Android e no iPhone, instalado ou
pelo navegador. Endereço fixo: **app.restora360.com.br/motoboy** (abre `/entregador/app`).

O link secreto antigo (`/entregador/<código>`) continua funcionando igual. Os dois mostram as mesmas entregas.

## 1. A loja libera o primeiro acesso (dono ou gerente)

1. Abra **Entregas > Motoboys**.
2. No cartão do motoboy, toque em **Liberar app** e digite o CPF dele.
3. Aparece uma **senha provisória de 6 números**. Ela só aparece agora.
4. Toque em **Enviar no WhatsApp**: a mensagem já leva o endereço do app, como instalar e a senha provisória.

No primeiro acesso, o motoboy cria a própria senha. A senha provisória deixa de valer.

- **O motoboy já trabalha em outra loja com o app?** Liberar só liga o CPF à sua loja. Ele entra com a senha que já
  tem e escolhe a loja na tela. Sua loja não troca a senha dele.
- **Esqueceu a senha?** Ele toca em **Esqueci minha senha** no app e recebe um código no WhatsApp cadastrado na loja.
  Se o código não chegar, use **Gerar senha provisória** no cartão. Isso só funciona se ele não usa o app em outra loja.
- **Saiu da loja ou perdeu o celular?** Use **Tirar acesso** ou desative o motoboy. A sessão no celular termina.

## 2. O motoboy instala o app

- **Android (Chrome):** abra o endereço e toque em **Instalar app**. Se o botão não instalar, use o menu (⋮) e escolha
  **Instalar app** ou **Adicionar à tela inicial**.
- **iPhone (Safari):** abra o endereço, toque em **Compartilhar** (⬆︎) e depois em **Adicionar à Tela de Início**.

Para entrar, ele digita o **CPF** (com ou sem pontos) e a **senha de 6 números**. A senha pode começar com zero e tem o
botão **Mostrar**. Depois de entrar, o app abre direto em **Minhas entregas**. Para sair, ele toca em **Sair**.

### GPS

- Logo depois de entrar, o app mostra **Ative a localização** explicando por quê. O motoboy toca em **Permitir** uma vez;
  nas próximas aberturas o GPS liga sozinho quando houver pedido.
- Link aberto **dentro do WhatsApp, Instagram ou Facebook**: o app avisa **Abra no Safari** (iPhone) ou **Abra no Chrome**
  (Android), com o passo a passo e o botão **Copiar link**. O navegador de dentro desses apps bloqueia o GPS.
- **Confirmei a retirada** só libera com o GPS funcionando. Bloqueado: o cartão mostra como liberar (Ajustes no iPhone,
  cadeado do Chrome no Android) e o botão **Tentar de novo**.
- Antes da retirada, o app só confere que o GPS funciona; a posição só vai para o servidor com entrega na rua.

### Avisos com o app fechado

- Em **Minhas entregas**, o motoboy toca em **Ligar avisos** e em **Permitir**. O celular avisa quando chega uma corrida,
  um pedido atribuído a ele ou um aviso da loja, mesmo com o app fechado. **Testar** manda um aviso na hora.
- **iPhone:** só funciona com o app instalado na Tela de Início e aberto pelo ícone (iOS 16.4 ou mais novo).
- A chamada toca primeiro para quem está com o app aberto e o GPS recente. Sem ninguém assim, vai para quem está
  **Disponível**, com os avisos ligados e abriu o app nas últimas 4 horas. Esse motoboy tem 90 segundos para aceitar.
- O aviso mostra só valor e bairro, porque aparece na tela bloqueada. Tocar nele abre a corrida no app.
- **Sair** do app, trocar a senha, gerar link novo ou desativar o motoboy corta os avisos naquele celular.
- Código: `apps/api/src/entregas/courier-push.service.ts`, `packages/shared/src/courier-push.ts`,
  `apps/web/src/app/entregador/push-card.tsx` e `apps/web/public/entregador/sw.js`. Não precisa de variável nova.

## Carteira do motoboy

Aba **Carteira** no app (e no link secreto). Só mostra e anota: ninguém recebe nem saca dinheiro por ela.

- **Saldo com a loja:** a mesma conta da aba Acerto (entregas + gorjetas no Pix − dinheiro dos clientes que está com ele).
  Verde = tem a receber; laranja = tem a entregar.
- **Ganhos** de hoje, da semana (segunda a domingo) e do mês, no fuso da loja. Tocar no dia abre as entregas.
  O ganho não some depois do acerto; o saldo sim.
- **Gorjeta em dinheiro:** ele anota (R$ 0,50 a R$ 200,00, entregas dos últimos 7 dias, uma por entrega; anotar de novo
  corrige). Serve só ao controle dele: não entra no acerto, no caixa nem no financeiro.
- **Acertos:** comprovante de cada um, com a gorjeta e o dinheiro de cada entrega.
- Entrega de antes do acerto pelo app conta no ganho e fica fora do saldo, com o aviso na tela.
- Gorjeta paga no Pix e acerto feito avisam no celular e abrem na carteira.
- Código: `apps/api/src/entregas/courier-wallet.service.ts`, `packages/shared/src/courier-wallet.ts`,
  `apps/web/src/app/entregador/wallet.tsx`; tabela `courier_cash_tips`.

## 3. No dia a dia

| Etapa | O que o motoboy vê |
|---|---|
| Em preparo | Pedido atribuído a ele com o botão **Aguardar preparo** |
| Pronto para retirar | Itens e quantidades para conferir. Ele toca em **Confirmei a retirada** |
| A caminho | **Abrir mapa** (ou Waze), **Confirmar entrega** com os 4 números, **Tive um problema** e **Ligar para o cliente** quando o número está liberado |
| Entregue | Confirmação e horário no **Histórico**, valor na **Carteira** |

O cliente vê **A caminho** quando o servidor confirma a retirada e **Entregue** na conclusão, sem recarregar.
Sem internet, o app avisa "Sem conexão. Tente novamente quando a internet voltar." e nada é confirmado até voltar.
Tocar duas vezes ou repetir depois de perder o sinal não duplica a retirada nem a entrega.

## Segurança (resumo técnico)

- Senha guardada só como hash (bcrypt). A sessão é uma chave aleatória; o banco guarda só o hash dela.
- 5 erros seguidos no mesmo CPF (ou 20 na mesma origem) travam por 1, 5, 15 e 60 minutos. A resposta é igual para CPF
  sem cadastro e senha errada.
- Trocar ou redefinir a senha encerra as outras sessões. Senhas fáceis (111111, 123456) são recusadas.
- Cada ação confere no servidor se o pedido está com aquele motoboy, como no link secreto.
- O service worker guarda só ícones e o manifesto. Pedidos, endereços e respostas da API nunca ficam no celular.
- Código: `apps/api/src/entregas/courier-app.*`, `courier-auth-rules.ts`, `packages/shared/src/courier-login.ts`,
  telas em `apps/web/src/app/entregador/`.
