import type { Metadata } from 'next';
import localFont from 'next/font/local';
import { SessionProvider } from '@/lib/session-context';
import './globals.css';

/** Archivo (licença OFL): peso e largura variáveis no mesmo arquivo. */
const archivo = localFont({
  src: './fonts/archivo.woff2',
  variable: '--font-archivo',
  weight: '100 900',
  display: 'swap',
  declarations: [{ prop: 'font-stretch', value: '62% 125%' }],
});

export const metadata: Metadata = {
  title: 'Restora360',
  description: 'Gestão completa para restaurantes e deliverys',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" className={archivo.variable}>
      <body>
        <SessionProvider>{children}</SessionProvider>
      </body>
    </html>
  );
}
