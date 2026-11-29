# Marca Restora360 e domínio próprio

## Marca
- Nome comercial: **Restora360**, uma solução **GestorPec**.
- O nome aparece nas telas (login, painel, admin, app do entregador), nos cupons (térmica e PDF), na comanda,
  nos relatórios e nas mensagens. Fica em um lugar só: `packages/shared/src/brand.ts`
  (`BRAND_NAME`, `BRAND_COMPANY`, `BRAND_SIGNATURE`). Mudou o nome? Troque ali e recompile o shared.
- Continuam com o nome antigo **de propósito** (o cliente não vê e trocar quebraria o deploy ou dados salvos):
  repositório `delivery360`, pacotes `@delivery360/*`, serviço e banco no Render (`delivery360`, `delivery360-db`),
  nome dos bancos, cabeçalho `x-delivery360-webhook-token`, a "semente" que cifra as chaves do Asaas
  (`secret-box.ts`) e os nomes das migrações antigas.
- Lançamentos financeiros já gravados com a contraparte "Delivery360" ficam como estão; os novos saem "Restora360".

## Domínio .br (quando comprar)
O site usa o próprio endereço aberto no navegador para montar os links da loja, do totem, do entregador e da
indicação. Só o servidor precisa saber o endereço. No Render, em **Environment** do serviço:

| Variável | Valor com o domínio (exemplo) | Para quê |
| --- | --- | --- |
| `PUBLIC_API_URL` | `https://restora360.com.br/api` | Aviso de pagamento do Asaas |
| `PUBLIC_WEB_URL` | `https://restora360.com.br` | Link do pedido no WhatsApp |
| `CORS_ORIGIN` | deixe como está (`http://127.0.0.1:3333`) se site e API ficam no mesmo serviço | |

Passos:
1. No Render, em **Settings → Custom Domains**, adicione o domínio e crie no registro.br os apontamentos que o Render mostrar.
2. Espere o cadeado (HTTPS) ficar verde.
3. Troque as variáveis acima e faça o deploy manual.
4. Em cada loja com Asaas conectado, abra **Cardápio → Pagamento online** e reconecte a conta
   (o aviso de pagamento passa a apontar para o endereço novo).
5. Troque os QR Codes impressos (loja e totem): eles apontam para o endereço antigo.
