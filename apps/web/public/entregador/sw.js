self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate' || event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !/^\/entregador\/[\w-]{24}\/?$/.test(url.pathname)) return;

  // A página do lote e os dados do cliente nunca são gravados pelo worker.
  event.respondWith(fetch(event.request, { cache: 'no-store' }).catch(() => new Response(
    '<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sem conexão · Delivery360</title><body style="font:1rem system-ui;padding:2rem"><h1>Sem conexão</h1><p>Reconecte o celular para ver suas entregas e enviar a localização.</p><a href="">Tentar novamente</a></body></html>',
    { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  )));
});
