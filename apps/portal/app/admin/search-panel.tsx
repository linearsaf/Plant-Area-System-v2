'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, EmptyState, Input, Select, TableSkeleton, useConfirmation } from '@plant/ui';
import { formatDate } from '@plant/contracts';
import {
  ALL_SEARCH_INDEXES,
  INDEX_CODE_ATTRIBUTES,
  INDEX_LOCKED_FILTERABLE,
  INDEX_LOCKED_SORTABLE,
  SEARCH_INDEXES,
  type SearchIndexName,
  type SearchSettingsConfig,
  type SynonymEntry,
} from '@plant/search-core';
import {
  adminGet,
  adminPost,
  adminPut,
  type SearchSandboxResponse,
  type SearchStatusResponse,
} from './admin-helpers';

const INDEX_LABELS: Record<SearchIndexName, string> = {
  [SEARCH_INDEXES.materials]: 'Consumables · Master Material',
  [SEARCH_INDEXES.stockDocuments]: 'Consumables · Dokumen Stok',
  [SEARCH_INDEXES.drawings]: 'Drawing Control · Daftar Drawing',
  [SEARCH_INDEXES.drawingRequests]: 'Drawing Control · Drawing Request',
};

const FIELD_LABELS: Record<string, string> = {
  mmid: 'Kode SAP / MMID',
  commonName: 'Nama umum',
  aliases: 'Alias',
  description: 'Deskripsi',
  category: 'Kategori',
  rack: 'Lokasi rak',
  number: 'Nomor dokumen / drawing',
  wo: 'Work Order (WO)',
  hec: 'HAC / SAC utama',
  otherHacs: 'HAC / SAC lain',
  reservationNo: 'Nomor reservasi',
  costCenter: 'Cost Center',
  requesterName: 'Pemohon',
  actorName: 'Petugas pencatat',
  note: 'Catatan',
  title: 'Judul drawing',
  disciplineName: 'Nama discipline',
  ownerName: 'Drafter / Owner',
  purpose: 'Keperluan',
  drafterName: 'Drafter ditugaskan',
};

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function parseTokenCsv(value: string): string[] {
  return [
    ...new Set(
      value
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

function formatTokenCsv(list: readonly string[]): string {
  return list.join(', ');
}

export function SearchPanel({ onToast }: { onToast: (message: string) => void }) {
  const confirm = useConfirmation();
  const [status, setStatus] = useState<SearchStatusResponse | null>(null);
  const [draft, setDraft] = useState<SearchSettingsConfig | null>(null);
  const [savedSnapshot, setSavedSnapshot] = useState('');
  const [version, setVersion] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyAction, setBusyAction] = useState('');

  const [activeIndex, setActiveIndex] = useState<SearchIndexName>(SEARCH_INDEXES.materials);
  const [synonymScope, setSynonymScope] = useState<'materials' | 'drawings'>('materials');
  const [synonymFilter, setSynonymFilter] = useState('');
  const [newSynonymTerms, setNewSynonymTerms] = useState('');
  const [newSynonymBidirectional, setNewSynonymBidirectional] = useState(true);

  const [disableWordsText, setDisableWordsText] = useState('');
  const [stopWordsText, setStopWordsText] = useState('');
  const [separatorText, setSeparatorText] = useState('');
  const [nonSeparatorText, setNonSeparatorText] = useState('');
  const [dictionaryText, setDictionaryText] = useState('');

  const [sandboxIndex, setSandboxIndex] = useState<SearchIndexName>(SEARCH_INDEXES.materials);
  const [sandboxQuery, setSandboxQuery] = useState('');
  const [sandboxResult, setSandboxResult] = useState<SearchSandboxResponse | null>(null);
  const [sandboxError, setSandboxError] = useState('');

  const hydrateDraft = useCallback((res: SearchStatusResponse) => {
    setStatus(res);
    setDraft(res.settings.config);
    setSavedSnapshot(JSON.stringify(res.settings.config));
    setVersion(res.settings.version);
    setDisableWordsText(formatTokenCsv(res.settings.config.typoTolerance.disableOnWords));
    setStopWordsText(formatTokenCsv(res.settings.config.stopWords));
    setSeparatorText(formatTokenCsv(res.settings.config.separatorTokens));
    setNonSeparatorText(formatTokenCsv(res.settings.config.nonSeparatorTokens));
    setDictionaryText(formatTokenCsv(res.settings.config.dictionary));
  }, []);

  const loadStatus = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError('');
      try {
        const res = await adminGet<SearchStatusResponse>('search/status', signal);
        if (signal?.aborted) return;
        hydrateDraft(res);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setError(err instanceof Error ? err.message : 'Gagal memuat status pencarian.');
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [hydrateDraft],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadStatus(controller.signal);
    return () => controller.abort();
  }, [loadStatus]);

  const effectiveDraft = useMemo<SearchSettingsConfig | null>(() => {
    if (!draft) return null;
    return {
      ...draft,
      typoTolerance: {
        ...draft.typoTolerance,
        disableOnWords: parseTokenCsv(disableWordsText),
      },
      stopWords: parseTokenCsv(stopWordsText),
      separatorTokens: parseTokenCsv(separatorText),
      nonSeparatorTokens: parseTokenCsv(nonSeparatorText),
      dictionary: parseTokenCsv(dictionaryText),
    };
  }, [draft, disableWordsText, stopWordsText, separatorText, nonSeparatorText, dictionaryText]);

  const isDirty = useMemo(
    () => !!effectiveDraft && JSON.stringify(effectiveDraft) !== savedSnapshot,
    [effectiveDraft, savedSnapshot],
  );

  async function runReindex(target: 'all' | SearchIndexName) {
    if (busyAction) return;
    if (target === 'all') {
      const ok = await confirm(
        'Bangun ulang seluruh indeks Meilisearch dari data PostgreSQL? Pencarian tetap berjalan selama proses berlangsung.',
        {
          title: 'Reindex semua indeks?',
          confirmLabel: 'Mulai reindex',
        },
      );
      if (!ok) return;
    }

    setBusyAction(`reindex:${target}`);
    setError('');
    try {
      const res = await adminPost<{ counts: Record<string, number> }>('search/reindex', { target });
      const total = Object.values(res.counts).reduce((sum, n) => sum + n, 0);
      await loadStatus();
      onToast(`Reindex selesai: ${total.toLocaleString('id-ID')} dokumen diperbarui.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reindex gagal dijalankan.');
    } finally {
      setBusyAction('');
    }
  }

  async function runFlushOutbox() {
    if (busyAction) return;
    setBusyAction('flush');
    setError('');
    try {
      const res = await adminPost<{ flushed: { consumables: number; drawings: number } }>('search/flush', {});
      await loadStatus();
      onToast(`Antrean dikirim: ${res.flushed.consumables} Consumables, ${res.flushed.drawings} Drawings.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal mengirim antrean outbox.');
    } finally {
      setBusyAction('');
    }
  }

  async function saveSettings() {
    if (!effectiveDraft || busyAction) return;
    if (
      effectiveDraft.typoTolerance.minWordSizeForTypos.twoTypos <
      effectiveDraft.typoTolerance.minWordSizeForTypos.oneTypo
    ) {
      setError('Panjang kata untuk 2 typo wajib lebih besar atau sama dengan batas 1 typo.');
      return;
    }
    setBusyAction('save');
    setError('');
    try {
      const res = await adminPut<{
        config: SearchSettingsConfig;
        version: number;
        syncStatus: 'applied' | 'saved_only';
      }>('search/settings', {
        expectedVersion: version,
        config: effectiveDraft,
      });
      await loadStatus();
      onToast(
        res.syncStatus === 'applied'
          ? 'Pengaturan pencarian disimpan dan diterapkan ke Meilisearch.'
          : 'Pengaturan disimpan di database dan akan diterapkan saat Meilisearch aktif.',
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal menyimpan pengaturan pencarian.');
    } finally {
      setBusyAction('');
    }
  }

  async function resetDefaults() {
    if (busyAction) return;
    const ok = await confirm(
      'Pulihkan kebijakan typo, kamus sinonim, dan pengaturan Meilisearch ke nilai bawaan?',
      {
        title: 'Pulihkan pengaturan bawaan?',
        confirmLabel: 'Pulihkan bawaan',
        variant: 'danger',
      },
    );
    if (!ok) return;
    setBusyAction('reset');
    setError('');
    try {
      await adminPost('search/settings/reset', { expectedVersion: version });
      await loadStatus();
      onToast('Pengaturan pencarian dipulihkan ke bawaan.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal memulihkan pengaturan.');
    } finally {
      setBusyAction('');
    }
  }

  function addSynonymGroup() {
    if (!draft) return;
    const terms = parseTokenCsv(newSynonymTerms).map((t) => t.toLowerCase());
    if (terms.length < 2) {
      setError('Masukkan minimal 2 istilah yang dipisahkan koma untuk grup sinonim.');
      return;
    }
    const existing = draft.synonyms[synonymScope];
    if (existing.length >= 250) {
      setError('Maksimal 250 grup sinonim per cakupan indeks.');
      return;
    }
    const signature = (entry: SynonymEntry) =>
      `${entry.bidirectional ? 'bi' : 'one'}:${entry.terms.map((t) => t.toLowerCase()).join('|')}`;
    const candidate: SynonymEntry = { terms, bidirectional: newSynonymBidirectional };
    if (existing.some((e) => signature(e) === signature(candidate))) {
      setError('Grup sinonim tersebut sudah ada.');
      return;
    }
    setError('');
    setDraft({
      ...draft,
      synonyms: {
        ...draft.synonyms,
        [synonymScope]: [candidate, ...existing],
      },
    });
    setNewSynonymTerms('');
  }

  function removeSynonymGroup(index: number) {
    if (!draft) return;
    setDraft({
      ...draft,
      synonyms: {
        ...draft.synonyms,
        [synonymScope]: draft.synonyms[synonymScope].filter((_, i) => i !== index),
      },
    });
  }

  function toggleDisableOnAttribute(index: SearchIndexName, attr: string) {
    if (!draft) return;
    const current = draft.typoTolerance.disableOnAttributes[index];
    const next = current.includes(attr) ? current.filter((a) => a !== attr) : [...current, attr];
    setDraft({
      ...draft,
      typoTolerance: {
        ...draft.typoTolerance,
        disableOnAttributes: {
          ...draft.typoTolerance.disableOnAttributes,
          [index]: next,
        },
      },
    });
  }

  function moveSearchableAttribute(index: SearchIndexName, pos: number, delta: -1 | 1) {
    if (!draft) return;
    const list = [...draft.searchableAttributes[index]];
    const target = pos + delta;
    if (target < 0 || target >= list.length) return;
    [list[pos], list[target]] = [list[target], list[pos]];
    setDraft({
      ...draft,
      searchableAttributes: {
        ...draft.searchableAttributes,
        [index]: list,
      },
    });
  }

  async function runSandboxTest() {
    if (busyAction) return;
    const q = sandboxQuery.trim();
    if (!q) {
      setSandboxError('Masukkan kata kunci uji terlebih dahulu.');
      return;
    }
    setBusyAction('sandbox');
    setSandboxError('');
    try {
      const res = await adminPost<SearchSandboxResponse>('search/test', {
        index: sandboxIndex,
        q,
      });
      setSandboxResult(res);
    } catch (err) {
      setSandboxError(err instanceof Error ? err.message : 'Uji pencarian gagal.');
      setSandboxResult(null);
    } finally {
      setBusyAction('');
    }
  }

  if (loading && !status) {
    return (
      <section className="panel" aria-label="Pengaturan pencarian">
        <TableSkeleton rows={5} />
      </section>
    );
  }

  const engineLabel =
    status?.engineMode === 'active'
      ? 'Aktif (Meilisearch)'
      : status?.engineMode === 'disabled'
        ? 'Nonaktif (PostgreSQL)'
        : 'Fallback (PostgreSQL)';
  const engineTone =
    status?.engineMode === 'active' ? 'success' : status?.engineMode === 'disabled' ? 'neutral' : 'orange';
  const totalOutboxPending =
    status && status.outbox.consumables.pending >= 0 && status.outbox.drawings.pending >= 0
      ? status.outbox.consumables.pending + status.outbox.drawings.pending
      : null;

  const currentSynonyms = draft ? draft.synonyms[synonymScope] : [];
  const filteredSynonyms = currentSynonyms
    .map((entry, idx) => ({ entry, idx }))
    .filter(({ entry }) =>
      !synonymFilter.trim()
        ? true
        : entry.terms.some((t) => t.toLowerCase().includes(synonymFilter.trim().toLowerCase())),
    );

  return (
    <div className="admin-search-stack">
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}

      {/* 1. Status kesehatan, statistik indeks & aksi reindex */}
      <section className="panel" aria-label="Status indeks Meilisearch">
        <div className="section-title admin-panel-head">
          <div>
            <h2>Mesin pencari & indeks</h2>
            <small>
              {status?.settings.updatedAt
                ? `Konfigurasi v${version} · diperbarui ${formatDate(status.settings.updatedAt)} oleh ${status.settings.updatedByName ?? 'Admin'}`
                : 'Memakai konfigurasi bawaan'}
            </small>
          </div>
          <div className="admin-search-row-actions">
            <Button
              type="button"
              className="secondary small"
              busy={busyAction === 'flush'}
              disabled={!!busyAction || status?.engineMode !== 'active'}
              onClick={() => void runFlushOutbox()}
            >
              Kirim antrean outbox
            </Button>
            <Button
              type="button"
              className="primary small"
              busy={busyAction === 'reindex:all'}
              disabled={!!busyAction || status?.engineMode !== 'active'}
              onClick={() => void runReindex('all')}
            >
              Reindex semua indeks
            </Button>
          </div>
        </div>

        <div className="stats" role="group" aria-label="Ringkasan status pencarian">
          <div className="stat">
            <span>Status engine</span>
            <strong>
              <span className={`badge ${engineTone}`}>{engineLabel}</span>
            </strong>
            <small>
              {status?.meilisearch.version
                ? `Meilisearch v${status.meilisearch.version}`
                : 'Mode cadangan PG aktif'}
            </small>
          </div>
          <div className="stat">
            <span>Ukuran indeks LMDB</span>
            <strong>{formatBytes(status?.meilisearch.databaseSize ?? 0)}</strong>
            <small>
              {status?.meilisearch.activeTasks ?? 0} tugas berjalan · {status?.meilisearch.failedTasks ?? 0}{' '}
              gagal
            </small>
          </div>
          <div className="stat">
            <span>Antrean outbox</span>
            <strong>{totalOutboxPending === null ? '—' : totalOutboxPending.toLocaleString('id-ID')}</strong>
            <small>
              R22: {status?.outbox.consumables.pending ?? '—'} · Drawing:{' '}
              {status?.outbox.drawings.pending ?? '—'}
            </small>
          </div>
        </div>

        <div className="admin-app-list">
          {ALL_SEARCH_INDEXES.map((indexName) => {
            const info = status?.meilisearch.indexes[indexName];
            return (
              <div className="admin-search-row" key={indexName}>
                <div>
                  <strong>{INDEX_LABELS[indexName]}</strong>
                  <div className="admin-inline-meta">
                    <small className="admin-audit-code">{indexName}</small>
                    <small>· {(info?.numberOfDocuments ?? 0).toLocaleString('id-ID')} dokumen</small>
                    {info?.isIndexing && <span className="badge orange">Sedang mengindeks</span>}
                  </div>
                </div>
                <Button
                  type="button"
                  className="secondary small"
                  busy={busyAction === `reindex:${indexName}`}
                  disabled={!!busyAction || status?.engineMode !== 'active'}
                  onClick={() => void runReindex(indexName)}
                >
                  Reindex indeks ini
                </Button>
              </div>
            );
          })}
        </div>
      </section>

      {/* 2. Kebijakan typo tolerance */}
      {draft && (
        <section className="panel" aria-label="Kebijakan salah ketik">
          <div className="section-title admin-panel-head">
            <div>
              <h2>Kebijakan toleransi salah ketik</h2>
              <small>
                Jaga kecocokan kode dan angka tetap ketat, sementara nama atau deskripsi tetap toleran.
              </small>
            </div>
          </div>

          <div className="admin-search-grid">
            <label className="admin-toggle-row">
              <input
                type="checkbox"
                checked={draft.typoTolerance.enabled}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    typoTolerance: { ...draft.typoTolerance, enabled: e.target.checked },
                  })
                }
              />
              <span>
                <strong>Aktifkan toleransi typo deskriptif</strong>
                <small>Menemukan istilah meski ada 1–2 huruf salah ketik pada nama dan deskripsi.</small>
              </span>
            </label>

            <label className="admin-toggle-row">
              <input
                type="checkbox"
                checked={draft.typoTolerance.disableOnNumbers}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    typoTolerance: { ...draft.typoTolerance, disableOnNumbers: e.target.checked },
                  })
                }
              />
              <span>
                <strong>Ketat pada angka dan nomor (Disarankan)</strong>
                <small>Mencegah kode seperti 561 cocok ke 562 atau nomor MMID tertukar 1 digit.</small>
              </span>
            </label>
          </div>

          <div className="admin-search-grid" style={{ marginTop: 'var(--space-3)' }}>
            <div className="admin-field-block">
              <div className="admin-field-head">
                <label htmlFor="typo-one">Panjang minimum kata untuk 1 typo (3–10)</label>
              </div>
              <Input
                id="typo-one"
                type="number"
                min={3}
                max={10}
                value={draft.typoTolerance.minWordSizeForTypos.oneTypo}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    typoTolerance: {
                      ...draft.typoTolerance,
                      minWordSizeForTypos: {
                        ...draft.typoTolerance.minWordSizeForTypos,
                        oneTypo: Number(e.target.value) || 4,
                      },
                    },
                  })
                }
              />
            </div>

            <div className="admin-field-block">
              <div className="admin-field-head">
                <label htmlFor="typo-two">Panjang minimum kata untuk 2 typo (6–20)</label>
              </div>
              <Input
                id="typo-two"
                type="number"
                min={6}
                max={20}
                value={draft.typoTolerance.minWordSizeForTypos.twoTypos}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    typoTolerance: {
                      ...draft.typoTolerance,
                      minWordSizeForTypos: {
                        ...draft.typoTolerance.minWordSizeForTypos,
                        twoTypos: Number(e.target.value) || 8,
                      },
                    },
                  })
                }
              />
            </div>
          </div>

          <div className="admin-field-block" style={{ marginTop: 'var(--space-3)' }}>
            <div className="admin-field-head">
              <label htmlFor="typo-words">Kata yang wajib persis (dipisah koma)</label>
            </div>
            <Input
              id="typo-words"
              value={disableWordsText}
              placeholder="r22, hac, sac, cas, bf"
              onChange={(e) => setDisableWordsText(e.target.value)}
            />
          </div>

          <div className="admin-field-block" style={{ marginTop: 'var(--space-4)' }}>
            <div className="admin-field-head">
              <label htmlFor="typo-index-select">Nonaktifkan toleransi typo per field indeks</label>
              <Select
                id="typo-index-select"
                value={activeIndex}
                onChange={(e) => setActiveIndex(e.target.value as SearchIndexName)}
              >
                {ALL_SEARCH_INDEXES.map((idx) => (
                  <option key={idx} value={idx}>
                    {INDEX_LABELS[idx]}
                  </option>
                ))}
              </Select>
            </div>
            <div className="admin-search-checks">
              {draft.searchableAttributes[activeIndex].map((field) => {
                const checked = draft.typoTolerance.disableOnAttributes[activeIndex].includes(field);
                const recommended = INDEX_CODE_ATTRIBUTES[activeIndex].includes(field);
                return (
                  <label className="admin-check-tile" key={field}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleDisableOnAttribute(activeIndex, field)}
                    />
                    <span>
                      {FIELD_LABELS[field] ?? field}
                      {recommended ? ' (kode)' : ''}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {/* 3. Kamus sinonim */}
      {draft && (
        <section className="panel" aria-label="Kamus sinonim">
          <div className="section-title admin-panel-head">
            <div>
              <h2>Kamus sinonim</h2>
              <small>Padanan istilah lapangan ID–EN (maksimal 250 grup per indeks).</small>
            </div>
            <div className="admin-subtabs" role="group" aria-label="Cakupan kamus sinonim">
              <Button
                type="button"
                className={synonymScope === 'materials' ? 'primary small' : 'secondary small'}
                onClick={() => setSynonymScope('materials')}
              >
                Consumables ({draft.synonyms.materials.length})
              </Button>
              <Button
                type="button"
                className={synonymScope === 'drawings' ? 'primary small' : 'secondary small'}
                onClick={() => setSynonymScope('drawings')}
              >
                Drawings ({draft.synonyms.drawings.length})
              </Button>
            </div>
          </div>

          <div className="admin-synonym-form">
            <label>
              Istilah baru (dipisah koma, minimal 2)
              <Input
                value={newSynonymTerms}
                placeholder="Contoh: bearing, laher, laker"
                onChange={(e) => setNewSynonymTerms(e.target.value)}
              />
            </label>
            <label className="admin-check-tile">
              <input
                type="checkbox"
                checked={newSynonymBidirectional}
                onChange={(e) => setNewSynonymBidirectional(e.target.checked)}
              />
              <span>Dua arah</span>
            </label>
            <Button type="button" className="secondary" onClick={addSynonymGroup}>
              Tambah sinonim
            </Button>
          </div>

          <div className="admin-field-block" style={{ marginTop: 'var(--space-3)' }}>
            <Input
              type="search"
              aria-label="Filter kamus sinonim"
              placeholder="Saring istilah sinonim…"
              value={synonymFilter}
              onChange={(e) => setSynonymFilter(e.target.value)}
            />
          </div>

          <div className="admin-app-list">
            {filteredSynonyms.length === 0 ? (
              <EmptyState
                title="Belum ada sinonim cocok"
                description="Tambahkan grup sinonim baru atau ubah kata saring."
              />
            ) : (
              filteredSynonyms.map(({ entry, idx }) => (
                <div className="admin-search-row" key={`${synonymScope}-${idx}`}>
                  <div className="admin-inline-meta">
                    <strong>{entry.terms.join(entry.bidirectional ? ' ↔ ' : ' → ')}</strong>
                    <span className="badge neutral">{entry.bidirectional ? 'Dua arah' : 'Satu arah'}</span>
                  </div>
                  <Button type="button" className="ghost small" onClick={() => removeSynonymGroup(idx)}>
                    Hapus
                  </Button>
                </div>
              ))
            )}
          </div>
        </section>
      )}

      {/* 4. Pengaturan esensial rekomendasi */}
      {draft && (
        <section className="panel" aria-label="Pengaturan esensial mesin pencari">
          <div className="section-title admin-panel-head">
            <div>
              <h2>Pengaturan esensial Meilisearch</h2>
              <small>Prioritas field, tokenisasi kode pabrik, preset ranking, dan batas waktu kueri.</small>
            </div>
          </div>

          <div className="admin-field-block">
            <div className="admin-field-head">
              <label>Prioritas field pencarian — {INDEX_LABELS[activeIndex]}</label>
            </div>
            <div className="admin-app-list">
              {draft.searchableAttributes[activeIndex].map((field, pos, arr) => (
                <div className="admin-search-row" key={field}>
                  <span>
                    {pos + 1}. <strong>{FIELD_LABELS[field] ?? field}</strong>{' '}
                    <small className="admin-audit-code">({field})</small>
                  </span>
                  <div className="admin-search-row-actions">
                    <Button
                      type="button"
                      className="secondary small"
                      disabled={pos === 0}
                      aria-label={`Naikkan ${field}`}
                      onClick={() => moveSearchableAttribute(activeIndex, pos, -1)}
                    >
                      Naik
                    </Button>
                    <Button
                      type="button"
                      className="secondary small"
                      disabled={pos === arr.length - 1}
                      aria-label={`Turunkan ${field}`}
                      onClick={() => moveSearchableAttribute(activeIndex, pos, 1)}
                    >
                      Turun
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="admin-search-grid" style={{ marginTop: 'var(--space-4)' }}>
            <label className="admin-field-block">
              <span>Preset urutan relevansi (Ranking rules)</span>
              <Select
                value={draft.rankingPreset}
                onChange={(e) =>
                  setDraft({ ...draft, rankingPreset: e.target.value as 'standard' | 'exactness' })
                }
              >
                <option value="standard">Standar CMMS (words → typo → proximity → attribute)</option>
                <option value="exactness">Prioritas kecocokan persis (words → exactness → attribute)</option>
              </Select>
            </label>

            <label className="admin-field-block">
              <span>Presisi kedekatan kata (Proximity precision)</span>
              <Select
                value={draft.proximityPrecision}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    proximityPrecision: e.target.value as 'byWord' | 'byAttribute',
                  })
                }
              >
                <option value="byWord">Per kata (paling akurat — Disarankan)</option>
                <option value="byAttribute">Per atribut (lebih hemat RAM)</option>
              </Select>
            </label>

            <label className="admin-field-block">
              <span>Pencarian prefiks ketik-langsung</span>
              <Select
                value={draft.prefixSearch}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    prefixSearch: e.target.value as 'indexingTime' | 'disabled',
                  })
                }
              >
                <option value="indexingTime">Aktif saat indexing (Disarankan)</option>
                <option value="disabled">Nonaktif (hemat indeks)</option>
              </Select>
            </label>

            <label className="admin-field-block">
              <span>Batas pemrosesan Meilisearch (ms, 50–2000)</span>
              <Input
                type="number"
                min={50}
                max={2000}
                value={draft.searchCutoffMs}
                onChange={(e) => setDraft({ ...draft, searchCutoffMs: Number(e.target.value) || 250 })}
              />
            </label>

            <label className="admin-field-block">
              <span>Timeout koneksi ke fallback PG (ms, 200–3000)</span>
              <Input
                type="number"
                min={200}
                max={3000}
                value={draft.queryTimeoutMs}
                onChange={(e) => setDraft({ ...draft, queryTimeoutMs: Number(e.target.value) || 800 })}
              />
            </label>

            <label className="admin-field-block">
              <span>Maksimum total hasil per kueri (100–5000)</span>
              <Input
                type="number"
                min={100}
                max={5000}
                value={draft.maxTotalHits}
                onChange={(e) => setDraft({ ...draft, maxTotalHits: Number(e.target.value) || 1000 })}
              />
            </label>
          </div>

          <div className="admin-search-grid" style={{ marginTop: 'var(--space-3)' }}>
            <label className="admin-field-block">
              <span>Kata abai / Stop words (dipisah koma)</span>
              <Input value={stopWordsText} onChange={(e) => setStopWordsText(e.target.value)} />
            </label>
            <label className="admin-field-block">
              <span>Istilah gabungan / Dictionary (dipisah koma)</span>
              <Input value={dictionaryText} onChange={(e) => setDictionaryText(e.target.value)} />
            </label>
            <label className="admin-field-block">
              <span>Pemisah token kode / Separator tokens</span>
              <Input value={separatorText} onChange={(e) => setSeparatorText(e.target.value)} />
            </label>
            <label className="admin-field-block">
              <span>Bukan pemisah / Non-separator tokens</span>
              <Input value={nonSeparatorText} onChange={(e) => setNonSeparatorText(e.target.value)} />
            </label>
          </div>

          <div className="admin-credential-box" style={{ marginTop: 'var(--space-4)' }}>
            <div className="admin-credential-head">
              <strong>Atribut filter & urutan (dikunci kode untuk keamanan akses)</strong>
              <span className="badge neutral">Hanya baca</span>
            </div>
            <dl className="admin-credential-list">
              <div>
                <dt>Filterable ({activeIndex})</dt>
                <dd className="admin-audit-code">{INDEX_LOCKED_FILTERABLE[activeIndex].join(', ')}</dd>
              </div>
              <div>
                <dt>Sortable ({activeIndex})</dt>
                <dd className="admin-audit-code">{INDEX_LOCKED_SORTABLE[activeIndex].join(', ')}</dd>
              </div>
            </dl>
          </div>

          <div className="admin-card-actions" style={{ marginTop: 'var(--space-4)' }}>
            <Button
              type="button"
              className="secondary"
              disabled={!!busyAction}
              onClick={() => void resetDefaults()}
            >
              Pulihkan bawaan
            </Button>
            {isDirty && (
              <Button
                type="button"
                className="secondary"
                disabled={!!busyAction}
                onClick={() => status && hydrateDraft(status)}
              >
                Batalkan perubahan
              </Button>
            )}
            <Button
              type="button"
              className="primary"
              busy={busyAction === 'save'}
              disabled={!isDirty || !!busyAction}
              onClick={() => void saveSettings()}
            >
              Simpan pengaturan
            </Button>
          </div>
        </section>
      )}

      {/* 5. Sandbox uji pencarian langsung */}
      <section className="panel" aria-label="Uji pencarian langsung">
        <div className="section-title admin-panel-head">
          <div>
            <h2>Uji pencarian langsung</h2>
            <small>Verifikasi efek sinonim, aturan typo, dan ranking langsung dari Meilisearch.</small>
          </div>
        </div>

        <div className="admin-synonym-form">
          <label>
            Kata kunci uji
            <Input
              value={sandboxQuery}
              placeholder="Contoh: bering, laher, atau 561-BF1"
              onChange={(e) => setSandboxQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void runSandboxTest();
                }
              }}
            />
          </label>
          <label>
            Indeks
            <Select value={sandboxIndex} onChange={(e) => setSandboxIndex(e.target.value as SearchIndexName)}>
              {ALL_SEARCH_INDEXES.map((idx) => (
                <option key={idx} value={idx}>
                  {INDEX_LABELS[idx]}
                </option>
              ))}
            </Select>
          </label>
          <Button
            type="button"
            className="primary"
            busy={busyAction === 'sandbox'}
            disabled={!!busyAction || status?.engineMode !== 'active'}
            onClick={() => void runSandboxTest()}
          >
            Uji pencarian
          </Button>
        </div>

        {sandboxError && (
          <p className="notice error" role="alert" style={{ marginTop: 'var(--space-3)' }}>
            {sandboxError}
          </p>
        )}

        {sandboxResult && (
          <div className="admin-search-hits">
            <small>
              {sandboxResult.estimatedTotalHits.toLocaleString('id-ID')} perkiraan hasil ·{' '}
              {sandboxResult.processingTimeMs} ms
            </small>
            {sandboxResult.hits.length === 0 ? (
              <EmptyState title="Tidak ada hasil" description="Coba istilah atau indeks lain." />
            ) : (
              sandboxResult.hits.map((hit, idx) => (
                <div className="admin-search-hit" key={String(hit.id ?? idx)}>
                  <strong>{String(hit.mmid ?? hit.number ?? hit.id ?? idx)}</strong>{' '}
                  <span>{String(hit.commonName ?? hit.title ?? hit.description ?? hit.hac ?? '')}</span>
                </div>
              ))
            )}
          </div>
        )}
      </section>
    </div>
  );
}
