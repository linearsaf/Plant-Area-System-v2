import type { Metadata } from 'next';
import { pageIdentity } from '@plant/server';
import { canDraw, canSeeWip } from '@plant/contracts';
import { Shell, Heading } from '@plant/ui';
import { DrawingsSummary, type DrawingQuickAction } from '../summary';
export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Ringkasan',
};
export default async function Page() {
  const identity = await pageIdentity('/drawings');
  const showsWip = canSeeWip(identity, { ownerId: identity.id });
  const actions: DrawingQuickAction[] = [];
  if (canDraw(identity, 'drawing.create')) {
    actions.push({
      label: 'Buat drawing',
      sub: 'Mulai drawing baru sebagai draft',
      href: '/drawings/new',
      icon: 'plus',
    });
  }
  if (canDraw(identity, 'request.create')) {
    actions.push({
      label: 'Drawing Request baru',
      sub: 'Ajukan drawing yang belum ada',
      href: '/drawings/requests/new',
      icon: 'list',
    });
  }
  if (canDraw(identity, 'drawing.legacy_upload')) {
    actions.push({
      label: 'Unggah Legacy',
      sub: 'Arsipkan drawing lama tanpa alur persetujuan digital',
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
      sub: 'Telusuri Released Drawing berlaku',
      href: '/drawings/library',
      icon: 'drawing',
    });
  }
  return (
    <Shell identity={identity} active="drawings">
      <Heading
        eyebrow="Engineering / Drawing Control"
        breadcrumbs={[{ label: 'Drawing Control' }]}
        title="Drawing Control"
        description={
          showsWip
            ? 'Released Drawing, revisi yang sedang diproses, dan tugas yang menunggu tindakan Anda.'
            : 'Telusuri Released Drawing yang berlaku dan ajukan Drawing Request baru.'
        }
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
