#!/usr/bin/env bash
# Inicia o link de teste no Render: um serviço só com a API (porta interna 3333) e a web (porta do Render).
set -euo pipefail
cd "$(dirname "$0")/.."

pnpm --filter @delivery360/api exec prisma migrate deploy
# Plano grátis tem 512 MB: o seed roda sem checar tipos (isso já foi feito no build) e com limite de memória.
NODE_OPTIONS="--max-old-space-size=320" pnpm --filter @delivery360/api exec prisma db seed
# Pizzaria Simulada (idempotente; SEED_SIMULATION=false desliga). Se falhar, o site sobe mesmo assim.
node apps/api/dist/simulation/run.js || echo "[simulação] não foi criada"

# Franquia simulada Pizza Cerrado (6 unidades em MT, ~3 meses): só com SEED_FRANQUIA=true. Roda antes de o site subir
# (sem dividir os 512 MB com a API e a web), uma unidade por processo. Para não atrasar demais a subida, começa unidades
# novas só nos primeiros 8 minutos; as que faltarem saem na próxima vez que o serviço iniciar. Unidade pronta é pulada.
if [ "${SEED_FRANQUIA:-false}" = "true" ]; then
  started=$(date +%s)
  for u in $(node apps/api/dist/simulation/franquia-run.js --listar | cut -f1); do
    if [ $(( $(date +%s) - started )) -gt "${SEED_FRANQUIA_BUDGET:-480}" ]; then
      echo "[franquia] tempo esgotado; as unidades que faltam saem no próximo início"
      break
    fi
    NODE_OPTIONS="--max-old-space-size=200" node apps/api/dist/simulation/franquia-run.js "$u" || echo "[franquia] $u não foi criada"
  done
fi

PORT=3333 node apps/api/dist/main.js &
API_PID=$!
trap 'kill $API_PID 2>/dev/null || true' EXIT

api_ok=false
for _ in $(seq 1 60); do
  if curl -sf http://127.0.0.1:3333/health >/dev/null; then api_ok=true; break; fi
  # A API caiu ao ligar (variável de ambiente errada, banco fora do ar...): para aqui, com o motivo logo acima no log.
  if ! kill -0 "$API_PID" 2>/dev/null; then
    echo "[início] A API NÃO LIGOU. O motivo está nas linhas acima (procure por [configuração] Erro ou Error)."
    exit 1
  fi
  sleep 1
done
$api_ok || echo "[início] A API ainda não respondeu em 60 s; o site sobe mesmo assim."

cd apps/web
exec ./node_modules/.bin/next start -p "${PORT:-10000}"
