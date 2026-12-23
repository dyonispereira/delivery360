import type { Metadata, Viewport } from 'next';

export const metadata: Metadata = {
  title: 'Restora360 Dono',
  manifest: '/dono/app.webmanifest',
  appleWebApp: { capable: true, title: 'Restora360', statusBarStyle: 'black-translucent' },
  icons: { icon: '/marca/icone.svg', apple: '/dono/apple-touch-icon.png' },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: '#14110f', viewportFit: 'cover' };

export default function DonoAppLayout({ children }: { children: React.ReactNode }) {
  return children;
}
