// Salinan lokal isian inspeksi (keputusan D-03): bila jaringan putus di ruang kompresor dan tab tertutup,
// isian yang belum sampai ke server bisa dipulihkan. Server tetap sumber kebenaran; salinan dihapus
// begitu server menyimpan, mengirim atau membuang draft.
import type { CasValues } from '@plant/contracts';

const PREFIX = 'cas-draft:';
const KEEP_MS = 14 * 86_400_000;

export type Backup = { values: CasValues; savedAt: number };
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

/** Satu salinan per pengguna, area dan tanggal: tablet bersama tidak menawarkan isian orang lain. */
export const backupKey = (userId: string, areaId: string, date: string) =>
  `${PREFIX}${userId}:${areaId}:${date}`;

export function writeBackup(store: Store, key: string, values: CasValues, now = Date.now()) {
  try {
    store.setItem(key, JSON.stringify({ values, savedAt: now } satisfies Backup));
  } catch {
    // Penyimpanan penuh atau diblokir (mode privat): salinan lokal hanya pengaman tambahan.
  }
}

export function readBackup(store: Store, key: string): Backup | null {
  try {
    const raw = store.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as Backup) : null;
    return parsed && typeof parsed.savedAt === 'number' && parsed.values ? parsed : null;
  } catch {
    return null;
  }
}

export const clearBackup = (store: Store, key: string) => {
  try {
    store.removeItem(key);
  } catch {
    // Lihat writeBackup.
  }
};

/**
 * Salinan layak ditawarkan bila lebih baru dari draft server (atau belum ada draft server) dan isinya
 * berbeda; salinan lama dari 14 hari dihapus dari penyimpanan.
 */
export function pendingBackup(
  store: Store,
  key: string,
  server: { values: CasValues | null; updatedAt: string | null },
  now = Date.now(),
): Backup | null {
  for (let i = store.length - 1; i >= 0; i--) {
    const k = store.key(i);
    if (k?.startsWith(PREFIX) && (readBackup(store, k)?.savedAt ?? 0) < now - KEEP_MS) clearBackup(store, k);
  }
  const backup = readBackup(store, key);
  if (!backup) return null;
  const newer = !server.updatedAt || backup.savedAt > new Date(server.updatedAt).getTime();
  const differs = JSON.stringify(backup.values) !== JSON.stringify(server.values);
  if (newer && differs) return backup;
  clearBackup(store, key);
  return null;
}
