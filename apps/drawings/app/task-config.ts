import type { DrawingsRole, TaskItem, TaskKind } from '@plant/contracts';

export type TaskRole = Exclude<DrawingsRole, 'viewer'>;

export type TaskGroupDef = {
  kind: TaskKind;
  title: string;
  hint: string;
  attention: boolean;
  showStatusBadge: boolean;
};

/** Urutan kelompok antrean: hambatan dan penolakan di atas pekerjaan rutin. */
export const taskGroups: TaskGroupDef[] = [
  {
    kind: 'inactive_approver',
    title: 'Engineer (Checker) / Approver tidak aktif',
    hint: 'Ubah penugasan agar revisi dapat dilanjutkan.',
    attention: true,
    showStatusBadge: true,
  },
  {
    kind: 'rejected',
    title: 'Perlu diperbaiki',
    hint: 'Revisi ditolak dan kembali kepada Anda.',
    attention: true,
    showStatusBadge: true,
  },
  {
    kind: 'approval_l2',
    title: 'Approval',
    hint: 'Revisi yang ditugaskan untuk pengesahan.',
    attention: false,
    showStatusBadge: false,
  },
  {
    kind: 'approval_l1',
    title: 'Technical Check',
    hint: 'Revisi yang ditugaskan untuk pemeriksaan teknis.',
    attention: false,
    showStatusBadge: false,
  },
  {
    kind: 'waiting_check',
    title: 'Menunggu Draft Review',
    hint: 'Periksa standar drawing dan tentukan rencana persetujuan.',
    attention: false,
    showStatusBadge: false,
  },
  {
    kind: 'request_review',
    title: 'Request menunggu review',
    hint: 'Tugaskan ke Drafter atau tolak dengan alasan.',
    attention: false,
    showStatusBadge: true,
  },
  {
    kind: 'request_assignment',
    title: 'Request ditugaskan',
    hint: 'Terima atau tolak Drawing Request yang ditugaskan kepada Anda.',
    attention: false,
    showStatusBadge: false,
  },
  {
    kind: 'draft',
    title: 'Draft',
    hint: 'Lengkapi lalu kirim ke Draft Review.',
    attention: false,
    showStatusBadge: false,
  },
];

export type TaskMetricTone = 'review' | 'rejected' | 'draft' | 'request';

export type TaskMetricCardDef =
  | {
      id: string;
      label: string;
      mode: 'filter';
      kinds: TaskKind[];
      tone: TaskMetricTone;
      attentionKinds?: TaskKind[];
    }
  | {
      id: string;
      label: string;
      mode: 'count';
      kinds: TaskKind[];
      tone: 'review';
    }
  | {
      id: 'completed';
      label: string;
      mode: 'completed';
    };

export type TaskLayout = 'two-col' | 'no-watch' | 'single';

export type TaskRoleView = {
  layout: TaskLayout;
  showWatch: boolean;
  cards: TaskMetricCardDef[];
};

const roleViews: Record<TaskRole, TaskRoleView> = {
  drafter: {
    layout: 'two-col',
    showWatch: true,
    cards: [
      { id: 'rejected', label: 'Perlu revisi', mode: 'filter', kinds: ['rejected'], tone: 'rejected' },
      { id: 'draft', label: 'Draft Anda', mode: 'filter', kinds: ['draft'], tone: 'draft' },
      {
        id: 'request_assignment',
        label: 'Request ditugaskan',
        mode: 'filter',
        kinds: ['request_assignment'],
        tone: 'request',
      },
      { id: 'completed', label: 'Selesai bulan ini', mode: 'completed' },
    ],
  },
  leader: {
    layout: 'no-watch',
    showWatch: false,
    cards: [
      {
        id: 'waiting_check',
        label: 'Menunggu Draft Review',
        mode: 'filter',
        kinds: ['waiting_check'],
        tone: 'review',
      },
      {
        id: 'request_review',
        label: 'Request menunggu review',
        mode: 'filter',
        kinds: ['request_review'],
        tone: 'request',
      },
      {
        id: 'inactive_approver',
        label: 'Penugasan tidak aktif',
        mode: 'filter',
        kinds: ['inactive_approver'],
        tone: 'rejected',
      },
      { id: 'completed', label: 'Selesai bulan ini', mode: 'completed' },
    ],
  },
  approver: {
    layout: 'single',
    showWatch: false,
    cards: [
      {
        id: 'approval_l1',
        label: 'Menunggu Technical Check',
        mode: 'count',
        kinds: ['approval_l1'],
        tone: 'review',
      },
      { id: 'completed', label: 'Selesai bulan ini', mode: 'completed' },
    ],
  },
  head: {
    layout: 'single',
    showWatch: false,
    cards: [
      {
        id: 'approval_l2',
        label: 'Menunggu Approval',
        mode: 'count',
        kinds: ['approval_l2'],
        tone: 'review',
      },
      { id: 'completed', label: 'Selesai bulan ini', mode: 'completed' },
    ],
  },
  admin: {
    layout: 'two-col',
    showWatch: true,
    cards: [
      {
        id: 'review',
        label: 'Review & approval',
        mode: 'filter',
        kinds: ['waiting_check', 'approval_l1', 'approval_l2'],
        tone: 'review',
      },
      {
        id: 'request_inactive',
        label: 'Request & penugasan nonaktif',
        mode: 'filter',
        kinds: ['request_review', 'inactive_approver'],
        tone: 'request',
        attentionKinds: ['inactive_approver'],
      },
      {
        id: 'own_drafts',
        label: 'Draft & revisi Anda',
        mode: 'filter',
        kinds: ['draft', 'rejected'],
        tone: 'draft',
        attentionKinds: ['rejected'],
      },
      { id: 'completed', label: 'Selesai bulan ini', mode: 'completed' },
    ],
  },
};

