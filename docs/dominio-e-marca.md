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

## Domínio: restora360.com.br (comprado em 29/11/2026 no Registro.br)

### Como fica
| Endereço | O que abre | Onde |
| --- | --- | --- |
| `app.restora360.com.br` | O sistema (painel, lojas, totem, entregador) | Serviço de produção no Render |
| `restora360.com.br` e `www.restora360.com.br` | Site institucional (ainda não existe) | Fica para depois; até lá pode apontar para o mesmo serviço |
| `teste.restora360.com.br` (opcional) | O link de teste de hoje | Serviço de teste no Render |

O site monta os links da loja, do totem, do entregador e da indicação com o endereço aberto no navegador.
Só o servidor precisa saber o endereço (variáveis abaixo).

### Passo 1: Render (adicionar o domínio)
1. Abra o serviço de produção no Render → **Settings** → **Custom Domains** → **Add Custom Domain**.
2. Digite `app.restora360.com.br` e salve. O Render mostra o destino do apontamento
   (algo como `nome-do-servico.onrender.com`). Copie.
3. (Opcional) Repita no serviço de teste com `teste.restora360.com.br`.

### Passo 2: Registro.br (apontar o domínio)
1. Entre em registro.br → **Meus domínios** → `restora360.com.br`.
2. Em **DNS**, clique em **Configurar zona DNS** (se pedir, escolha usar os servidores DNS do Registro.br e confirme;
   a troca leva alguns minutos).
3. Clique em **Nova entrada** e crie:

| Tipo | Nome | Dados |
| --- | --- | --- |
| CNAME | `app` | o destino copiado no Render (ex.: `nome-do-servico.onrender.com`) |
| CNAME | `teste` (opcional) | o destino do serviço de teste |

4. Clique em **Salvar alterações**.
5. Domínio raiz e `www`: só quando o site institucional existir. Se quiser que já abram o sistema, adicione
   `restora360.com.br` e `www.restora360.com.br` no Render (passo 1) e crie no Registro.br o que o Render pedir
   (para o raiz é uma entrada **A** com o IP que o Render mostrar; para o `www`, um **CNAME**).

### Passo 3: esperar o cadeado
Volte ao Render em **Custom Domains** e clique em **Verify**. Quando aparecer "Certificate issued" (cadeado verde),
o endereço está pronto. Costuma levar de 5 minutos a 1 hora.

### Passo 4: variáveis no Render (serviço de produção → Environment)
| Variável | Valor |
| --- | --- |
| `PUBLIC_API_URL` | `https://app.restora360.com.br/api` |
| `PUBLIC_WEB_URL` | `https://app.restora360.com.br` |
| `CORS_ORIGIN` | não mexer (site e API ficam no mesmo serviço) |

Salve e faça o deploy manual.

### Passo 5: depois do deploy
1. Em cada loja com Asaas conectado, abra **Cardápio → Pagamento online** e reconecte a conta
   (o aviso de pagamento passa a ir para o endereço novo).
2. Imprima de novo os QR Codes da loja e do totem (os antigos apontam para o endereço `onrender.com`).
3. O endereço `onrender.com` continua funcionando, então nada quebra durante a troca.
