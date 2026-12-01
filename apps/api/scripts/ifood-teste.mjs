#!/usr/bin/env node
/**
 * Teste rápido da ligação com o iFood (loja de teste do iFood Developer), sem subir a API.
 *
 *   IFOOD_CLIENT_ID=... IFOOD_CLIENT_SECRET=... node scripts/ifood-teste.mjs            # login, lojas, eventos (sem confirmar)
 *   ... node scripts/ifood-teste.mjs --ack                                              # também avisa "recebido"
 *   ... node scripts/ifood-teste.mjs --pedido <orderId> [--acao confirm|startPreparation|readyToPickup|dispatch]
 *
 * Atrás de proxy (ex.: nuvem), rode com NODE_USE_ENV_PROXY=1. As chaves só vêm do ambiente; nada é gravado.
 */
const base = (process.env.IFOOD_API_URL || 'https://merchant-api.ifood.com.br').replace(/\/+$/, '');
const { IFOOD_CLIENT_ID: clientId, IFOOD_CLIENT_SECRET: clientSecret } = process.env;
if (!clientId || !clientSecret) {
  console.error('Faltam IFOOD_CLIENT_ID e IFOOD_CLIENT_SECRET no ambiente.');
  process.exit(1);
}
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clientId.trim())) {
  console.error(`IFOOD_CLIENT_ID não parece o Client ID do iFood (esperado 36 caracteres no formato xxxxxxxx-xxxx-..., veio com ${clientId.length}). Confira se não entrou letra ou espaço a mais ao colar.`);
  process.exit(1);
}
const args = process.argv.slice(2);
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

async function req(method, path, { token, body, headers } = {}) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text.slice(0, 300); }
  return { status: res.status, data };
}

const step = (t) => console.log(`\n== ${t}`);

step('1. Login (token)');
const auth = await fetch(`${base}/authentication/v1.0/oauth/token`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grantType: 'client_credentials', clientId, clientSecret }),
});
const authBody = await auth.json().catch(() => ({}));
if (!auth.ok || !authBody.accessToken) {
  console.log(`FALHOU (HTTP ${auth.status})`, authBody?.error?.message ?? '');
  process.exit(2);
}
console.log(`OK. Token válido por ${authBody.expiresIn ?? '?'} s.`);
const token = authBody.accessToken;

step('2. Lojas que autorizaram o app');
const m = await req('GET', '/merchant/v1.0/merchants', { token });
console.log(`HTTP ${m.status}`, JSON.stringify(m.data, null, 2));
const merchants = Array.isArray(m.data) ? m.data : [];
for (const x of merchants) {
  const s = await req('GET', `/merchant/v1.0/merchants/${x.id}/status`, { token });
  console.log(`Situação de ${x.name ?? x.id}: HTTP ${s.status}`, JSON.stringify(s.data));
}

step('3. Eventos novos (polling)');
const p = await req('GET', '/events/v1.0/events:polling', { token });
const events = Array.isArray(p.data) ? p.data : [];
console.log(`HTTP ${p.status}: ${events.length} evento(s)`);
for (const e of events) console.log(`- ${e.createdAt} ${e.fullCode ?? e.code} pedido ${e.orderId} loja ${e.merchantId} (evento ${e.id})`);
if (args.includes('--ack') && events.length) {
  const a = await req('POST', '/events/v1.0/events/acknowledgment', { token, body: events.map((e) => ({ id: e.id })) });
  console.log(`Recebimento confirmado: HTTP ${a.status}`);
}

const orderId = arg('--pedido') ?? events.find((e) => (e.fullCode ?? e.code) === 'PLACED' || e.code === 'PLC')?.orderId;
if (orderId) {
  step(`4. Pedido ${orderId}`);
  const o = await req('GET', `/order/v1.0/orders/${orderId}`, { token });
  console.log(`HTTP ${o.status}`, JSON.stringify(o.data, null, 2));
  const acao = arg('--acao');
  if (acao) {
    const r = await req('POST', `/order/v1.0/orders/${orderId}/${acao}`, { token });
    console.log(`Ação ${acao}: HTTP ${r.status}`, r.data ? JSON.stringify(r.data) : '');
  }
}
console.log('\nFim do teste.');
