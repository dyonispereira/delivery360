# WhatsApp das lojas num servidor fixo (Evolution API no Render)

Até 13/12/2026 a Evolution API rodava no Mac do Dyonis com um túnel `trycloudflare` (pasta `infra/whatsapp-local`):
quando o Mac desligava, os avisos de pedido e o informe diário paravam. Agora ela roda no Render, ligada 24h.

## O que existe no Render (conta do Dyonis)

| Recurso | Tipo | Plano | Custo |
|---|---|---|---|
| `restora360-whatsapp` | Private Service (Docker `evoapicloud/evolution-api:v2.3.8`), id `srv-dcfi6kff3r2c738uligg` | Starter | US$ 7/mês |
| `restora360-whatsapp-db` | Postgres 17 só do WhatsApp (`dpg-dcfi64tg1s2s73am5j2g-a`, sem acesso externo) | Basic 256 MB | US$ 6/mês |

- Serviço **privado**: não tem endereço público; só o `delivery360` fala com ele pela rede interna do Render
  (`WHATSAPP_API_URL=http://restora360-whatsapp:8080`). Menos exposição na internet.
- Banco **separado** do Supabase de produção (o pooler do Supabase limita conexões; ver `docs/banco-supabase.md`).
  A sessão do WhatsApp de cada loja fica salva nesse banco (`DATABASE_SAVE_DATA_INSTANCE=true`), então
  reiniciar ou atualizar o serviço não pede QR Code de novo.
- A chave `AUTHENTICATION_API_KEY` da Evolution é a mesma `WHATSAPP_API_KEY` do `delivery360` (só no painel, nunca no código).
- Não está no `render.yaml` de propósito: o Blueprint criaria recursos pagos sozinho e reaplicaria valores a cada sync.
  As variáveis `WHATSAPP_API_URL`/`WHATSAPP_API_KEY` continuam `sync: false`.

## Variáveis do `restora360-whatsapp`

As mesmas do `infra/whatsapp-local/docker-compose.yml`, trocando o banco:
`SERVER_TYPE=http`, `SERVER_PORT=8080`, `DATABASE_PROVIDER=postgresql`,
`DATABASE_CONNECTION_URI=<URL interna do restora360-whatsapp-db>?schema=evolution_api`,
`DATABASE_SAVE_DATA_INSTANCE=true` (demais `DATABASE_SAVE_*` = false), `CACHE_REDIS_ENABLED=false`,
`CACHE_LOCAL_ENABLED=true`, `DEL_INSTANCE=false`, `QRCODE_LIMIT=30`, `LOG_LEVEL=ERROR,WARN`, `AUTHENTICATION_API_KEY`.

## Depois de trocar de servidor

1. Em cada loja: **Cardápio > Loja online > WhatsApp da loja > Conectar WhatsApp** e ler o QR Code com o celular da loja
   (a sessão antiga ficou no Mac e não vem junto).
2. **Enviar mensagem de teste** e conferir se chegou.
3. Pode desligar o Docker do Mac (`docker compose down` na pasta `infra/whatsapp-local`).

## Atualizar a versão da Evolution

Trocar a imagem do serviço no Render para a nova tag (nunca `latest`) e conferir no painel se a loja continua conectada.
