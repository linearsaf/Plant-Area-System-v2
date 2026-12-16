import type { Metadata } from 'next';
import localFont from 'next/font/local';
import { cookies } from 'next/headers';
import '@plant/ui/styles.css';
import './drawings.css';
import {
  brandIcon,
  parseSidebarPreference,
  sidebarPreferenceKey,
  SidebarPreferenceProvider,
  SidebarScript,
  ThemeProvider,
  ThemeScript,
} from '@plant/ui';

const inter = localFont({
  src: '../../../packages/ui/assets/fonts/InterVariable.woff2',
  variable: '--font-inter',
  display: 'swap',
  weight: '100 900',
});

export const metadata: Metadata = {
  title: {
    default: 'Drawing Control | TQ-CMMS',
    template: '%s | Drawing Control · TQ-CMMS',
  },
  description: 'TQ-CMMS · Maintenance Tuban',
  robots: { index: false, follow: false },
  icons: { icon: brandIcon('/drawings') },
};
export default async function Layout({ children }: { children: React.ReactNode }) {
  const sidebarPreference = parseSidebarPreference((await cookies()).get(sidebarPreferenceKey)?.value);
  return (
    <html
      lang="id"
      className={inter.variable}
      data-sidebar-preference={sidebarPreference}
      suppressHydrationWarning
    >
      <head>
        <ThemeScript />
        <SidebarScript />
      </head>
      <body>
        <ThemeProvider>
          <SidebarPreferenceProvider value={sidebarPreference}>{children}</SidebarPreferenceProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
