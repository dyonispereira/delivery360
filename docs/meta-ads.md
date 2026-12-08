# Meta Ads: números das campanhas automáticos

O painel `/admin/trafego` puxa da Meta (Marketing API) o **investimento, impressões, alcance e cliques por dia** de cada campanha ligada. Pedidos e faturamento continuam vindo do nosso sistema (link com `utm_campaign`, WhatsApp ou cupom). O ROAS sai do cruzamento dos dois.

## O que criar na Meta (uma vez, conta GestorPec)

1. **Business Manager da GestorPec** (business.facebook.com). Se já existe, use o mesmo.
2. **App** em developers.facebook.com > Meus apps > Criar app > tipo **Empresa**, ligado ao Business Manager da GestorPec. Adicione o produto/caso de uso **Marketing API**. Pode ficar em modo de desenvolvimento: só lemos contas que o nosso Business Manager administra.
3. **Usuário do sistema**: Configurações do negócio > Usuários > Usuários do sistema > Adicionar (função **Administrador** ou Funcionário).
   - Em "Atribuir ativos", dê ao usuário do sistema acesso ao **app** e às **contas de anúncios** dos clientes (somente "Ver desempenho" basta).
4. **Gerar token** do usuário do sistema: escolha o app, validade **Nunca expira**, permissão **ads_read**. Copie o token.
5. No **Render** (serviço delivery360) crie a variável `META_ADS_ACCESS_TOKEN` com esse token. Nunca coloque o token no código nem em mensagem.

## Para cada restaurante

1. O restaurante (dono da conta de anúncios) vai em Configurações do negócio > Parceiros e **compartilha a conta de anúncios com o Business Manager da GestorPec** (ou nós criamos a conta dentro do nosso BM).
2. Atribua a conta ao usuário do sistema (passo 3 acima).
3. Em `/admin/trafego`, escolha a loja, informe a conta (`act_...`, aparece na URL do Gerenciador de Anúncios) e clique em **Salvar conta**.
4. Em cada campanha do painel, **Editar** > "Campanha no Gerenciador de Anúncios" > escolha a campanha da Meta.
5. **Sincronizar agora**. Depois disso a busca é automática a cada 3 horas (últimos 7 dias).

## Regras

- O número da Meta substitui o lançado à mão no mesmo dia (marcado "(Meta)"). Dias que a Meta deixa de mostrar são apagados só se vieram da Meta.
- Campanhas da Meta com gasto e sem ligação no painel aparecem no aviso da sincronização.
- Alcance é a soma dos alcances diários (a Meta não soma pessoas únicas entre dias).
- Erros comuns: token vencido (gere outro), sem permissão (falta compartilhar a conta ou atribuir ao usuário do sistema), conta não encontrada (confira o `act_`).
- Código: `apps/api/src/trafego/meta-ads.ts` (cliente e regras), `TrafegoService.syncMeta`, `meta-sync.service.ts` (agenda). Versão da API: `META_API_VERSION` (padrão v26.0).
