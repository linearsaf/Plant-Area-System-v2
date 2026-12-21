import { pageIdentity } from '@plant/server';
import { workspaceNavigation } from '@plant/contracts';
import { Shell, PortalHub } from '@plant/ui';
import { redirect } from 'next/navigation';
export const dynamic = 'force-dynamic';
const wibDateFormatter = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  weekday: 'long',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
export default async function Portal() {
  // Resolve the home route before a loading boundary can stream the Portal shell.
  const identity = await pageIdentity('/');
  const { homeHref } = workspaceNavigation(identity);
  if (homeHref !== '/') redirect(new URL(homeHref, process.env.PUBLIC_ORIGIN).href);
  const dateLabel = wibDateFormatter.format(new Date());
  return (
    <Shell identity={identity} active="portal">
      <PortalHub identity={identity} dateLabel={dateLabel} />
    </Shell>
  );
}