export function taskRoleView(role: TaskRole): TaskRoleView {
  return roleViews[role];
}

export function resolveCardTone(
  card: Exclude<TaskMetricCardDef, { mode: 'completed' }>,
  items: Pick<TaskItem, 'kind'>[] | undefined,
): TaskMetricTone | undefined {
  if (!items) return undefined;
  const count = items.filter((item) => card.kinds.includes(item.kind)).length;
  if (!count) return undefined;
  if (card.mode === 'filter' && card.attentionKinds?.some((kind) => items.some((item) => item.kind === kind)))
    return 'rejected';
  return card.tone;
}

export type TaskPageCopy = {
  description: string;
  emptyTitle: string;
  emptyDescription: string;
  emptyAction?: { label: string; href: string };
};

const copyByRole: Record<DrawingsRole, TaskPageCopy> = {
  viewer: {
    description:
      'Halaman Tugas saya hanya tersedia untuk role yang menangani draft, review, atau persetujuan drawing.',
    emptyTitle: 'Akses tidak tersedia',
    emptyDescription: 'Gunakan Ringkasan atau Drawing Library untuk melihat Released Drawing yang berlaku.',
  },
  drafter: {
    description: 'Draft, revisi yang perlu diperbaiki, dan Drawing Request yang ditugaskan kepada Anda.',
    emptyTitle: 'Tidak ada tugas',
    emptyDescription: 'Belum ada draft, revisi ditolak, atau Drawing Request yang menunggu tindakan Anda.',
    emptyAction: { label: 'Buat drawing', href: '/drawings/new' },
  },
  leader: {
    description: 'Draft Review, review Drawing Request, dan penugasan tidak aktif.',
    emptyTitle: 'Tidak ada tugas',
    emptyDescription:
      'Belum ada Draft Review, Drawing Request, atau penugasan tidak aktif yang menunggu tindakan Anda.',
    emptyAction: { label: 'Buka Drawing Library', href: '/drawings/library' },
  },
  approver: {
    description: 'Revisi yang ditugaskan kepada Anda untuk Technical Check.',
    emptyTitle: 'Tidak ada tugas Technical Check',
    emptyDescription: 'Belum ada revisi yang ditugaskan kepada Anda untuk pemeriksaan teknis.',
    emptyAction: { label: 'Buka Drawing Library', href: '/drawings/library' },
  },
  head: {
    description: 'Revisi yang ditugaskan kepada Anda untuk Approval.',
    emptyTitle: 'Tidak ada tugas Approval',
    emptyDescription: 'Belum ada revisi yang ditugaskan kepada Anda untuk pengesahan.',
    emptyAction: { label: 'Buka Drawing Library', href: '/drawings/library' },
  },
  admin: {
    description: 'Draft Review, Technical Check, Approval, review request, dan tugas pribadi Anda.',
    emptyTitle: 'Tidak ada tugas',
    emptyDescription: 'Belum ada revisi, Drawing Request, atau penugasan yang menunggu tindakan Anda.',
    emptyAction: { label: 'Buat drawing', href: '/drawings/new' },
  },
};

export function taskPageCopy(role: DrawingsRole | null): TaskPageCopy {
  return role ? copyByRole[role] : copyByRole.viewer;
}
