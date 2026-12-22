import type { NextConfig } from 'next';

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
    }];
  },
  /** Endereços curtos dos apps (fáceis de digitar): app.restora360.com.br/motoboy e /dono. */
  async redirects() {
    return [
      { source: '/motoboy', destination: '/entregador/app', permanent: false },
      { source: '/dono', destination: '/dono/app', permanent: false },
    ];
  },
  async rewrites() {
    const target = process.env.API_INTERNAL_URL;
    return target ? [{ source: '/api/:path*', destination: `${target}/:path*` }] : [];
  },
};

export default nextConfig;
