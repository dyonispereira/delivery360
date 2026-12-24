/**
 * Service worker do app Restora360 Motoboy (escopo /entregador/).
 * Guarda só ícones e o manifesto. Pedidos, endereços, senha e respostas da API NUNCA são gravados:
 * as telas sempre buscam no servidor; sem internet, mostra o aviso de sem conexão.
 */
const CACHE = 'r360-motoboy-v4';
const STATIC = ['/entregador/icon-192.png', '/entregador/icon-512.png', '/entregador/app.webmanifest'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(STATIC)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('r360-motoboy') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

const OFFLINE = '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#171515"><title>Sem conexão · Restora360 Motoboy</title>'
  + '<body style="margin:0;font:1.05rem system-ui;background:#f7f5f2;color:#18181b"><div style="background:#171515;color:#fff;padding:2rem 1.25rem 1.5rem"><b style="font-size:1.4rem">Restora360 Motoboy</b></div>'
  + '<main style="padding:1.5rem 1.25rem"><p style="font-size:1.3rem;font-weight:800;margin:0 0 .5rem">📶 Sem conexão.</p><p style="margin:0 0 1.5rem">Tente novamente quando a internet voltar. Nada foi confirmado enquanto estava sem sinal.</p>'
  + '<a href="" style="display:block;text-align:center;padding:1rem;border-radius:1rem;background:#e5252a;color:#fff;font-weight:700;text-decoration:none">Tentar novamente</a></main>'
  + '<script>addEventListener("online",()=>location.reload())</script></body></html>';

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Ícones e manifesto: do cache (rápido e funciona sem sinal).
  if (STATIC.includes(url.pathname)) {
    event.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
    return;
  }

  // Telas do app e do link: sempre da rede, sem gravar. Sem internet, aviso de sem conexão.
  if (req.mode === 'navigate' && (/^\/entregador\/app\/?$/.test(url.pathname) || /^\/entregador\/[\w-]{24}\/?$/.test(url.pathname))) {
    event.respondWith(fetch(req, { cache: 'no-store' }).catch(() => new Response(OFFLINE, {
      status: 503,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    })));
  }
});

/**
 * Aviso no celular (chega com o app fechado): corrida nova, pedido atribuído ou aviso da loja.
 * O texto vem pronto do servidor e não leva dados do cliente. Nada é gravado aqui.
 */
self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { /* aviso sem texto */ }
  const call = d.kind === 'CALL';
  // Chegou depois do prazo (celular estava sem internet): avisa que passou, sem tocar como corrida nova.
  const late = call && d.expiresAt && d.expiresAt < Date.now();
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    // Com o app aberto na frente, a própria tela já toca o alerta: o aviso aparece sem som.
    const watching = pages.some((c) => c.visibilityState === 'visible' && new URL(c.url).pathname.startsWith('/entregador/'));
    const silent = watching || !!late;
    await self.registration.showNotification(late ? 'Uma corrida passou' : d.title || 'Restora360 Motoboy', {
      body: late ? 'O tempo para aceitar acabou. Abra o app para ver se há outra.' : d.body || 'Abra o app para ver.',
      icon: '/entregador/icon-192.png',
      tag: `motoboy-${d.kind || 'aviso'}`,
      renotify: !silent,
      silent,
      ...(silent ? {} : { vibrate: call ? [500, 200, 500, 200, 500, 200, 500] : [300, 150, 300] }),
      requireInteraction: call && !late,
      data: { url: d.url || '/entregador/app' },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/entregador/app', self.location.origin);
  // Só abre telas do motoboy deste endereço.
  const target = url.origin === self.location.origin && url.pathname.startsWith('/entregador/') ? url.href : `${self.location.origin}/entregador/app`;
  event.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = pages.find((c) => new URL(c.url).pathname === new URL(target).pathname);
    if (open) {
      try {
        const page = await open.focus();
        return page.url === target ? page : await page.navigate(target);
      } catch { /* o navegador não deixou reaproveitar a tela: abre outra */ }
    }
    return self.clients.openWindow(target);
  })());
});
