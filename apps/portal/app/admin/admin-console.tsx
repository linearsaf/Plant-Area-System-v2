'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Button,
  EmptyState,
  FilterChipRow,
  Heading,
  Icon,
  Input,
  Select,
  TableSkeleton,
  Toast,
  YoloBulkBar,
  YoloConfirmDialog,
  useDebouncedValue,
  useYoloMode,
} from '@plant/ui';
import { formatDate, requiresTypedYoloConfirmation, type YoloImpactPreview } from '@plant/contracts';
import {
  RELEASED_APP_IDS,
  adminGet,
  adminYoloPost,
  computeAdminKpis,
  filterUsers,
  summarizeUserGrants,
  type AdminTab,
  type ManagedApplication,
  type ManagedUser,
  type UserAppFilter,
  type UserStatusFilter,
} from './admin-helpers';
import { ApplicationsPanel } from './applications-panel';
import { AuditPanel } from './audit-panel';
import { CreateUserSheet } from './create-user-sheet';
import { SearchPanel } from './search-panel';
import { UserDetailSheet } from './user-detail-sheet';
import { YoloWorkbench } from './yolo-workbench';

const STATUS_CHIPS: readonly { value: UserStatusFilter; label: string }[] = [
  { value: 'all', label: 'Semua' },
  { value: 'active', label: 'Aktif' },
  { value: 'inactive', label: 'Nonaktif' },
  { value: 'admin', label: 'Admin sistem' },
  { value: 'no-access', label: 'Belum ada akses' },
  { value: 'must-change', label: 'Wajib ganti password' },
];

