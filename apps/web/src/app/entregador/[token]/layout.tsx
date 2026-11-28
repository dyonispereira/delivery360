import type { Metadata } from 'next';

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params;
  return {
    title: 'Entregador · Delivery360',
    manifest: `/entregador/${encodeURIComponent(token)}/manifest.webmanifest`,
    appleWebApp: { capable: true, title: 'Delivery360 Entregas' },
    icons: { apple: '/entregador/icon-192.png' },
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

export default function CourierLayout({ children }: { children: React.ReactNode }) {
  return children;
}
