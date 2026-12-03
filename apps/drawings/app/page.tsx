import { pageIdentity, shaderArtEnabled } from '@plant/server';
import { canDraw } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { DrawingsSummary, type DrawingQuickAction } from './summary';
export const dynamic = 'force-dynamic';
export default async function Page() {
  const identity = await pageIdentity('/drawings');
  const actions: DrawingQuickAction[] = [];
  if (canDraw(identity, 'drawing.create')) {
    actions.push({
      label: 'Create Drawing',
      sub: 'Buat revisi drawing baru',
      href: '/drawings/new',
      icon: 'plus',
    });
  }
  if (canDraw(identity, 'request.create')) {
    actions.push({
      label: 'Drawing Request baru',
      sub: 'Ajukan permintaan gambar teknik',
      href: '/drawings/requests/new',
      icon: 'list',
    });
  }
  if (canDraw(identity, 'drawing.legacy_upload')) {
    actions.push({
      label: 'Upload Old Drawing',
      sub: 'Unggah arsip Legacy Ready',
      href: '/drawings/legacy',
      icon: 'upload',
    });
  }
  if (actions.length < 2 && canDraw(identity, 'tasks')) {
    actions.push({
      label: 'Tugas saya',
      sub: 'Tindak lanjuti revisi & request',
      href: '/drawings/tasks',
      icon: 'clock',
    });
  }
  if (actions.length < 3) {
    actions.push({
      label: 'Drawing Library',
      sub: 'Telusuri Final Drawing berlaku',
      href: '/drawings/library',
      icon: 'drawing',
    });
  }
  return (
    <Shell identity={identity} active="drawings" backdrop={shaderArtEnabled()}>
      <Heading
        eyebrow="DOCUMENT CONTROL / DRAWING DATABASE"
        title="Drawing Database"
        description="Final Drawing, revisi yang sedang diproses, dan tugas yang menunggu tindakan Anda."
      />
      {canDraw(identity, 'read') ? (
        <DrawingsSummary actions={actions.slice(0, 3)} />
      ) : (
        <p className="notice error" role="alert">
          Akses aplikasi belum diberikan.
        </p>
      )}
    </Shell>
  );
}
