import { pageIdentity, shaderArtEnabled } from '@plant/server';
import { Shell, PortalHub } from '@plant/ui';
export const dynamic = 'force-dynamic';
const wibDateFormatter = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  weekday: 'long',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
export default async function Portal() {
  const identity = await pageIdentity('/');
  const dateLabel = `${wibDateFormatter.format(new Date())} · WIB`;
  return (
    <Shell identity={identity} active="portal" backdrop={shaderArtEnabled()}>
      <PortalHub identity={identity} dateLabel={dateLabel} />
    </Shell>
  );
}
