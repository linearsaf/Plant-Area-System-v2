'use client';
import { useEffect, useState } from 'react';
import { DRAWING_TASKS_REFRESHED_EVENT, EmptyState, Icon, TableSkeleton } from '@plant/ui';
import type { TaskItem, TaskKind } from '@plant/contracts';
import { formatWib, getJson } from './client-api';
import { ToneBadge } from './status-badge';

const groups: { kind: TaskKind; title: string; hint: string }[] = [
  { kind: 'rejected', title: 'Perlu diperbaiki', hint: 'Revisi ditolak dan kembali kepada Anda.' },
  { kind: 'draft', title: 'Draft', hint: 'Lengkapi lalu kirim ke Draft Review.' },
  {
    kind: 'request_assignment',
    title: 'Request ditugaskan',
    hint: 'Terima atau tolak Drawing Request yang ditugaskan kepada Anda.',
  },
  {
    kind: 'waiting_check',
    title: 'Menunggu Draft Review',
    hint: 'Periksa standar drawing dan tentukan rencana persetujuan.',
  },
  {
    kind: 'request_review',
    title: 'Request menunggu review',
    hint: 'Tugaskan ke Drafter atau tolak dengan alasan.',
  },
  {
    kind: 'approval_l1',
    title: 'Technical Check',
    hint: 'Revisi yang ditugaskan untuk pemeriksaan teknis.',
  },
  { kind: 'approval_l2', title: 'Approval', hint: 'Revisi yang ditugaskan untuk pengesahan.' },
  {
    kind: 'inactive_approver',
    title: 'Pemeriksa / Approver tidak aktif',
    hint: 'Ubah penugasan agar revisi dapat dilanjutkan.',
  },
];

export function TaskList() {
  const [items, setItems] = useState<TaskItem[] | null>(null),
    [error, setError] = useState('');
  useEffect(() => {
    let request: AbortController | undefined;
    async function load() {
      request?.abort();
      const controller = new AbortController();
      request = controller;
      try {
        const { items } = await getJson<{ items: TaskItem[] }>('tasks', controller.signal);
        if (!controller.signal.aborted) {
          setItems(items);
          setError('');
        }
      } catch (error) {
        if (!controller.signal.aborted)
          setError(error instanceof Error ? error.message : 'Daftar tugas belum dapat dimuat.');
      }
    }
    window.addEventListener(DRAWING_TASKS_REFRESHED_EVENT, load);
    void load();
    return () => {
      window.removeEventListener(DRAWING_TASKS_REFRESHED_EVENT, load);
      request?.abort();
    };
  }, []);
  const errorNotice = error ? (
    <p className="notice error" role="alert">
      {items && 'Daftar tugas belum dapat diperbarui. '}
      {error}
    </p>
  ) : null;
  if (!items) return errorNotice ?? <TableSkeleton />;
  if (!items.length)
    return (
      <>
        {errorNotice}
        <section className="panel">
          <EmptyState
            icon="drawing"
            title="Tidak ada tugas"
            description="Revisi dan permintaan yang membutuhkan tindakan Anda akan muncul di sini."
          />
        </section>
      </>
    );
  return (
    <>
      {errorNotice}
      {groups.map((g) => {
        const list = items.filter((i) => i.kind === g.kind);
        if (!list.length) return null;
        return (
          <section className="panel" key={g.kind} aria-label={g.title}>
            <h2>
              {g.title} <span className="badge neutral">{list.length}</span>
            </h2>
            <p className="fine">{g.hint}</p>
            <ul className="task-list">
              {list.map((t) => (
                <li key={t.key}>
                  <a href={t.href}>
                    <span className="task-list-main">
                      <span className="revision-row">
                        <strong className="code-text">{t.number || 'Tanpa nomor'}</strong>
                        {t.revisionNo && <span>Rev {t.revisionNo}</span>}
                        {
                          // Perlu identitas status bila satu kelompok berisi beberapa jenis revisi.
                          (g.kind === 'rejected' || g.kind === 'inactive_approver') && (
                            <ToneBadge label={t.statusLabel} tone={t.tone} status={t.status} />
                          )
                        }
                      </span>
                      <span>{t.title || 'Nama drawing belum diisi'}</span>
                      <small className="muted">
                        {t.requestId ? 'Pemohon' : 'Drawn by'} {t.owner} · diperbarui {formatWib(t.updatedAt)}
                      </small>
                    </span>
                    <Icon name="chevron" />
                  </a>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}
