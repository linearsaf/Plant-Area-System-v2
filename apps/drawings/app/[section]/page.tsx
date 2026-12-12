import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { pageIdentity } from '@plant/server';
import {
  canDraw,
  canOpenDrawingsSection,
  canSeeWip,
  drawingsRole,
  drawingsSections,
  requestScopes,
} from '@plant/contracts';
import { Shell, Heading, EmptyState } from '@plant/ui';
import { listMasters, maxPdfBytes } from '@plant/drawings-core';
import { Library, type LibraryParams } from '../library';
import { DrawingForm } from '../drawing-form';
import { MastersManager } from '../masters-manager';
import { AuditList } from '../audit-list';
import { TaskList } from '../task-list';
import { RequestList } from '../requests-ui';
export const dynamic = 'force-dynamic';
const pages: Record<string, { title: string; description: string }> = {
  library: {
    title: 'Drawing Library',
    description:
      'Cari Released Drawing dan drawing yang sedang diproses berdasarkan nomor, judul atau HAC/SAC.',
  },
  tasks: {
    title: 'Tugas saya',
    description: 'Draft, Draft Review, Technical Check, dan Approval yang menunggu tindakan Anda.',
  },
  requests: {
    title: 'Drawing Request',
    description: 'Drawing Request beserta status review dan pengerjaannya.',
  },
  new: {
    title: 'Buat drawing',
    description: 'Buat drawing baru sebagai draft, lalu kirim ke Draft Review dari halaman detail.',
  },
  legacy: {
    title: 'Unggah Legacy',
    description:
      'Unggah drawing lama langsung sebagai Released Drawing berlabel Legacy Drawing, tanpa alur persetujuan digital.',
  },
  manage: { title: 'Pengelolaan', description: 'Kelola master Discipline Drawing Control.' },
  audit: {
    title: 'Audit',
    description: 'Telusuri perubahan drawing, revisi, file dan master beserta pencatatnya.',
  },
};
export async function generateMetadata({
  params,
}: {
  params: Promise<{ section: string }>;
}): Promise<Metadata> {
  const { section } = await params;
  return { title: pages[section]?.title ?? 'Drawing Control' };
}
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ section: string }>;
  searchParams: Promise<LibraryParams>;
}) {
  const { section } = await params;
  if (!drawingsSections.includes(section) || !pages[section]) notFound();
  const identity = await pageIdentity(`/drawings/${section}`);
  const page = pages[section];
  const allowed = canOpenDrawingsSection(identity, section);
  const showsWip = canSeeWip(identity, { ownerId: identity.id });
  const description =
    section === 'library' && !showsWip
      ? 'Cari Released Drawing yang berlaku berdasarkan nomor, judul atau HAC/SAC.'
      : page.description;
  const masters =
    allowed && ['library', 'new', 'legacy', 'manage'].includes(section) ? await listMasters() : null;
  const maxMb = maxPdfBytes() / 1024 / 1024;
  const actor = { id: identity.id, name: identity.name };
  return (
    <Shell identity={identity} active="drawings" activePath={`/drawings/${section}`}>
      <Heading eyebrow="Drawing Control" title={page.title} description={description}>
        {section === 'requests' && allowed && canDraw(identity, 'request.create') && (
          <a className="button primary request-create" href="/drawings/requests/new">
            Request baru
          </a>
        )}
        {section === 'library' && allowed && canOpenDrawingsSection(identity, 'new') && (
          <a className="button primary library-create-drawing" href="/drawings/new">
            Buat drawing
          </a>
        )}
      </Heading>
      {!allowed ? (
        <p className="notice error" role="alert">
          Anda tidak memiliki akses untuk halaman ini.
        </p>
      ) : section === 'library' && masters ? (
        <Library
          masters={masters}
          canSeeWip={canSeeWip(identity, { ownerId: identity.id })}
          isAdmin={drawingsRole(identity) === 'admin'}
          initial={await searchParams}
        />
      ) : (section === 'new' || section === 'legacy') && masters ? (
        <DrawingForm
          mode={section === 'new' ? 'create' : 'legacy'}
          masters={masters}
          maxMb={maxMb}
          actor={actor}
        />
      ) : section === 'manage' && masters ? (
        <MastersManager initial={masters} />
      ) : section === 'audit' ? (
        <AuditList />
      ) : section === 'tasks' ? (
        <TaskList />
      ) : section === 'requests' ? (
        <RequestList scopes={requestScopes(identity)} />
      ) : (
        <section className="panel">
          <EmptyState
            icon="drawing"
            title="Halaman sedang disiapkan"
            description="Fitur ini tersedia pada tahap implementasi berikutnya."
          />
        </section>
      )}
    </Shell>
  );
}
