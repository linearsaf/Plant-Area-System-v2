import type { Metadata } from 'next';
import localFont from 'next/font/local';
import { cookies } from 'next/headers';
import { Suspense, type ReactNode } from 'react';
import '@plant/ui/styles.css';
import {
  brandIcon,
  parseSidebarPreference,
  sidebarPreferenceKey,
  SidebarPreferenceProvider,
  SidebarScript,
  ShellSkeleton,
  TableSkeleton,
  ThemeProvider,
  ThemeScript,
} from '@plant/ui';
import { BagFilterFrame, BagFilterShell } from './bag-filter-frame';
import { bagShellIdentity } from './identity';

const inter = localFont({
  src: '../../../packages/ui/assets/fonts/InterVariable.woff2',
  variable: '--font-inter',
  display: 'swap',
  weight: '100 900',
});

export const metadata: Metadata = {
  title: 'Bag Filter | TQ-CMMS',
  description: 'TQ-CMMS · Maintenance Tuban',
  robots: { index: false, follow: false },
  icons: { icon: brandIcon('/bag-filter') },
};

async function Workspace({ children }: { children: ReactNode }) {
  const identity = await bagShellIdentity();
  if (!identity) return children;
  return (
    <BagFilterShell identity={identity}>
      <Suspense
        fallback={
          <div className="panel">
            <TableSkeleton />
          </div>
        }
      >
        {children}
      </Suspense>
    </BagFilterShell>
  );
}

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
          <SidebarPreferenceProvider value={sidebarPreference}>
            <BagFilterFrame>
              <Suspense fallback={<ShellSkeleton />}>
                <Workspace>{children}</Workspace>
              </Suspense>
            </BagFilterFrame>
          </SidebarPreferenceProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