export function AdminConsole({
  currentUserId,
  canUseYolo,
  canManageApplications,
}: {
  currentUserId: string;
  canUseYolo: boolean;
  canManageApplications: boolean;
}) {
  const [tab, setTab] = useState<AdminTab>('users');
  const [users, setUsers] = useState<ManagedUser[]>([]);
  const [applications, setApplications] = useState<ManagedApplication[]>([]);
  const [ready, setReady] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [checkedAt, setCheckedAt] = useState('');

  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 200);
  const [statusFilter, setStatusFilter] = useState<UserStatusFilter>('all');
  const [appFilter, setAppFilter] = useState<UserAppFilter>('all');

  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [auditTargetId, setAuditTargetId] = useState('');
  const [auditRefreshToken, setAuditRefreshToken] = useState(0);
  const [toast, setToast] = useState('');

  const yolo = useYoloMode();
  const [selectedUserIds, setSelectedUserIds] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkPreview, setBulkPreview] = useState<YoloImpactPreview | null>(null);
  const [bulkDeleteIds, setBulkDeleteIds] = useState<string[]>([]);
  const [bulkError, setBulkError] = useState('');

  useEffect(() => {
    if (!yolo.active) setSelectedUserIds(new Set());
  }, [yolo.active]);

  useEffect(() => {
    const param = new URLSearchParams(window.location.search).get('tab');
    if (
      param === 'users' ||
      param === 'applications' ||
      param === 'audit' ||
      param === 'search' ||
      (param === 'yolo' && canUseYolo)
    ) {
      setTab(param);
    }
  }, [canUseYolo]);

  const switchTab = useCallback((next: AdminTab) => {
    setTab(next);
    const url = new URL(window.location.href);
    if (next === 'users') url.searchParams.delete('tab');
    else url.searchParams.set('tab', next);
    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
  }, []);

  const loadDirectory = useCallback(async (signal?: AbortSignal) => {
    setRefreshing(true);
    setLoadError('');
    try {
      const [uRes, aRes] = await Promise.all([
        adminGet<{ users: ManagedUser[] }>('users', signal),
        adminGet<{ applications: ManagedApplication[] }>('applications', signal),
      ]);
      if (signal?.aborted) return;
      setUsers(uRes.users);
      setApplications(aRes.applications);
      setCheckedAt(new Date().toISOString());
      setReady(true);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setLoadError(err instanceof Error ? err.message : 'Gagal memuat data admin.');
        setReady(true);
      }
    } finally {
      if (!signal?.aborted) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadDirectory(controller.signal);
    return () => controller.abort();
  }, [loadDirectory]);

  const refreshAll = useCallback(async () => {
    await loadDirectory();
    setAuditRefreshToken((v) => v + 1);
  }, [loadDirectory]);

  const appStatusMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const app of applications) map[app.id] = app.status;
    return map;
  }, [applications]);

  const kpis = useMemo(() => computeAdminKpis(users), [users]);
  const activeAdminCount = useMemo(() => users.filter((u) => u.active && u.portalAdmin).length, [users]);
  const activeReleasedCount = useMemo(
    () =>
      applications.filter(
        (a) => (RELEASED_APP_IDS as readonly string[]).includes(a.id) && a.status === 'active',
      ).length,
    [applications],
  );

  const filteredUsers = useMemo(
    () =>
      filterUsers(users, {
        query: debouncedSearch,
        statusFilter,
        appFilter,
      }),
    [users, debouncedSearch, statusFilter, appFilter],
  );

  const selectedUser = useMemo(
    () => (selectedUserId ? (users.find((u) => u.id === selectedUserId) ?? null) : null),
    [users, selectedUserId],
  );

  const hasActiveFilter = !!(search.trim() || statusFilter !== 'all' || appFilter !== 'all');

  function toggleKpiFilter(filter: 'active' | 'no-access' | 'must-change') {
    switchTab('users');
    setAppFilter('all');
    setStatusFilter((prev) => (tab === 'users' && prev === filter ? 'all' : filter));
  }

  return (
    <div className="admin-console">
      <Heading
        eyebrow="Administrasi"
        breadcrumbs={[{ label: 'Admin sistem' }]}
        title="Pengguna & hak akses"
        description="Kelola akun, peran aplikasi, dan status akses operasional."
      >
        <div className="admin-heading-actions">
          <Button
            type="button"
            className="secondary small admin-refresh-button"
            aria-label="Perbarui"
            title="Perbarui data"
            busy={refreshing}
            onClick={() => void refreshAll()}
          >
            <Icon name="rotate" />
          </Button>
          <Button type="button" className="primary" onClick={() => setCreateOpen(true)}>
            <Icon name="plus" />
            Tambah pengguna
          </Button>
        </div>
      </Heading>

      <div className="stats admin-kpis" role="group" aria-label="Ringkasan pengguna">
        <button
          type="button"
          className="stat admin-kpi-button"
          aria-pressed={tab === 'users' && statusFilter === 'active'}
          onClick={() => toggleKpiFilter('active')}
        >
          <span>Pengguna aktif</span>
          {ready ? (
            <strong>
              {kpis.active} <small>/ {kpis.total}</small>
            </strong>
          ) : (
            <span className="skeleton admin-kpi-skeleton" aria-hidden="true" />
          )}
          <small>
            {ready ? `${kpis.portalAdmins} admin sistem · ${kpis.inactive} nonaktif` : 'Memuat ringkasan…'}
          </small>
        </button>

        <button
          type="button"
          className="stat admin-kpi-button"
          aria-pressed={tab === 'users' && statusFilter === 'no-access'}
          onClick={() => toggleKpiFilter('no-access')}
        >
          <span>Belum ada akses</span>
          {ready ? (
            <strong className={kpis.noAccessActive > 0 ? 'negative-text' : undefined}>
              {kpis.noAccessActive}
            </strong>
          ) : (
            <span className="skeleton admin-kpi-skeleton" aria-hidden="true" />
          )}
          <small>Akun aktif tanpa hak akses aplikasi</small>
        </button>

        <button
          type="button"
          className="stat admin-kpi-button"
          aria-pressed={tab === 'users' && statusFilter === 'must-change'}
          onClick={() => toggleKpiFilter('must-change')}
        >
          <span>Wajib ganti password</span>
          {ready ? (
            <strong className={kpis.mustChangeActive > 0 ? 'negative-text' : undefined}>
              {kpis.mustChangeActive}
            </strong>
          ) : (
            <span className="skeleton admin-kpi-skeleton" aria-hidden="true" />
          )}
          <small>Menunggu aktivasi awal pengguna</small>
        </button>
      </div>

      <div className="admin-tabs" role="group" aria-label="Bagian administrasi">
        <Button
          type="button"
          className={tab === 'users' ? 'primary small' : 'secondary small'}
          aria-pressed={tab === 'users'}
          onClick={() => switchTab('users')}
        >
          Pengguna ({users.length})
        </Button>
        <Button
          type="button"
          className={tab === 'applications' ? 'primary small' : 'secondary small'}
          aria-pressed={tab === 'applications'}
          onClick={() => switchTab('applications')}
        >
          Katalog aplikasi ({activeReleasedCount}/{RELEASED_APP_IDS.length} aktif)
        </Button>
        <Button
          type="button"
          className={tab === 'audit' ? 'primary small' : 'secondary small'}
          aria-pressed={tab === 'audit'}
          onClick={() => switchTab('audit')}
        >
          Aktivitas audit
        </Button>
        <Button
          type="button"
          className={tab === 'search' ? 'primary small' : 'secondary small'}
          aria-pressed={tab === 'search'}
          onClick={() => switchTab('search')}
        >
          Pencarian
        </Button>
        {canUseYolo && (
          <Button
            type="button"
            className={tab === 'yolo' ? 'danger small yolo-accent-btn' : 'secondary small'}
            aria-pressed={tab === 'yolo'}
            onClick={() => switchTab('yolo')}
          >
            <Icon name="bolt" />
            YOLO-MODE
          </Button>
        )}
      </div>

      {loadError && tab === 'users' && (
        <p className="notice error" role="alert">
          {loadError}{' '}
          <Button type="button" className="small secondary" onClick={() => void refreshAll()}>
            Coba lagi
          </Button>
        </p>
      )}

      {tab === 'users' && (
        <section className="panel" aria-label="Daftar pengguna">
          <div className="section-title admin-panel-head">
            <div>
              <h2>Daftar pengguna</h2>
              <small>
                Menampilkan {filteredUsers.length} dari {users.length} pengguna
                {checkedAt ? ` · Diperbarui ${formatDate(checkedAt)}` : ''}
              </small>
            </div>
            {hasActiveFilter && (
              <Button
                type="button"
                className="ghost small"
                onClick={() => {
                  setSearch('');
                  setStatusFilter('all');
                  setAppFilter('all');
                }}
              >
                Atur ulang filter
              </Button>
            )}
          </div>

          <FilterChipRow
            label="Filter status pengguna"
            className="admin-user-filters"
            chipClassName="admin-filter-chip"
            options={STATUS_CHIPS}
            value={statusFilter}
            onChange={setStatusFilter}
          />

          <div className="admin-toolbar">
            <label>
              Cari pengguna
              <Input
                type="search"
                placeholder="Nama, email, jabatan, atau peran…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            <label>
              Filter aplikasi
              <Select
                searchable={false}
                aria-label="Filter aplikasi"
                value={appFilter}
                onChange={(e) => setAppFilter(e.target.value as UserAppFilter)}
              >
                <option value="all">Semua aplikasi</option>
                <option value="bag-filter">Bag Filter</option>
                <option value="consumables">Consumable Room</option>
                <option value="drawings">Drawing Control</option>
                <option value="compressed-air">Compressed Air Supply</option>
                <option value="none">Tanpa akses aplikasi</option>
              </Select>
            </label>
          </div>

          {yolo.active && (
            <YoloBulkBar
              selectedCount={selectedUserIds.size}
              totalVisible={
                filteredUsers.filter(
                  (u) => !(u.id === currentUserId || (u.active && u.portalAdmin && activeAdminCount <= 1)),
                ).length
              }
              busy={bulkBusy}
              onSelectAll={() => {
                const selectable = filteredUsers
                  .filter(
                    (u) => !(u.id === currentUserId || (u.active && u.portalAdmin && activeAdminCount <= 1)),
                  )
                  .map((u) => u.id);
                setSelectedUserIds(new Set(selectable));
              }}
              onClear={() => setSelectedUserIds(new Set())}
              extraActions={
                selectedUserIds.size > 0 ? (
                  <Button
                    type="button"
                    className="secondary small"
                    busy={bulkBusy}
                    onClick={async () => {
                      setBulkBusy(true);
                      try {
                        const res = await adminYoloPost<{ revokedCount: number }>(
                          'yolo/users/revoke-sessions',
                          {
                            ids: Array.from(selectedUserIds),
                          },
                        );
                        setToast(`${res.revokedCount} sesi aktif dicabut.`);
                        setSelectedUserIds(new Set());
                      } catch (err) {
                        setToast((err as Error).message);
                      } finally {
                        setBulkBusy(false);
                      }
                    }}
                  >
                    Cabut sesi ({selectedUserIds.size})
                  </Button>
                ) : undefined
              }
              onDelete={async () => {
                const ids = Array.from(selectedUserIds);
                if (!ids.length) return;
                setBulkBusy(true);
                setBulkError('');
                try {
                  const preview = await adminYoloPost<YoloImpactPreview>('yolo/users/preview-delete', {
                    ids,
                  });
                  setBulkDeleteIds(ids);
                  setBulkPreview(preview);
                } catch (err) {
                  setToast((err as Error).message);
                } finally {
                  setBulkBusy(false);
                }
              }}
            />
          )}

          <div className="admin-table" aria-busy={refreshing}>
            <div className="admin-table-head">
              <span>Pengguna</span>
              <span>Akses aplikasi</span>
              <span>Status</span>
            </div>

            {filteredUsers.map((u) => {
              const grantPills = summarizeUserGrants(u, appStatusMap);
              const deleteBlocked =
                u.id === currentUserId || (u.active && u.portalAdmin && activeAdminCount <= 1);
              const rowBtn = (
                <button
                  type="button"
                  key={u.id}
                  className={`admin-table-row${selectedUserId === u.id ? ' selected' : ''}`}
                  onClick={() => setSelectedUserId(u.id)}
                >
                  <span>
                    <strong className="admin-user-name">
                      {u.name}
                      {u.id === currentUserId && <span className="badge neutral">Anda</span>}
                    </strong>
                    <span className="admin-row-sub">
                      <span className="code-text">{u.email}</span>
                      {' · '}
                      {u.position || 'Jabatan belum diisi'}
                    </span>
                  </span>

                  <span data-label="Akses aplikasi">
                    {grantPills.length > 0 ? (
                      <span className="admin-grant-pills">
                        {grantPills.map((g) => (
                          <span
                            key={g.appId}
                            className={`badge ${g.disabled ? 'orange' : 'neutral'}`}
                            title={
                              g.disabled ? `${g.shortAppName} sedang dinonaktifkan secara global` : undefined
                            }
                          >
                            {g.shortAppName} · {g.roleLabel}
                            {g.detail ? ` (${g.detail})` : ''}
                          </span>
                        ))}
                      </span>
                    ) : (
                      <span className="fine">Belum ada akses</span>
                    )}
                  </span>

                  <span data-label="Status">
                    <span className="admin-status-badges">
                      <span className={`badge ${u.active ? 'success' : 'neutral'}`}>
                        {u.active ? 'Aktif' : 'Nonaktif'}
                      </span>
                      {u.portalAdmin && <span className="badge neutral">Admin sistem</span>}
                      {u.mustChangePassword && <span className="badge orange">Wajib ganti password</span>}
                    </span>
                  </span>
                </button>
              );
              if (!yolo.active) return rowBtn;
              return (
                <div key={u.id} className="yolo-admin-row-wrap">
                  <input
                    type="checkbox"
                    className="yolo-row-checkbox"
                    aria-label={`Pilih ${u.name}`}
                    disabled={deleteBlocked}
                    checked={selectedUserIds.has(u.id)}
                    onChange={(e) => {
                      const next = new Set(selectedUserIds);
                      if (e.target.checked) next.add(u.id);
                      else next.delete(u.id);
                      setSelectedUserIds(next);
                    }}
                  />
                  {rowBtn}
                </div>
              );
            })}

            {!filteredUsers.length &&
              (!ready ? (
                <TableSkeleton rows={5} />
              ) : (
                <EmptyState
                  title={
                    users.length === 0 ? 'Belum ada pengguna terdaftar.' : 'Tidak ada pengguna sesuai filter.'
                  }
                  description={
                    users.length === 0
                      ? 'Klik Tambah pengguna untuk membuat akun login pertama.'
                      : 'Coba ubah kata kunci pencarian atau atur ulang filter status dan aplikasi.'
                  }
                >
                  {hasActiveFilter && (
                    <Button
                      type="button"
                      className="secondary small"
                      onClick={() => {
                        setSearch('');
                        setStatusFilter('all');
                        setAppFilter('all');
                      }}
                    >
                      Atur ulang filter
                    </Button>
                  )}
                </EmptyState>
              ))}
          </div>
        </section>
      )}

      {tab === 'applications' && (
        <ApplicationsPanel
          applications={applications}
          users={users}
          canManageApplications={canManageApplications}
          loading={!ready}
          error={loadError}
          onRetry={() => void refreshAll()}
          onUpdated={async (message) => {
            await refreshAll();
            setToast(message);
          }}
        />
      )}

      {tab === 'audit' && (
        <AuditPanel
          users={users}
          applications={applications}
          targetFilter={auditTargetId}
          onTargetFilterChange={setAuditTargetId}
          refreshToken={auditRefreshToken}
        />
      )}

      {tab === 'search' && <SearchPanel onToast={(msg) => setToast(msg)} />}

      {tab === 'yolo' && canUseYolo && <YoloWorkbench onToast={(msg) => setToast(msg)} />}

      <YoloConfirmDialog
        open={!!bulkPreview}
        onClose={() => !bulkBusy && setBulkPreview(null)}
        onConfirm={async () => {
          setBulkBusy(true);
          setBulkError('');
          try {
            const res = await adminYoloPost<{ deletedCount: number }>('yolo/users/delete', {
              ids: bulkDeleteIds,
            });
            setBulkPreview(null);
            setSelectedUserIds(new Set());
            await refreshAll();
            setToast(`${res.deletedCount} pengguna dihapus permanen.`);
          } catch (err) {
            setBulkError((err as Error).message);
          } finally {
            setBulkBusy(false);
          }
        }}
        busy={bulkBusy}
        error={bulkError}
        title={`Hapus ${bulkDeleteIds.length} pengguna permanen?`}
        description={bulkPreview?.summary}
        impacts={bulkPreview?.impacts}
        warnings={bulkPreview?.warnings}
        requireTyped={requiresTypedYoloConfirmation({
          count: bulkDeleteIds.length,
          heavyCascade: bulkPreview?.heavyCascade,
        })}
      />

      <CreateUserSheet
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={async () => {
          await refreshAll();
          setToast('Akun pengguna dibuat.');
        }}
        onOpenAccess={(userId) => {
          setCreateOpen(false);
          switchTab('users');
          setSelectedUserId(userId);
        }}
      />

      <UserDetailSheet
        user={selectedUser}
        currentUserId={currentUserId}
        activeAdminCount={activeAdminCount}
        applications={applications}
        onClose={() => setSelectedUserId(null)}
        onNavigate={
          filteredUsers.length > 1
            ? (direction) => {
                const idx = filteredUsers.findIndex((u) => u.id === selectedUserId);
                const next = filteredUsers[idx + direction];
                if (idx >= 0 && next) setSelectedUserId(next.id);
              }
            : undefined
        }
        onRefresh={refreshAll}
        onToast={(msg) => setToast(msg)}
        onInspectAudit={(userId) => {
          setSelectedUserId(null);
          setAuditTargetId(userId);
          switchTab('audit');
        }}
      />

      <Toast message={toast} onDismiss={() => setToast('')} />
    </div>
  );
}
