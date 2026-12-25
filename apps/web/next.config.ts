import type { NextConfig } from 'next';

/**
 * Regra de conteúdo (CSP) das telas internas: painel da loja, admin, vendas e os apps do dono e do motoboy.
 * O navegador só carrega script e só manda dados para o próprio site e para o Mercado Pago (cartão).
 * Um script de fora injetado nessas telas não carrega e não consegue mandar o login para outro endereço.
 * A loja pública (cardápio, pedido, mesa, totem) fica de fora porque carrega o Pixel da Meta e o Google
 * Analytics escolhidos por cada restaurante.
 */
const MP = 'https://*.mercadopago.com https://*.mercadolibre.com https://*.mlstatic.com';
function panelCsp() {
  const dev = process.env.NODE_ENV !== 'production';
  // Em desenvolvimento a web fala direto com a API (http://localhost:3333); em produção é o próprio site (/api).
  const api = process.env.NEXT_PUBLIC_API_URL ?? '';
  const apiOrigin = /^https?:\/\//.test(api) ? new URL(api).origin : '';
  return [
    "default-src 'self'",
    `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''} https://sdk.mercadopago.com ${MP}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src 'self' ${apiOrigin} ${MP}${dev ? ' ws: http://localhost:*' : ''}`.replace(/ +/g, ' '),
    `frame-src 'self' ${MP}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
}
const PANEL_PATHS = ['/app', '/admin', '/vendas', '/dono', '/entregador', '/login', '/conta'];

const nextConfig: NextConfig = {
  transpilePackages: ['@delivery360/shared'],
  /**
   * Em hospedagem de um serviço só (ex.: link de teste no Render), a API roda no mesmo servidor
   * e o navegador fala com ela por /api, sem precisar de outro domínio nem de CORS.
   */
  poweredByHeader: false,
  /** Cabeçalhos básicos de segurança no site inteiro (ver SEGURANCA.md). */
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        // O site não abre dentro de outro site (evita golpe de "clique escondido").
        { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        // Só em HTTPS o navegador respeita; no computador local (http) é ignorado.
        { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
      ],
    },
    ...PANEL_PATHS.flatMap((p) => [p, `${p}/:path*`]).map((source) => ({
      source,
      headers: [
        { key: 'Content-Security-Policy', value: panelCsp() },
        // Pagamento do navegador desligado; câmera, localização e microfone só para o próprio site (mapa, motoboy, teste do robô por áudio).
        { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), payment=(), geolocation=(self)' },
      ],
    }))];
  },
  /** Endereços curtos dos apps (fáceis de digitar): app.restora360.com.br/motoboy e /dono. */
  async redirects() {
    return [
      { source: '/motoboy', destination: '/entregador/app', permanent: false },
      // O painel dos motoboys era uma aba de Entregas.
      { source: '/app/entregas', has: [{ type: 'query', key: 'aba', value: 'painel' }], destination: '/app/motoboy', permanent: false },
      { source: '/dono', destination: '/dono/app', permanent: false },
    ];
  },
  async rewrites() {
    const target = process.env.API_INTERNAL_URL;
    return target ? [{ source: '/api/:path*', destination: `${target}/:path*` }] : [];
  },
};

export default nextConfig;
