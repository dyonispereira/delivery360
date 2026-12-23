# Banco de produção no Supabase

Desde 12/2026 a produção (serviço `delivery360` no Render) usa o Postgres do Supabase, projeto **restora360**
(us-east-2, plano grátis). O banco grátis do Render (`delivery360-db`) expira em 25/12/2026 e saiu do `render.yaml` em 22/12.

- Conexão: **Session pooler** (porta 5432, IPv4), usuário `postgres.<ref>`. A conexão direta `db.<ref>.supabase.co` é só IPv6 e o Render não alcança.
- `DATABASE_URL` fica só no painel do Render (`sync: false` no `render.yaml`). Nunca no código.
- As migrações continuam iguais: `prisma migrate deploy` roda a cada início (`scripts/render-start.sh`).
- Plano grátis do Supabase: 500 MB e **pausa depois de 7 dias sem uso**. Com o sistema em uso diário não pausa; para piloto real, considere o Pro (US$ 25/mês, sem pausa e com backup diário).

## Como a cópia foi feita
1. `pg_dump --no-owner --no-privileges` do banco do Render (URL externa).
2. Restauração no Supabase pelo Session pooler.
3. Conferência das contagens das tabelas nos dois lados.
4. Troca da `DATABASE_URL` no Render e novo deploy; login da Lobão Burger para conferir.

## Data API (PostgREST) fechada
O sistema não usa a Data API do Supabase: a API conecta direto no banco como dono das tabelas.
A migração `20261215220000_supabase_sem_acesso_publico` tira as permissões das chaves públicas (`anon` e `authenticated`)
e liga o RLS em todas as tabelas (sem regra = ninguém além do dono lê). Tabelas novas já nascem sem permissão para elas.
Recomendado também: Supabase > Settings > API (Data API) > desligar, e conferir Advisors > Security sem alertas de "RLS disabled".
