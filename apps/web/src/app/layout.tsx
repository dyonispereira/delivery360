import type { Metadata } from 'next';
import { SessionProvider } from '@/lib/session-context';
import { ThemeKeeper } from '@/components/theme';
import { THEME_BOOT } from '@/lib/theme-boot';
import './globals.css';

export const metadata: Metadata = {
  title: 'Restora360',
  description: 'Gestão completa para restaurantes e deliverys',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <body>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
        <ThemeKeeper />
        <SessionProvider>{children}</SessionProvider>
      </body>
    </html>
  );
}
