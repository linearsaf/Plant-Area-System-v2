'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  EmptyState,
  Icon,
  Input,
  Overlay,
  TableSkeleton,
  Textarea,
  YoloBulkBar,
  YoloConfirmDialog,
  useDebouncedValue,
  useYoloMode,
  yoloFetch,
} from '@plant/ui';
import {
  requiresTypedYoloConfirmation,
  type YoloColumnMeta,
  type YoloDatabaseId,
  type YoloRowKey,
  type YoloTableMeta,
  type YoloTablePage,
  type YoloUtilityMeta,
  type YoloUtilityResult,
} from '@plant/contracts';

const DATABASES: readonly { id: YoloDatabaseId; label: string; dbName: string; base: string }[] = [
  { id: 'auth', label: 'Auth & Portal', dbName: 'plant_auth', base: '/api/admin/yolo' },
  { id: 'consumables', label: 'Consumable Room', dbName: 'plant_consumables', base: '/consumables/api/yolo' },
  { id: 'drawings', label: 'Drawing Database', dbName: 'plant_drawings', base: '/drawings/api/yolo' },
  { id: 'bag-filter', label: 'Bag Filter', dbName: 'plant_bag_filter', base: '/bag-filter/api/yolo' },
];

function rowKeyOf(table: YoloTableMeta, row: Record<string, unknown>): YoloRowKey {
  const key: YoloRowKey = {};
  for (const pk of table.primaryKey) {
    const val = row[pk];
    key[pk] = typeof val === 'number' ? val : String(val ?? '');
  }
  return key;
}

function rowKeyId(table: YoloTableMeta, row: Record<string, unknown>): string {
  return JSON.stringify(table.primaryKey.map((pk) => row[pk]));
}

