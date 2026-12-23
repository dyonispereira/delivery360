import type { Metadata } from 'next';

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params;
  return {
    title: 'Entregador · Restora360',
    manifest: `/entregador/${encodeURIComponent(token)}/manifest.webmanifest`,
    appleWebApp: { capable: true, title: 'Restora360 Motoboy' },
    icons: { icon: '/marca/icone.svg', apple: '/entregador/apple-touch-icon.png' },
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default function CourierLayout({ children }: { children: React.ReactNode }) {
  return children;
}
