/**
 * Service worker do app do dono (escopo /dono/).
 * Guarda só ícones e o manifesto. Vendas, lucro e respostas da API NUNCA são gravados no celular.
 */
const CACHE = 'r360-dono-v1';
const STATIC = ['/dono/icon-192.png', '/dono/icon-512.png', '/dono/app.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(STATIC)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('r360-dono') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const OFFLINE = '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#14110f"><title>Sem conexão · Restora360</title>'
  + '<body style="margin:0;font:1.05rem system-ui;background:#faf6f1;color:#18181b"><div style="background:#14110f;color:#fff;padding:2rem 1.25rem 1.5rem"><b style="font-size:1.4rem">Restora360</b></div>'
  + '<main style="padding:1.5rem 1.25rem"><p style="font-size:1.3rem;font-weight:800;margin:0 0 .5rem">Sem conexão.</p><p style="margin:0 0 1.5rem">Os números da loja aparecem quando a internet voltar.</p>'
  + '<a href="" style="display:block;text-align:center;padding:1rem;border-radius:1rem;background:#e5252a;color:#fff;font-weight:700;text-decoration:none">Tentar de novo</a></main>'
  + '<script>addEventListener("online",()=>location.reload())</script></body></html>';

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (STATIC.includes(url.pathname)) {
    event.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
    return;
  }
  // A tela vem sempre da rede, sem gravar. Sem internet, aviso de sem conexão.
  if (req.mode === 'navigate' && /^\/dono\/app\/?$/.test(url.pathname)) {
    event.respondWith(fetch(req, { cache: 'no-store' }).catch(() => new Response(OFFLINE, {
      status: 503,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    })));
  }
});