function formatCell(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

function toInputDraft(
  col: YoloColumnMeta,
  val: unknown,
): { isNull: boolean; value: string; boolVal: boolean } {
  if (val === null || val === undefined) return { isNull: true, value: '', boolVal: false };
  if (col.type === 'boolean') return { isNull: false, value: val ? 'true' : 'false', boolVal: Boolean(val) };
  if (typeof val === 'object') return { isNull: false, value: JSON.stringify(val, null, 2), boolVal: false };
  return { isNull: false, value: String(val), boolVal: false };
}

export function YoloWorkbench({ onToast }: { onToast: (msg: string) => void }) {
  const yolo = useYoloMode();
  const [dbId, setDbId] = useState<YoloDatabaseId>('auth');
  const [subMode, setSubMode] = useState<'tables' | 'utilities'>('tables');

  const [tables, setTables] = useState<YoloTableMeta[]>([]);
  const [selectedTable, setSelectedTable] = useState('');
  const [tablesLoading, setTablesLoading] = useState(false);

  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 200);
  const [page, setPage] = useState(1);
  const [tablePage, setTablePage] = useState<YoloTablePage | null>(null);
  const [rowsLoading, setRowsLoading] = useState(false);
  const [error, setError] = useState('');

  const [selectedKeys, setSelectedKeys] = useState<Map<string, YoloRowKey>>(new Map());
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const [editingRow, setEditingRow] = useState<Record<string, unknown> | null>(null);
  const [editDraft, setEditDraft] = useState<
    Record<string, { isNull: boolean; value: string; boolVal: boolean }>
  >({});
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState('');

  const [utilities, setUtilities] = useState<YoloUtilityMeta[]>([]);
  const [utilLoading, setUtilLoading] = useState(false);
  const [pendingUtil, setPendingUtil] = useState<YoloUtilityMeta | null>(null);
  const [utilBusy, setUtilBusy] = useState(false);
  const [utilError, setUtilError] = useState('');
  const [utilResult, setUtilResult] = useState<YoloUtilityResult | null>(null);

  const currentDb = useMemo(() => DATABASES.find((d) => d.id === dbId)!, [dbId]);

  const loadTables = useCallback(
    async (signal?: AbortSignal) => {
      if (!yolo.active) return;
      setTablesLoading(true);
      setError('');
      try {
        const res = await yoloFetch<{ tables: YoloTableMeta[] }>(`${currentDb.base}/tables`, { signal });
        if (signal?.aborted) return;
        setTables(res.tables);
        setSelectedTable((prev) =>
          res.tables.some((t) => t.name === prev) ? prev : (res.tables[0]?.name ?? ''),
        );
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setError((e as Error).message);
      } finally {
        if (!signal?.aborted) setTablesLoading(false);
      }
    },
    [currentDb.base, yolo.active],
  );

  const loadUtilities = useCallback(
    async (signal?: AbortSignal) => {
      if (!yolo.active) return;
      setUtilLoading(true);
      try {
        const res = await yoloFetch<{ utilities: YoloUtilityMeta[] }>(`${currentDb.base}/utilities`, {
          signal,
        });
        if (!signal?.aborted) setUtilities(res.utilities);
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setError((e as Error).message);
      } finally {
        if (!signal?.aborted) setUtilLoading(false);
      }
    },
    [currentDb.base, yolo.active],
  );

  const loadRows = useCallback(
    async (signal?: AbortSignal) => {
      if (!yolo.active || !selectedTable || subMode !== 'tables') return;
      setRowsLoading(true);
      setError('');
      try {
        const p = new URLSearchParams({
          page: String(page),
          pageSize: '25',
        });
        if (debouncedSearch.trim()) p.set('q', debouncedSearch.trim());
        const res = await yoloFetch<YoloTablePage>(
          `${currentDb.base}/tables/${encodeURIComponent(selectedTable)}/rows?${p}`,
          { signal },
        );
        if (signal?.aborted) return;
        setTablePage(res);
        setSelectedKeys(new Map());
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setError((e as Error).message);
      } finally {
        if (!signal?.aborted) setRowsLoading(false);
      }
    },
    [currentDb.base, debouncedSearch, page, selectedTable, subMode, yolo.active],
  );

  useEffect(() => {
    setSelectedTable('');
    setTablePage(null);
    setSelectedKeys(new Map());
    setSearch('');
    setPage(1);
    setUtilResult(null);
    const c = new AbortController();
    void loadTables(c.signal);
    void loadUtilities(c.signal);
    return () => c.abort();
  }, [loadTables, loadUtilities]);

  useEffect(() => {
    setPage(1);
  }, [selectedTable, debouncedSearch]);

  useEffect(() => {
    const c = new AbortController();
    void loadRows(c.signal);
    return () => c.abort();
  }, [loadRows]);

  if (!yolo.active) {
    return (
      <section className="panel yolo-workbench" aria-label="YOLO Workbench">
        <div className="yolo-wb-head">
          <div>
            <h2>YOLO Workbench</h2>
            <p className="fine muted" style={{ margin: '4px 0 0' }}>
              Kelola langsung baris tabel pada 4 database terisolasi serta jalankan utilitas maintenance tanpa
              klien SQL eksternal.
            </p>
            <div className="yolo-db-pills">
              {DATABASES.map((d) => (
                <span key={d.id} className="yolo-db-chip code-text">
                  {d.dbName}
                </span>
              ))}
            </div>
          </div>
        </div>
        <div className="yolo-activation-card">
          <div className="yolo-activation-info">
            <span className="yolo-activation-icon" aria-hidden="true">
              <Icon name="bolt" />
            </span>
            <div>
              <strong>YOLO-MODE belum diaktifkan pada sesi tab ini</strong>
              <p className="fine muted">
                Aktifkan untuk memunculkan Table Browser, Utilitas Cepat, dan aksi hapus/edit paksa pada sesi
                tab browser ini.
              </p>
            </div>
          </div>
          <Button type="button" className="danger small yolo-accent-btn" onClick={() => yolo.setActive(true)}>
            <Icon name="bolt" />
            Aktifkan YOLO-MODE
          </Button>
        </div>
      </section>
    );
  }

  const openEditor = (row: Record<string, unknown>) => {
    if (!tablePage) return;
    const draft: Record<string, { isNull: boolean; value: string; boolVal: boolean }> = {};
    for (const col of tablePage.table.columns) {
      draft[col.name] = toInputDraft(col, row[col.name]);
    }
    setEditingRow(row);
    setEditDraft(draft);
    setEditError('');
  };

  async function saveRowEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!tablePage || !editingRow) return;
    const patch: Record<string, unknown> = {};
    for (const col of tablePage.table.columns) {
      if (col.primaryKey || col.readOnly || col.masked || col.generated) continue;
      const orig = toInputDraft(col, editingRow[col.name]);
      const cur = editDraft[col.name];
      if (!cur) continue;
      if (col.type === 'boolean') {
        if (cur.isNull !== orig.isNull || cur.boolVal !== orig.boolVal) {
          patch[col.name] = cur.isNull ? null : cur.boolVal;
        }
      } else if (cur.isNull !== orig.isNull || cur.value !== orig.value) {
        if (cur.isNull) patch[col.name] = null;
        else if (col.type === 'number') patch[col.name] = Number(cur.value);
        else patch[col.name] = cur.value;
      }
    }
    if (Object.keys(patch).length === 0) {
      setEditError('Belum ada kolom yang diubah.');
      return;
    }
    setEditBusy(true);
    setEditError('');
    try {
      await yoloFetch(`${currentDb.base}/tables/${encodeURIComponent(tablePage.table.name)}/update`, {
        method: 'POST',
        body: JSON.stringify({ key: rowKeyOf(tablePage.table, editingRow), patch }),
      });
      setEditingRow(null);
      onToast(`Baris pada ${tablePage.table.name} diperbarui.`);
      await loadRows();
    } catch (err) {
      setEditError((err as Error).message);
    } finally {
      setEditBusy(false);
    }
  }

  async function executeBulkDelete() {
    if (!tablePage || selectedKeys.size === 0) return;
    setDeleteBusy(true);
    setDeleteError('');
    try {
      const res = await yoloFetch<{ deletedCount: number }>(
        `${currentDb.base}/tables/${encodeURIComponent(tablePage.table.name)}/delete`,
        {
          method: 'POST',
          body: JSON.stringify({ keys: Array.from(selectedKeys.values()) }),
        },
      );
      setDeleteDialogOpen(false);
      setSelectedKeys(new Map());
      onToast(`${res.deletedCount} baris dihapus dari ${tablePage.table.name}.`);
      await Promise.all([loadTables(), loadRows()]);
    } catch (err) {
      setDeleteError((err as Error).message);
    } finally {
      setDeleteBusy(false);
    }
  }

  async function runUtility(util: YoloUtilityMeta) {
    setUtilBusy(true);
    setUtilError('');
    try {
      const res = await yoloFetch<YoloUtilityResult>(
        `${currentDb.base}/utilities/${encodeURIComponent(util.id)}`,
        {
          method: 'POST',
          body: JSON.stringify({}),
        },
      );
      setPendingUtil(null);
      setUtilResult(res);
      onToast(res.summary);
      await loadTables();
    } catch (err) {
      setUtilError((err as Error).message);
    } finally {
      setUtilBusy(false);
    }
  }

  const activeTableMeta = tables.find((t) => t.name === selectedTable) ?? tablePage?.table ?? null;
  const totalPages = tablePage ? Math.max(1, Math.ceil(tablePage.total / tablePage.pageSize)) : 1;
  const rangeStart = tablePage && tablePage.total > 0 ? (tablePage.page - 1) * tablePage.pageSize + 1 : 0;
  const rangeEnd =
    tablePage && tablePage.total > 0 ? Math.min(tablePage.total, rangeStart + tablePage.rows.length - 1) : 0;

  return (
    <section className="panel yolo-workbench" aria-label="YOLO Workbench">
      <div className="yolo-wb-head">
        <div>
          <h2>YOLO Workbench</h2>
          <small className="yolo-wb-subtitle">
            <span>Database aktif:</span>
            <span className="yolo-db-chip code-text">{currentDb.dbName}</span>
            <span>· Perubahan langsung ke database terfederasi.</span>
          </small>
        </div>
        <div className="yolo-mode-switch" role="group" aria-label="Mode Workbench">
          <button
            type="button"
            className={subMode === 'tables' ? 'yolo-mode-btn is-active' : 'yolo-mode-btn'}
            aria-pressed={subMode === 'tables'}
            onClick={() => setSubMode('tables')}
          >
            <Icon name="database" />
            <span>Table Browser</span>
          </button>
          <button
            type="button"
            className={subMode === 'utilities' ? 'yolo-mode-btn is-active' : 'yolo-mode-btn'}
            aria-pressed={subMode === 'utilities'}
            onClick={() => setSubMode('utilities')}
          >
            <Icon name="bolt" />
            <span>Utilitas Cepat ({utilities.length})</span>
          </button>
        </div>
      </div>

      <div className="yolo-db-tabs" role="tablist" aria-label="Pilih database">
        {DATABASES.map((d) => (
          <button
            key={d.id}
            type="button"
            role="tab"
            aria-selected={dbId === d.id}
            className={dbId === d.id ? 'yolo-db-tab is-active' : 'yolo-db-tab'}
            onClick={() => setDbId(d.id)}
          >
            <span>{d.label}</span>
            <small className="code-text">{d.dbName}</small>
          </button>
        ))}
      </div>

      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}

      {subMode === 'tables' ? (
        <div className="yolo-workbench-layout">
          <aside className="yolo-table-rail" aria-label="Daftar tabel">
            <div className="yolo-table-rail-head">
              <span>Daftar tabel</span>
              <span className="badge neutral">{tables.length}</span>
            </div>
            <div className="yolo-table-list">
              {tablesLoading && !tables.length ? (
                <TableSkeleton rows={5} />
              ) : (
                tables.map((t) => (
                  <button
                    key={t.name}
                    type="button"
                    className={`yolo-table-item${selectedTable === t.name ? ' is-active' : ''}`}
                    onClick={() => setSelectedTable(t.name)}
                  >
                    <span className="yolo-table-meta">
                      <span className="yolo-table-name code-text">{t.name}</span>
                      <small>{t.rowCount.toLocaleString('id-ID')} baris</small>
                    </span>
                    {t.readOnly ? (
                      <span className="badge neutral">Read-only</span>
                    ) : t.isAudit ? (
                      <span className="badge orange">Audit</span>
                    ) : null}
                  </button>
                ))
              )}
            </div>
          </aside>

          <div className="yolo-table-pane">
            {activeTableMeta && (
              <div className="yolo-pane-toolbar">
                <div className="yolo-pane-head">
                  <div className="yolo-pane-title-group">
                    <code className="yolo-pane-title code-text">{activeTableMeta.name}</code>
                    {activeTableMeta.readOnly ? (
                      <span className="badge neutral">Read-only</span>
                    ) : activeTableMeta.isAudit ? (
                      <span className="badge orange">Audit</span>
                    ) : (
                      <span className="badge">Editable</span>
                    )}
                  </div>
                  <small className="muted">
                    {activeTableMeta.label}
                    {tablePage ? ` · ${tablePage.total.toLocaleString('id-ID')} baris` : ''}
                  </small>
                </div>
                <div className="yolo-search-row">
                  <Input
                    type="search"
                    aria-label={`Cari di ${activeTableMeta.name}`}
                    value={search}
                    maxLength={200}
                    placeholder={`Cari di ${activeTableMeta.name}…`}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  <Button
                    type="button"
                    className="secondary yolo-reload-btn"
                    busy={rowsLoading}
                    onClick={() => void loadRows()}
                  >
                    <Icon name="rotate" />
                    Muat ulang
                  </Button>
                </div>
              </div>
            )}

            {tablePage && !tablePage.table.readOnly && (
              <YoloBulkBar
                selectedCount={selectedKeys.size}
                totalVisible={tablePage.rows.length}
                onSelectAll={() => {
                  const next = new Map<string, YoloRowKey>();
                  for (const r of tablePage.rows) {
                    next.set(rowKeyId(tablePage.table, r), rowKeyOf(tablePage.table, r));
                  }
                  setSelectedKeys(next);
                }}
                onClear={() => setSelectedKeys(new Map())}
                onDelete={() => {
                  setDeleteError('');
                  setDeleteDialogOpen(true);
                }}
              />
            )}

            {rowsLoading && !tablePage ? (
              <TableSkeleton rows={6} />
            ) : !tablePage || tablePage.rows.length === 0 ? (
              <EmptyState
                title="Tidak ada baris"
                description="Tabel kosong atau tidak ada yang cocok dengan pencarian."
              />
            ) : (
              <>
                <div className="yolo-table-scroll">
                  <table className="yolo-raw-table">
                    <thead>
                      <tr>
                        {!tablePage.table.readOnly && <th scope="col">Pilih</th>}
                        {!tablePage.table.readOnly && <th scope="col">Aksi</th>}
                        {tablePage.table.columns.map((c) => (
                          <th key={c.name} scope="col" title={c.type}>
                            <span className="code-text">{c.name}</span>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {tablePage.rows.map((row) => {
                        const rId = rowKeyId(tablePage.table, row);
                        const checked = selectedKeys.has(rId);
                        return (
                          <tr key={rId} className={checked ? 'is-selected' : undefined}>
                            {!tablePage.table.readOnly && (
                              <td>
                                <input
                                  type="checkbox"
                                  className="yolo-row-checkbox"
                                  aria-label={`Pilih baris ${rId}`}
                                  checked={checked}
                                  onChange={(e) => {
                                    const next = new Map(selectedKeys);
                                    if (e.target.checked) next.set(rId, rowKeyOf(tablePage.table, row));
                                    else next.delete(rId);
                                    setSelectedKeys(next);
                                  }}
                                />
                              </td>
                            )}
                            {!tablePage.table.readOnly && (
                              <td>
                                <div className="yolo-cell-actions">
                                  <button
                                    type="button"
                                    className="ghost small yolo-row-edit-btn"
                                    onClick={() => openEditor(row)}
                                  >
                                    <Icon name="edit" />
                                    Edit
                                  </button>
                                </div>
                              </td>
                            )}
                            {tablePage.table.columns.map((c) => {
                              const formatted = formatCell(row[c.name]);
                              const isNull = row[c.name] === null || row[c.name] === undefined;
                              return (
                                <td key={c.name} title={formatted}>
                                  <span className={isNull ? 'yolo-null-pill' : 'code-text'}>{formatted}</span>
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="yolo-pagination">
                  <small className="muted code-text">
                    Menampilkan {rangeStart.toLocaleString('id-ID')}–{rangeEnd.toLocaleString('id-ID')} dari{' '}
                    {tablePage.total.toLocaleString('id-ID')} baris · Hal. {tablePage.page}/{totalPages}
                  </small>
                  <div className="yolo-pagination-actions">
                    <Button
                      type="button"
                      className="secondary small"
                      disabled={page <= 1 || rowsLoading}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      Sebelumnya
                    </Button>
                    <Button
                      type="button"
                      className="secondary small"
                      disabled={page >= totalPages || rowsLoading}
                      onClick={() => setPage((p) => p + 1)}
                    >
                      Berikutnya
                    </Button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="yolo-utilities-pane">
          {utilLoading && !utilities.length ? (
            <TableSkeleton rows={3} />
          ) : (
            <div className="yolo-utility-grid">
              {utilities.map((u) => (
                <div key={u.id} className="yolo-utility-card">
                  <div className="yolo-utility-head">
                    <strong>{u.label}</strong>
                    {u.destructive && <span className="badge orange">Destruktif</span>}
                  </div>
                  <p className="fine muted">{u.description}</p>
                  <div className="yolo-utility-foot">
                    <Button
                      type="button"
                      className={u.destructive ? 'danger small yolo-accent-btn' : 'secondary small'}
                      busy={utilBusy && pendingUtil?.id === u.id}
                      onClick={() => {
                        setUtilError('');
                        if (u.destructive) setPendingUtil(u);
                        else void runUtility(u);
                      }}
                    >
                      <Icon name="bolt" />
                      Jalankan
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {utilResult && (
            <div className="yolo-impact-box">
              <strong>{utilResult.summary}</strong>
              {utilResult.details && (
                <pre className="code-text yolo-utility-output">
                  {JSON.stringify(utilResult.details, null, 2)}
                </pre>
              )}
            </div>
          )}
        </div>
      )}

      <Overlay
        open={!!editingRow && !!tablePage}
        onClose={() => !editBusy && setEditingRow(null)}
        title={`Edit baris ${tablePage?.table.name ?? ''}`}
        kind="sheet"
        placement="right"
      >
        {editingRow && tablePage && (
          <form onSubmit={(e) => void saveRowEdit(e)} className="form-stack">
            {editError && (
              <p className="notice error" role="alert">
                {editError}
              </p>
            )}
            <div className="yolo-editor-fields">
              {tablePage.table.columns.map((col) => {
                const locked = Boolean(col.primaryKey || col.readOnly || col.masked || col.generated);
                const state = editDraft[col.name] ?? { isNull: false, value: '', boolVal: false };
                return (
                  <div key={col.name} className="yolo-editor-field">
                    <div className="yolo-editor-field-head">
                      <label htmlFor={`yolo-col-${col.name}`}>
                        <span className="code-text">{col.name}</span>{' '}
                        <small className="muted">({col.type})</small>
                      </label>
                      {!locked && col.nullable && (
                        <label className="yolo-null-toggle">
                          <input
                            type="checkbox"
                            checked={state.isNull}
                            onChange={(e) =>
                              setEditDraft((prev) => ({
                                ...prev,
                                [col.name]: { ...state, isNull: e.target.checked },
                              }))
                            }
                          />
                          NULL
                        </label>
                      )}
                    </div>

                    {locked ? (
                      <div className="read-only code-text" style={{ fontSize: 12, padding: '6px 10px' }}>
                        {state.isNull ? 'NULL' : state.value}
                      </div>
                    ) : col.type === 'boolean' ? (
                      <label className="admin-toggle-row">
                        <input
                          id={`yolo-col-${col.name}`}
                          type="checkbox"
                          disabled={state.isNull}
                          checked={state.boolVal}
                          onChange={(e) =>
                            setEditDraft((prev) => ({
                              ...prev,
                              [col.name]: { ...state, boolVal: e.target.checked },
                            }))
                          }
                        />
                        <span>{state.boolVal ? 'true (1)' : 'false (0)'}</span>
                      </label>
                    ) : col.type === 'text' || col.type === 'json' ? (
                      <Textarea
                        id={`yolo-col-${col.name}`}
                        rows={3}
                        disabled={state.isNull}
                        value={state.value}
                        onChange={(e) =>
                          setEditDraft((prev) => ({
                            ...prev,
                            [col.name]: { ...state, isNull: false, value: e.target.value },
                          }))
                        }
                      />
                    ) : (
                      <Input
                        id={`yolo-col-${col.name}`}
                        disabled={state.isNull}
                        value={state.value}
                        onChange={(e) =>
                          setEditDraft((prev) => ({
                            ...prev,
                            [col.name]: { ...state, isNull: false, value: e.target.value },
                          }))
                        }
                      />
                    )}
                  </div>
                );
              })}
            </div>
            <div className="form-actions">
              <Button
                type="button"
                className="secondary"
                disabled={editBusy}
                onClick={() => setEditingRow(null)}
              >
                Batal
              </Button>
              <Button type="submit" className="danger yolo-accent-btn" busy={editBusy}>
                Simpan perubahan baris
              </Button>
            </div>
          </form>
        )}
      </Overlay>

      <YoloConfirmDialog
        open={deleteDialogOpen}
        onClose={() => setDeleteDialogOpen(false)}
        onConfirm={executeBulkDelete}
        busy={deleteBusy}
        error={deleteError}
        title={`Hapus ${selectedKeys.size} baris dari ${tablePage?.table.name ?? ''}?`}
        description="Baris akan dihapus permanen melalui DELETE terparameterisasi."
        impacts={[
          `Database: ${currentDb.dbName}`,
          `Tabel: ${tablePage?.table.name ?? ''}`,
          `${selectedKeys.size} baris terpilih`,
        ]}
        requireTyped={requiresTypedYoloConfirmation({
          count: selectedKeys.size,
          isAudit: tablePage?.table.isAudit,
        })}
      />

      <YoloConfirmDialog
        open={!!pendingUtil}
        onClose={() => setPendingUtil(null)}
        onConfirm={() => {
          if (pendingUtil) return runUtility(pendingUtil);
        }}
        busy={utilBusy}
        error={utilError}
        title={pendingUtil?.label || 'Jalankan utilitas'}
        description={pendingUtil?.description}
        confirmLabel="Jalankan sekarang"
        requireTyped={!!pendingUtil?.requireTyped}
      />
    </section>
  );
}
