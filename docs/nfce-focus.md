# NFC-e pela Focus NFe

A Restora360 emite a NFC-e (nota do consumidor) pela **Focus NFe**, na conta da **GestorPec**.
A Focus assina a nota com o certificado digital da loja e manda para a SEFAZ. Nós só montamos a nota e guardamos o resultado.

## Como funciona

- Cada restaurante (CNPJ) é uma **empresa** dentro da conta da Focus, com certificado A1, CSC e série de NFC-e.
- A Focus dá um **token por ambiente** para cada empresa (homologação e produção).
- No sistema: **PDV > Nota fiscal, impressoras e maquininha**:
  - Emissor: **Focus NFe**;
  - Ambiente: **Homologação** (teste, sem valor fiscal) ou **Produção**;
  - Token de homologação e de produção da empresa (ficam cifrados; ninguém vê depois de salvo).
- Sem token da loja, vale o **token geral** do ambiente (`FOCUS_NFE_TOKEN_HOMOLOG` e `FOCUS_NFE_TOKEN_PROD` no Render).
  Serve para a primeira loja e para testes.
  - **Homologação:** vale para qualquer loja (nota sem valor fiscal).
  - **Produção:** só para as lojas cujo id está em `FOCUS_NFE_SHARED_TENANTS` (ids separados por vírgula), e só com o
    CNPJ do cadastro da loja (o que a equipe preenche no admin). Sem isso, uma loja poderia emitir nota real no CNPJ e
    com o certificado da empresa dona do token geral. As outras lojas colam o token da Focus da própria empresa.
- O emissor **simulado** continua existindo para testar o PDV sem certificado.
  Produção só com a Focus.

## O que o sistema faz

| Ação | Na Focus | Observação |
| --- | --- | --- |
| Emitir | `POST /v2/nfce?ref=...` | Resposta na hora: autorizada ou recusada (motivo da SEFAZ aparece no caixa) |
| Focus fora do ar | nada | A nota fica "processando". Ao emitir de novo, o sistema consulta (`GET /v2/nfce/ref`) e, se a Focus não conhece a nota, manda de novo com a mesma referência (não duplica) |
| Recusada | `POST` de novo | Mesmo número, depois de corrigir (ex.: NCM do produto) |
| Cancelar | `DELETE /v2/nfce/ref` | Até 30 minutos, justificativa com 15 letras ou mais |

- A origem do pedido (PDV, Cardápio Digital, Totem...) vai em "informações complementares" da nota e no cupom.
- O cupom usa a chave, o protocolo e o QR Code que a Focus devolve. O link da DANFC-e da Focus fica gravado na nota (`danfeUrl`).
- Endereços: homologação `https://homologacao.focusnfe.com.br`, produção `https://api.focusnfe.com.br`.
  `FOCUS_NFE_URL_HOMOLOG/PROD` só servem para teste com servidor falso.

## Passo a passo para ligar uma loja

1. No painel da Focus (conta gestorpec): cadastrar a empresa com CNPJ, endereço, certificado A1 (arquivo .pfx e senha) e habilitar NFC-e com o CSC da SEFAZ (homologação e produção). A Focus exige CNPJ e certificado reais mesmo em homologação.
2. Copiar os tokens da empresa (Painel API > Tokens).
3. No Restora360, entrar como dono da loja: PDV > Nota fiscal, impressoras e maquininha > Emissor **Focus NFe**, ambiente **Homologação**, colar o token de homologação, conferir CNPJ, IE, UF, regime, série e próximo número. Salvar.
4. Fazer uma venda no PDV com **NFC-e** e conferir o cupom (chave, QR Code, "sem valor fiscal").
5. Tudo certo: colar o token de produção, mudar o ambiente para **Produção**, ajustar série/número com o contador.

## Ainda não feito

- Cadastrar a empresa na Focus pelo próprio sistema (API de empresas, com o Token Master da conta). Hoje é pelo painel da Focus.
- NFC-e da conta do salão.
- Envio da DANFC-e por e-mail/WhatsApp.
