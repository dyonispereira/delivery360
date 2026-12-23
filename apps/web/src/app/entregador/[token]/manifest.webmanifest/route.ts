export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[\w-]{24}$/.test(token)) return new Response(null, { status: 404 });
  const start = `/entregador/${encodeURIComponent(token)}`;
  return new Response(JSON.stringify({
    id: start,
    start_url: start,
    scope: '/entregador/',
    name: 'Restora360 Motoboy',
    short_name: 'Motoboy',
    lang: 'pt-BR',
    display: 'standalone',
    theme_color: '#171515',
    background_color: '#f7f5f2',
    icons: [
      { src: '/entregador/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/entregador/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/entregador/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }), { headers: { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'private, no-store' } });
}
