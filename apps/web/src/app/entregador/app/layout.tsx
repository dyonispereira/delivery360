import type { Metadata, Viewport } from 'next';

export const metadata: Metadata = {
  title: 'Restora360 Motoboy',
  manifest: '/entregador/app.webmanifest',
  appleWebApp: { capable: true, title: 'Restora360 Motoboy', statusBarStyle: 'black-translucent' },
  icons: { icon: '/marca/icone.svg', apple: '/entregador/apple-touch-icon.png' },
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export const viewport: Viewport = { themeColor: '#171515' };

export default function MotoboyAppLayout({ children }: { children: React.ReactNode }) {
  return children;
}
