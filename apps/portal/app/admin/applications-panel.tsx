'use client';
import { useState } from 'react';
import { Button, Icon, TableSkeleton, useConfirmation } from '@plant/ui';
import { appCatalog } from '@plant/contracts';
import {
  RELEASED_APP_IDS,
  adminPost,
  type ManagedApplication,
  type ManagedUser,
  type ReleasedAppId,
} from './admin-helpers';

export function ApplicationsPanel({
  applications,
  users,
  canManageApplications,
  loading,
  error,
  onRetry,
  onUpdated,
}: {
  applications: ManagedApplication[];
  users: ManagedUser[];
  canManageApplications: boolean;
  loading: boolean;
  error: string;
  onRetry: () => void;
  onUpdated: (message: string) => Promise<void>;
}) {
  const confirm = useConfirmation();
  const [savingAppId, setSavingAppId] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');

  async function toggleApp(app: ManagedApplication, grantCount: number) {
    if (!canManageApplications || savingAppId) return;
    setActionError('');
    const nextStatus = app.status === 'active' ? 'disabled' : 'active';

    if (nextStatus === 'disabled') {
      const ok = await confirm(
        `Nonaktifkan ${app.name}? Akses seluruh pengguna (${grantCount} pengguna ber-grant) akan ditutup sementara. Grant tetap tersimpan.`,
        {
          title: `Nonaktifkan ${app.name}?`,
          confirmLabel: 'Nonaktifkan aplikasi',
          variant: 'danger',
        },
      );
      if (!ok) return;
    }

    setSavingAppId(app.id);
    try {
      await adminPost(`applications/${app.id}`, { status: nextStatus });
      await onUpdated(
        nextStatus === 'active' ? `${app.name} diaktifkan kembali.` : `${app.name} dinonaktifkan.`,
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Gagal memperbarui status aplikasi.');
    } finally {
      setSavingAppId(null);
    }
  }

  return (
    <section className="panel" aria-label="Katalog aplikasi">
      <div className="section-title admin-panel-head">
        <div>
          <h2>Katalog aplikasi</h2>
          <small>
            {canManageApplications
              ? 'Menonaktifkan aplikasi menutup akses seluruh pengguna. Grant tetap tersimpan.'
              : 'Perubahan status aktif/nonaktif aplikasi dibatasi hanya untuk pengelola sistem tertentu.'}
          </small>
        </div>
      </div>

      {error && (
        <p className="notice error" role="alert">
          {error}{' '}
          <Button type="button" className="small secondary" onClick={onRetry}>
            Coba lagi
          </Button>
        </p>
      )}

      {actionError && (
        <p className="notice error" role="alert">
          {actionError}
        </p>
      )}

      {loading && !applications.length ? (
        <TableSkeleton rows={4} />
      ) : (
        <div className="admin-app-list">
          {applications.map((app) => {
            const catalogEntry = appCatalog.find((entry) => entry.id === app.id);
            const isReleased = (RELEASED_APP_IDS as readonly string[]).includes(app.id as ReleasedAppId);
            const grantCount = isReleased
              ? users.filter((u) => u.active && u.grants.some((g) => g.appId === app.id)).length
              : 0;
            const totalGrantCount = isReleased
              ? users.filter((u) => u.grants.some((g) => g.appId === app.id)).length
              : 0;

            return (
              <div className="admin-app-row" key={app.id}>
                <div className="admin-app-info">
                  <span className="admin-app-icon-sm">
                    <Icon name={catalogEntry?.icon || 'grid'} />
                  </span>
                  <div className="admin-app-meta">
                    <div className="admin-inline-meta">
                      <strong>{app.name}</strong>
                      {isReleased ? (
                        <span className={`badge ${app.status === 'active' ? 'success' : 'orange'}`}>
                          {app.status === 'active' ? 'Aktif' : 'Nonaktif'}
                        </span>
                      ) : (
                        <span className="badge neutral">Rencana</span>
                      )}
                    </div>
                    {catalogEntry && <p className="fine muted">{catalogEntry.description}</p>}
                    {isReleased && (
                      <small className="muted">
                        {grantCount} pengguna aktif ber-grant
                        {totalGrantCount > grantCount ? ` (${totalGrantCount} total)` : ''}
                      </small>
                    )}
                  </div>
                </div>
                <div className="admin-app-action">
                  {isReleased ? (
                    <Button
                      type="button"
                      className={`small ${app.status === 'active' ? 'danger' : 'secondary'}`}
                      aria-label={`${app.status === 'active' ? 'Nonaktifkan' : 'Aktifkan'} ${app.name}`}
                      title={
                        !canManageApplications
                          ? 'Perubahan status aplikasi dibatasi untuk pengelola sistem tertentu.'
                          : undefined
                      }
                      busy={savingAppId === app.id}
                      disabled={!canManageApplications || (savingAppId !== null && savingAppId !== app.id)}
                      onClick={() => void toggleApp(app, grantCount)}
                    >
                      {app.status === 'active' ? 'Nonaktifkan' : 'Aktifkan'}
                    </Button>
                  ) : (
                    <span className="fine muted">Belum dirilis</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
