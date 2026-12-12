'use client';
import { useEffect, useId, useMemo, useState } from 'react';
import {
  Button,
  Icon,
  Input,
  Overlay,
  Select,
  YoloConfirmDialog,
  useConfirmation,
  useYoloMode,
} from '@plant/ui';
import {
  equipmentCodes,
  drawingsRoleDescriptions,
  drawingsRoleLabels,
  casAreaIds,
  casAreas,
  casRoleDescriptions,
  casRoleLabels,
  requiresTypedYoloConfirmation,
  type CasAreaId,
  type CasRole,
  type BagRole,
  type ConsumablesRole,
  type DrawingsRole,
  type EquipmentCode,
  type YoloImpactPreview,
} from '@plant/contracts';
import {
  BAG_ROLE_DESCRIPTIONS,
  BAG_ROLE_LABELS,
  BAG_ROLE_OPTIONS,
  CAS_ROLE_OPTIONS,
  CONSUMABLES_ROLE_DESCRIPTIONS,
  CONSUMABLES_ROLE_LABELS,
  CONSUMABLES_ROLE_OPTIONS,
  DRAWINGS_ROLE_OPTIONS,
  adminPost,
  adminYoloPatch,
  adminYoloPost,
  appDisplayName,
  buildCredentialCopyText,
  diffAccessDraft,
  draftFromUser,
  generateTemporaryPassword,
  type AccessDraft,
  type ManagedApplication,
  type ManagedUser,
  type ReleasedAppId,
} from './admin-helpers';

type DetailTab = 'access' | 'account';
type SavingKey = 'grants' | 'profile' | 'access' | 'password' | null;

export function UserDetailSheet({
  user,
  currentUserId,
  activeAdminCount,
  applications,
  onClose,
  onNavigate,
  onRefresh,
  onToast,
  onInspectAudit,
}: {
  user: ManagedUser | null;
  currentUserId: string;
  activeAdminCount: number;
  applications: ManagedApplication[];
  onClose: () => void;
  onNavigate?: (direction: -1 | 1) => void;
  onRefresh: () => Promise<void>;
  onToast: (message: string) => void;
  onInspectAudit: (userId: string) => void;
}) {
  const confirm = useConfirmation();
  const yolo = useYoloMode();
  const [subTab, setSubTab] = useState<DetailTab>('access');
  const [savingKey, setSavingKey] = useState<SavingKey>(null);

  const [yoloEmail, setYoloEmail] = useState('');
  const [yoloBusy, setYoloBusy] = useState(false);
  const [yoloError, setYoloError] = useState('');
  const [deletePreview, setDeletePreview] = useState<YoloImpactPreview | null>(null);
  const [deleteError, setDeleteError] = useState('');

  const [draft, setDraft] = useState<AccessDraft>({
    bagRole: '',
    bagEquipment: [],
    consumablesRole: '',
    drawingsRole: '',
    casRole: '',
    casAreas: 'all',
  });
  const [grantErrors, setGrantErrors] = useState<Partial<Record<ReleasedAppId, string>>>({});
  const [grantBannerError, setGrantBannerError] = useState('');

  const [profileName, setProfileName] = useState('');
  const [profilePosition, setProfilePosition] = useState('');
  const [profileError, setProfileError] = useState('');

  const [activeState, setActiveState] = useState(true);
  const [portalAdminState, setPortalAdminState] = useState(false);
  const [accessError, setAccessError] = useState('');

  const [newPassword, setNewPassword] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [resetCredential, setResetCredential] = useState<string | null>(null);
  const [copiedReset, setCopiedReset] = useState<'all' | 'password' | null>(null);

  const pwHintId = useId();
  const bagErrorId = useId();
  const casErrorId = useId();

  useEffect(() => {
    if (!user) return;
    setSubTab('access');
    setSavingKey(null);
    setDraft(draftFromUser(user));
    setGrantErrors({});
    setGrantBannerError('');
    setProfileName(user.name);
    setProfilePosition(user.position);
    setProfileError('');
    setActiveState(user.active);
    setPortalAdminState(user.portalAdmin);
    setAccessError('');
    setNewPassword('');
    setPasswordError('');
    setResetCredential(null);
    setCopiedReset(null);
    setYoloEmail(user.email);
    setYoloError('');
    setDeletePreview(null);
    setDeleteError('');
  }, [user?.id]);

  const appStatusMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const app of applications) map[app.id] = app.status;
    return map;
  }, [applications]);

  const accessDiff = useMemo(() => (user ? diffAccessDraft(user, draft) : null), [user, draft]);
  const profileDirty = user
    ? profileName.trim() !== user.name || profilePosition.trim() !== user.position
    : false;
  const statusDirty = user ? activeState !== user.active || portalAdminState !== user.portalAdmin : false;
  const anyDirty = !!(accessDiff?.isDirty || profileDirty || statusDirty);

  const isSelf = user?.id === currentUserId;
  const isLastActiveAdmin = !!(user && user.active && user.portalAdmin && activeAdminCount <= 1);

  async function confirmDiscardIfDirty(): Promise<boolean> {
    if (!anyDirty) return true;
    return confirm('Perubahan yang belum disimpan akan dibuang. Tetap lanjutkan?', {
      title: 'Buang perubahan belum disimpan?',
      confirmLabel: 'Buang perubahan',
      cancelLabel: 'Kembali edit',
      variant: 'danger',
    });
  }

  async function handleClose() {
    if (savingKey) return;
    if (!(await confirmDiscardIfDirty())) return;
    onClose();
  }

  async function handleNavigate(direction: -1 | 1) {
    if (!onNavigate || savingKey) return;
    if (!(await confirmDiscardIfDirty())) return;
    onNavigate(direction);
  }

  async function handleInspectAudit() {
    if (!user || savingKey) return;
    if (!(await confirmDiscardIfDirty())) return;
    onInspectAudit(user.id);
  }

  function toggleEquipment(code: EquipmentCode) {
    setDraft((prev) => {
      const exists = prev.bagEquipment.includes(code);
      const next = exists ? prev.bagEquipment.filter((c) => c !== code) : [...prev.bagEquipment, code].sort();
      return { ...prev, bagEquipment: next };
    });
    setGrantErrors((prev) => ({ ...prev, 'bag-filter': undefined }));
  }

  async function handleSaveGrants() {
    if (!user || !accessDiff || !accessDiff.isDirty || !accessDiff.isValid || savingKey) return;
    setGrantErrors({});
    setGrantBannerError('');

    if (accessDiff.revokedApps.length > 0) {
      const names = accessDiff.revokedApps.map((id) => appDisplayName(id, applications)).join(', ');
      const ok = await confirm(
        `Cabut akses ${names} untuk ${user.name}? Pengguna tidak lagi dapat membuka aplikasi tersebut.`,
        {
          title: 'Cabut akses aplikasi?',
          confirmLabel: 'Cabut akses',
          variant: 'danger',
        },
      );
      if (!ok) return;
    }

    setSavingKey('grants');
    const failed: Partial<Record<ReleasedAppId, string>> = {};
    let succeededCount = 0;

    for (const appId of accessDiff.changedApps) {
      let body: unknown;
      if (appId === 'bag-filter') {
        body = {
          grant: draft.bagRole
            ? { appId: 'bag-filter', role: draft.bagRole, equipment: draft.bagEquipment }
            : null,
        };
      } else if (appId === 'consumables') {
        body = {
          grant: draft.consumablesRole ? { appId: 'consumables', role: draft.consumablesRole } : null,
        };
      } else if (appId === 'compressed-air') {
        body = {
          grant: draft.casRole
            ? { appId: 'compressed-air', role: draft.casRole, areas: draft.casAreas }
            : null,
        };
      } else {
        body = {
          grant: draft.drawingsRole ? { appId: 'drawings', role: draft.drawingsRole } : null,
        };
      }

      try {
        await adminPost(`users/${user.id}/grants/${appId}`, body);
        succeededCount++;
      } catch (err) {
        failed[appId] = err instanceof Error ? err.message : 'Gagal menyimpan akses.';
      }
    }

    try {
      if (succeededCount > 0) {
        await onRefresh();
      }
      if (Object.keys(failed).length === 0) {
        onToast('Hak akses aplikasi diperbarui.');
      } else {
        setGrantErrors(failed);
        setGrantBannerError(
          succeededCount > 0
            ? 'Sebagian hak akses tersimpan, namun ada perubahan yang gagal. Periksa pesan di bawah.'
            : 'Gagal menyimpan perubahan hak akses.',
        );
      }
    } catch (err) {
      setGrantBannerError(err instanceof Error ? err.message : 'Gagal memuat ulang data pengguna.');
    } finally {
      setSavingKey(null);
    }
  }

  async function handleSaveProfile(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!user || !profileDirty || savingKey) return;
    setProfileError('');
    const trimmedName = profileName.trim();
    const trimmedPosition = profilePosition.trim();
    if (trimmedName.length < 2) {
      setProfileError('Nama minimal 2 karakter.');
      return;
    }
    setSavingKey('profile');
    try {
      await adminPost(`users/${user.id}/profile`, {
        name: trimmedName,
        position: trimmedPosition,
      });
      await onRefresh();
      setProfileName(trimmedName);
      setProfilePosition(trimmedPosition);
      onToast('Identitas pengguna diperbarui.');
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Gagal menyimpan identitas.');
    } finally {
      setSavingKey(null);
    }
  }

  async function handleSaveAccess(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!user || !statusDirty || isLastActiveAdmin || savingKey) return;
    setAccessError('');

    if (user.active && !activeState) {
      const ok = await confirm(
        `Nonaktifkan akun ${user.name}? Seluruh sesi aktif pengguna akan segera dihentikan dan akun tidak dapat login.`,
        {
          title: 'Nonaktifkan akun pengguna?',
          confirmLabel: 'Nonaktifkan akun',
          variant: 'danger',
        },
      );
      if (!ok) return;
    } else if (user.portalAdmin !== portalAdminState) {
      const ok = await confirm(
        portalAdminState
          ? `Berikan hak Admin sistem kepada ${user.name}? Pengguna akan dapat mengelola seluruh akun dan status aplikasi, dan sesi saat ini akan direset.`
          : `Cabut hak Admin sistem dari ${user.name}? Seluruh sesi pengguna akan dicabut.`,
        {
          title: portalAdminState ? 'Berikan hak Admin sistem?' : 'Cabut hak Admin sistem?',
          confirmLabel: portalAdminState ? 'Berikan Admin sistem' : 'Cabut Admin sistem',
          variant: portalAdminState ? 'primary' : 'danger',
        },
      );
      if (!ok) return;
    }

    setSavingKey('access');
    try {
      await adminPost(`users/${user.id}/access`, {
        active: activeState,
        portalAdmin: portalAdminState,
      });
      await onRefresh();
      onToast('Status akun diperbarui.');
    } catch (err) {
      setAccessError(err instanceof Error ? err.message : 'Gagal memperbarui status akun.');
    } finally {
      setSavingKey(null);
    }
  }

  async function handleResetPassword(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!user || savingKey) return;
    setPasswordError('');
    if (newPassword.length < 12) {
      setPasswordError('Password sementara baru minimal 12 karakter.');
      return;
    }
    const ok = await confirm(
      isSelf
        ? 'Anda akan mereset password akun Anda sendiri. Seluruh sesi Anda termasuk sesi ini akan langsung berakhir dan wajib ganti password saat login.'
        : `Reset password ${user.name}? Seluruh sesi pengguna akan dicabut dan password wajib diganti setelah login.`,
      {
        title: 'Reset password pengguna?',
        confirmLabel: 'Reset & akhiri sesi',
        variant: 'danger',
      },
    );
    if (!ok) return;

    setSavingKey('password');
    try {
      const passwordToSave = newPassword;
      await adminPost(`users/${user.id}/password`, { password: passwordToSave });
      await onRefresh();
      setNewPassword('');
      setResetCredential(passwordToSave);
      onToast('Password direset. Semua sesi pengguna telah diakhiri.');
    } catch (err) {
      setPasswordError(err instanceof Error ? err.message : 'Gagal mereset password.');
    } finally {
      setSavingKey(null);
    }
  }

  async function copyResetText(text: string, kind: 'all' | 'password') {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedReset(kind);
      setTimeout(() => setCopiedReset((cur) => (cur === kind ? null : cur)), 2000);
    } catch {
      setPasswordError('Tidak dapat menyalin otomatis. Salin secara manual dari kotak di atas.');
    }
  }

  const bfCurrent = user?.grants.find((g) => g.appId === 'bag-filter');
  const r22Current = user?.grants.find((g) => g.appId === 'consumables');
  const drwCurrent = user?.grants.find((g) => g.appId === 'drawings');
  const casCurrent = user?.grants.find((g) => g.appId === 'compressed-air');

  return (
    <Overlay
      open={!!user}
      onClose={() => void handleClose()}
      title={user ? user.name : 'Detail pengguna'}
      kind="sheet"
      className="admin-sheet"
      onNavigate={onNavigate ? (dir) => void handleNavigate(dir) : undefined}
    >
      {user && (
        <div className="admin-sheet-body">
          <div className="admin-sheet-summary">
            <div className="admin-sheet-summary-head">
              <div>
                <div className="admin-inline-meta">
                  <span className="code-text muted">{user.email}</span>
                  {isSelf && <span className="badge neutral">Anda</span>}
                </div>
                <p className="muted">{user.position || 'Jabatan belum diisi'}</p>
              </div>
              <Button
                type="button"
                className="secondary small"
                onClick={() => void handleInspectAudit()}
                disabled={!!savingKey}
              >
                Lihat audit
              </Button>
            </div>
            <div className="admin-inline-badges">
              <span className={`badge ${user.active ? 'success' : 'neutral'}`}>
                {user.active ? 'Aktif' : 'Nonaktif'}
              </span>
              {user.portalAdmin && <span className="badge neutral">Admin sistem</span>}
              {user.mustChangePassword && <span className="badge orange">Wajib ganti password</span>}
            </div>
          </div>

          <div className="admin-subtabs" role="group" aria-label="Bagian detail pengguna">
            <Button
              type="button"
              className={subTab === 'access' ? 'primary small' : 'secondary small'}
              aria-pressed={subTab === 'access'}
              onClick={() => setSubTab('access')}
            >
              Hak akses aplikasi
              {accessDiff?.isDirty && <span className="admin-dirty-dot" aria-label="Ada perubahan" />}
            </Button>
            <Button
              type="button"
              className={subTab === 'account' ? 'primary small' : 'secondary small'}
              aria-pressed={subTab === 'account'}
              onClick={() => setSubTab('account')}
            >
              Akun & keamanan
              {(profileDirty || statusDirty) && (
                <span className="admin-dirty-dot" aria-label="Ada perubahan" />
              )}
            </Button>
          </div>

          {subTab === 'access' ? (
            <>
              {grantBannerError && (
                <p className="notice error" role="alert">
                  {grantBannerError}
                </p>
              )}

              <div className="admin-grant-stack">
                {/* Bag Filter */}
                <section
                  className={`admin-grant-card${
                    accessDiff?.changedApps.includes('bag-filter') ? ' is-dirty' : ''
                  }`}
                >
                  <div className="admin-grant-head">
                    <div className="admin-grant-title">
                      <span className="admin-app-icon-sm">
                        <Icon name="filter" />
                      </span>
                      <div>
                        <h3>Bag Filter</h3>
                        <small className="muted">
                          {bfCurrent
                            ? `Saat ini: ${BAG_ROLE_LABELS[bfCurrent.role]} (${bfCurrent.equipment.length} equipment)`
                            : 'Saat ini: Tidak diberi akses'}
                        </small>
                      </div>
                    </div>
                    {accessDiff?.changedApps.includes('bag-filter') && (
                      <span className="badge orange">Diubah</span>
                    )}
                  </div>

                  {appStatusMap['bag-filter'] === 'disabled' && (
                    <p className="admin-app-disabled-note">
                      Aplikasi Bag Filter sedang dinonaktifkan secara global. Grant tetap tersimpan.
                    </p>
                  )}

                  <label>
                    Role Bag Filter
                    <Select
                      searchable={false}
                      aria-label="Role Bag Filter"
                      value={draft.bagRole}
                      onChange={(e) => {
                        const nextRole = e.target.value as BagRole | '';
                        setDraft((prev) => ({
                          ...prev,
                          bagRole: nextRole,
                          bagEquipment: nextRole ? prev.bagEquipment : [],
                        }));
                        setGrantErrors((prev) => ({ ...prev, 'bag-filter': undefined }));
                      }}
                    >
                      <option value="">Tidak diberi akses</option>
                      {BAG_ROLE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </Select>
                  </label>
                  <p className="fine">
                    {draft.bagRole
                      ? BAG_ROLE_DESCRIPTIONS[draft.bagRole]
                      : 'Pengguna tidak dapat membuka Bag Filter.'}
                  </p>

                  {draft.bagRole ? (
                    <div className="admin-equipment-box">
                      <div className="admin-equipment-head">
                        <span>
                          Cakupan equipment ({draft.bagEquipment.length}/{equipmentCodes.length})
                        </span>
                        <div className="inline">
                          <Button
                            type="button"
                            className="ghost small"
                            onClick={() => {
                              setDraft((prev) => ({
                                ...prev,
                                bagEquipment: [...equipmentCodes],
                              }));
                              setGrantErrors((prev) => ({ ...prev, 'bag-filter': undefined }));
                            }}
                            disabled={draft.bagEquipment.length === equipmentCodes.length}
                          >
                            Pilih semua
                          </Button>
                          <Button
                            type="button"
                            className="ghost small"
                            onClick={() => setDraft((prev) => ({ ...prev, bagEquipment: [] }))}
                            disabled={draft.bagEquipment.length === 0}
                          >
                            Kosongkan
                          </Button>
                        </div>
                      </div>
                      <div
                        className="check-grid"
                        role="group"
                        aria-label="Equipment Bag Filter"
                        aria-describedby={accessDiff?.bagEquipmentError ? bagErrorId : undefined}
                      >
                        {equipmentCodes.map((code) => (
                          <label key={code} className="admin-check-tile">
                            <input
                              type="checkbox"
                              checked={draft.bagEquipment.includes(code)}
                              onChange={() => toggleEquipment(code)}
                            />
                            <span className="code-text">{code}</span>
                          </label>
                        ))}
                      </div>
                      {accessDiff?.bagEquipmentError && (
                        <p className="error-text" id={bagErrorId} role="alert">
                          {accessDiff.bagEquipmentError}
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="fine muted">Pilih role untuk menetapkan cakupan equipment.</p>
                  )}

                  {grantErrors['bag-filter'] && (
                    <p className="error-text" role="alert">
                      {grantErrors['bag-filter']}
                    </p>
                  )}
                </section>

                {/* Consumable Room */}
                <section
                  className={`admin-grant-card${
                    accessDiff?.changedApps.includes('consumables') ? ' is-dirty' : ''
                  }`}
                >
                  <div className="admin-grant-head">
                    <div className="admin-grant-title">
                      <span className="admin-app-icon-sm">
                        <Icon name="box" />
                      </span>
                      <div>
                        <h3>Consumable Room</h3>
                        <small className="muted">
                          {r22Current
                            ? `Saat ini: ${CONSUMABLES_ROLE_LABELS[r22Current.role]}`
                            : 'Saat ini: Tidak diberi akses'}
                        </small>
                      </div>
                    </div>
                    {accessDiff?.changedApps.includes('consumables') && (
                      <span className="badge orange">Diubah</span>
                    )}
                  </div>

                  {appStatusMap.consumables === 'disabled' && (
                    <p className="admin-app-disabled-note">
                      Aplikasi Consumable Room sedang dinonaktifkan secara global. Grant tetap tersimpan.
                    </p>
                  )}

                  <label>
                    Role Consumable Room
                    <Select
                      searchable={false}
                      aria-label="Role Consumable Room"
                      value={draft.consumablesRole}
                      onChange={(e) => {
                        setDraft((prev) => ({
                          ...prev,
                          consumablesRole: e.target.value as ConsumablesRole | '',
                        }));
                        setGrantErrors((prev) => ({ ...prev, consumables: undefined }));
                      }}
                    >
                      <option value="">Tidak diberi akses</option>
                      {CONSUMABLES_ROLE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </Select>
                  </label>
                  <p className="fine">
                    {draft.consumablesRole
                      ? `${CONSUMABLES_ROLE_DESCRIPTIONS[draft.consumablesRole]} Seluruh pengguna memakai satu stok R22.`
                      : 'Pengguna tidak dapat membuka Consumable Room.'}
                  </p>
                  {grantErrors.consumables && (
                    <p className="error-text" role="alert">
                      {grantErrors.consumables}
                    </p>
                  )}
                </section>

                {/* Drawing Database */}
                <section
                  className={`admin-grant-card${
                    accessDiff?.changedApps.includes('drawings') ? ' is-dirty' : ''
                  }`}
                >
                  <div className="admin-grant-head">
                    <div className="admin-grant-title">
                      <span className="admin-app-icon-sm">
                        <Icon name="drawing" />
                      </span>
                      <div>
                        <h3>Drawing Control</h3>
                        <small className="muted">
                          {drwCurrent
                            ? `Saat ini: ${drawingsRoleLabels[drwCurrent.role]}`
                            : 'Saat ini: Tidak diberi akses'}
                        </small>
                      </div>
                    </div>
                    {accessDiff?.changedApps.includes('drawings') && (
                      <span className="badge orange">Diubah</span>
                    )}
                  </div>

                  {appStatusMap.drawings === 'disabled' && (
                    <p className="admin-app-disabled-note">
                      Aplikasi Drawing Control sedang dinonaktifkan secara global. Grant tetap tersimpan.
                    </p>
                  )}

                  <label>
                    Role Drawing Control
                    <Select
                      searchable={false}
                      aria-label="Role Drawing Control"
                      value={draft.drawingsRole}
                      onChange={(e) => {
                        setDraft((prev) => ({
                          ...prev,
                          drawingsRole: e.target.value as DrawingsRole | '',
                        }));
                        setGrantErrors((prev) => ({ ...prev, drawings: undefined }));
                      }}
                    >
                      <option value="">Tidak diberi akses</option>
                      {DRAWINGS_ROLE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </Select>
                  </label>
                  <p className="fine">
                    {draft.drawingsRole
                      ? `${drawingsRoleDescriptions[draft.drawingsRole]}. Pembuat drawing tidak dapat melakukan Draft Review, Technical Check, atau Approval atas drawing sendiri.`
                      : 'Status admin sistem dan jabatan tidak otomatis memberi hak di Drawing Control.'}
                  </p>
                  {grantErrors.drawings && (
                    <p className="error-text" role="alert">
                      {grantErrors.drawings}
                    </p>
                  )}
                </section>

                {/* Compressed Air Supply */}
                <section
                  className={`admin-grant-card${
                    accessDiff?.changedApps.includes('compressed-air') ? ' is-dirty' : ''
                  }`}
                >
                  <div className="admin-grant-head">
                    <div className="admin-grant-title">
                      <span className="admin-app-icon-sm">
                        <Icon name="air" />
                      </span>
                      <div>
                        <h3>Compressed Air Supply</h3>
                        <small className="muted">
                          {casCurrent
                            ? `Saat ini: ${casRoleLabels[casCurrent.role]} · ${
                                casCurrent.areas === 'all' ? 'semua area' : `${casCurrent.areas.length} area`
                              }`
                            : 'Saat ini: Tidak diberi akses'}
                        </small>
                      </div>
                    </div>
                    {accessDiff?.changedApps.includes('compressed-air') && (
                      <span className="badge orange">Diubah</span>
                    )}
                  </div>

                  {appStatusMap['compressed-air'] === 'disabled' && (
                    <p className="admin-app-disabled-note">
                      Aplikasi Compressed Air Supply sedang dinonaktifkan secara global. Grant tetap
                      tersimpan.
                    </p>
                  )}

                  <label>
                    Role Compressed Air Supply
                    <Select
                      searchable={false}
                      aria-label="Role Compressed Air Supply"
                      value={draft.casRole}
                      onChange={(e) => {
                        setDraft((prev) => ({ ...prev, casRole: e.target.value as CasRole | '' }));
                        setGrantErrors((prev) => ({ ...prev, 'compressed-air': undefined }));
                      }}
                    >
                      <option value="">Tidak diberi akses</option>
                      {CAS_ROLE_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </Select>
                  </label>
                  <p className="fine">
                    {draft.casRole
                      ? casRoleDescriptions[draft.casRole]
                      : 'Pengguna tidak dapat membuka Compressed Air Supply.'}
                  </p>

                  {draft.casRole && (
                    <div className="admin-equipment-box">
                      <label className="admin-check-tile">
                        <input
                          type="checkbox"
                          checked={draft.casAreas === 'all'}
                          onChange={(e) =>
                            setDraft((prev) => ({
                              ...prev,
                              casAreas: e.target.checked ? 'all' : [...casAreaIds],
                            }))
                          }
                        />
                        <span>Semua area, termasuk area baru</span>
                      </label>
                      {draft.casAreas !== 'all' && (
                        <div
                          className="check-grid"
                          role="group"
                          aria-label="Area Compressed Air Supply"
                          aria-describedby={accessDiff?.casAreasError ? casErrorId : undefined}
                        >
                          {casAreas.map(({ id, label }) => {
                            const selected = draft.casAreas as CasAreaId[];
                            return (
                              <label key={id} className="admin-check-tile">
                                <input
                                  type="checkbox"
                                  checked={selected.includes(id)}
                                  onChange={() =>
                                    setDraft((prev) => {
                                      const current = prev.casAreas === 'all' ? [] : prev.casAreas;
                                      return {
                                        ...prev,
                                        casAreas: current.includes(id)
                                          ? current.filter((a) => a !== id)
                                          : casAreaIds.filter((a) => a === id || current.includes(a)),
                                      };
                                    })
                                  }
                                />
                                <span>{label}</span>
                              </label>
                            );
                          })}
                        </div>
                      )}
                      {accessDiff?.casAreasError && (
                        <p className="error-text" id={casErrorId} role="alert">
                          {accessDiff.casAreasError}
                        </p>
                      )}
                    </div>
                  )}

                  {grantErrors['compressed-air'] && (
                    <p className="error-text" role="alert">
                      {grantErrors['compressed-air']}
                    </p>
                  )}
                </section>
              </div>

              <div className="admin-sheet-footer">
                <span className="fine">
                  {accessDiff?.isDirty
                    ? `${accessDiff.changedApps.length} aplikasi belum disimpan`
                    : 'Tidak ada perubahan akses'}
                </span>
                <div className="admin-sheet-footer-actions">
                  <Button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setDraft(draftFromUser(user));
                      setGrantErrors({});
                      setGrantBannerError('');
                    }}
                    disabled={!accessDiff?.isDirty || savingKey !== null}
                  >
                    Reset
                  </Button>
                  <Button
                    type="button"
                    className="primary"
                    busy={savingKey === 'grants'}
                    disabled={!accessDiff?.isDirty || !accessDiff.isValid || savingKey !== null}
                    onClick={() => void handleSaveGrants()}
                  >
                    Simpan perubahan akses
                  </Button>
                </div>
              </div>
            </>
          ) : (
            <div className="admin-account-stack">
              {/* Identitas */}
              <form className="admin-grant-card form-stack" onSubmit={(e) => void handleSaveProfile(e)}>
                <h3>Identitas pengguna</h3>
                {profileError && (
                  <p className="notice error" role="alert">
                    {profileError}
                  </p>
                )}
                <label>
                  Nama lengkap
                  <Input
                    name="name"
                    value={profileName}
                    onChange={(e) => setProfileName(e.target.value)}
                    minLength={2}
                    maxLength={100}
                    required
                  />
                </label>
                <label>
                  Jabatan
                  <Input
                    name="position"
                    value={profilePosition}
                    onChange={(e) => setProfilePosition(e.target.value)}
                    maxLength={100}
                    placeholder="Belum diisi"
                  />
                </label>
                <div className="read-only">
                  <span className="muted">Email login: </span>
                  <strong className="code-text">{user.email}</strong>
                  <small className="admin-email-note muted">
                    Email berfungsi sebagai identitas masuk dan tidak diubah dari halaman ini.
                  </small>
                </div>
                <div className="admin-card-actions">
                  <Button
                    type="submit"
                    className="primary small"
                    busy={savingKey === 'profile'}
                    disabled={!profileDirty || savingKey !== null}
                  >
                    Simpan identitas
                  </Button>
                </div>
              </form>

              {/* Status akun & Admin Portal */}
              <form className="admin-grant-card form-stack" onSubmit={(e) => void handleSaveAccess(e)}>
                <h3>Status akun & peran portal</h3>
                {accessError && (
                  <p className="notice error" role="alert">
                    {accessError}
                  </p>
                )}
                <label className="admin-toggle-row">
                  <input
                    type="checkbox"
                    name="active"
                    checked={activeState}
                    disabled={isLastActiveAdmin}
                    onChange={(e) => setActiveState(e.target.checked)}
                  />
                  <span>
                    <strong>Akun aktif</strong>
                    <small>Izinkan pengguna masuk dan mengakses aplikasi yang diberi grant.</small>
                  </span>
                </label>
                <label className="admin-toggle-row">
                  <input
                    type="checkbox"
                    name="portalAdmin"
                    checked={portalAdminState}
                    disabled={isLastActiveAdmin}
                    onChange={(e) => setPortalAdminState(e.target.checked)}
                  />
                  <span>
                    <strong>Admin sistem</strong>
                    <small>Dapat mengelola pengguna, hak akses aplikasi, dan status aplikasi.</small>
                  </span>
                </label>

                {isLastActiveAdmin ? (
                  <p className="fine muted">
                    Admin sistem aktif terakhir tidak dapat dinonaktifkan atau dicabut perannya.
                  </p>
                ) : isSelf && (!activeState || !portalAdminState) ? (
                  <p className="notice error" role="status">
                    Ini akun Anda sendiri. Menyimpan perubahan ini akan langsung mengeluarkan Anda dari
                    halaman admin.
                  </p>
                ) : (
                  <p className="fine muted">
                    Menonaktifkan akun atau mengubah status Admin sistem akan langsung mengakhiri semua sesi
                    pengguna.
                  </p>
                )}

                <div className="admin-card-actions">
                  <Button
                    type="submit"
                    className="primary small"
                    busy={savingKey === 'access'}
                    disabled={!statusDirty || isLastActiveAdmin || savingKey !== null}
                  >
                    Simpan status
                  </Button>
                </div>
              </form>

              {/* Reset password */}
              <form className="admin-danger-box form-stack" onSubmit={(e) => void handleResetPassword(e)}>
                <h3>Reset password sementara</h3>
                {isSelf && (
                  <p className="fine">
                    Ini akun Anda sendiri. Mereset password akan mengakhiri sesi Anda saat ini.
                  </p>
                )}
                {passwordError && (
                  <p className="notice error" role="alert">
                    {passwordError}
                  </p>
                )}

                {resetCredential && (
                  <div className="admin-credential-box">
                    <div className="admin-credential-head">
                      <strong>Password baru siap diserahkan</strong>
                      <span className="badge orange">Tampil sekali</span>
                    </div>
                    <p className="code-text">{resetCredential}</p>
                    <div className="inline">
                      <Button
                        type="button"
                        className="secondary small"
                        onClick={() =>
                          void copyResetText(
                            buildCredentialCopyText(user.name, user.email, resetCredential),
                            'all',
                          )
                        }
                      >
                        <Icon name={copiedReset === 'all' ? 'check' : 'copy'} />
                        {copiedReset === 'all' ? 'Tersalin' : 'Salin info login'}
                      </Button>
                      <Button
                        type="button"
                        className="ghost small"
                        onClick={() => void copyResetText(resetCredential, 'password')}
                      >
                        {copiedReset === 'password' ? 'Password tersalin' : 'Salin password'}
                      </Button>
                    </div>
                  </div>
                )}

                <div className="admin-field-block">
                  <div className="admin-field-head">
                    <label htmlFor={`reset-pw-${user.id}`}>Password sementara baru</label>
                    <Button
                      type="button"
                      className="secondary small"
                      onClick={() => setNewPassword(generateTemporaryPassword(16))}
                      disabled={savingKey !== null}
                    >
                      Buat acak
                    </Button>
                  </div>
                  <Input
                    id={`reset-pw-${user.id}`}
                    name="password"
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    autoComplete="new-password"
                    required
                    minLength={12}
                    maxLength={128}
                    aria-describedby={pwHintId}
                  />
                  <small id={pwHintId} className="muted">
                    Minimal 12 karakter (saat ini {newPassword.length}). Seluruh sesi pengguna akan dicabut
                    dan password wajib diganti setelah login.
                  </small>
                </div>

                <div className="admin-card-actions">
                  <Button
                    type="submit"
                    className="danger small"
                    busy={savingKey === 'password'}
                    disabled={savingKey !== null}
                  >
                    Reset password pengguna
                  </Button>
                </div>
              </form>

              {yolo.active && (
                <div className="yolo-danger-zone">
                  <div className="yolo-danger-zone-head">
                    <strong>YOLO-MODE Akun</strong>
                    <span className="yolo-badge-pill">
                      <Icon name="bolt" />
                      YOLO
                    </span>
                  </div>
                  {yoloError && (
                    <p className="notice error" role="alert">
                      {yoloError}
                    </p>
                  )}
                  <form
                    className="form-stack"
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setYoloBusy(true);
                      setYoloError('');
                      try {
                        await adminYoloPatch(`yolo/users/${user.id}`, { email: yoloEmail });
                        await onRefresh();
                        onToast('Email pengguna diperbarui (YOLO).');
                      } catch (err) {
                        setYoloError((err as Error).message);
                      } finally {
                        setYoloBusy(false);
                      }
                    }}
                  >
                    <label>
                      Edit paksa Email login
                      <Input
                        type="email"
                        required
                        value={yoloEmail}
                        disabled={yoloBusy}
                        onChange={(e) => setYoloEmail(e.target.value)}
                      />
                    </label>
                    <div className="yolo-danger-actions">
                      <Button
                        type="submit"
                        className="secondary small"
                        busy={yoloBusy}
                        disabled={yoloEmail.trim().toLowerCase() === user.email.toLowerCase()}
                      >
                        Simpan email
                      </Button>
                      <Button
                        type="button"
                        className="secondary small"
                        disabled={yoloBusy}
                        onClick={async () => {
                          setYoloBusy(true);
                          setYoloError('');
                          try {
                            await adminYoloPatch(`yolo/users/${user.id}`, {
                              mustChangePassword: !user.mustChangePassword,
                            });
                            await onRefresh();
                            onToast(
                              user.mustChangePassword
                                ? 'Bypass wajib ganti password diaktifkan.'
                                : 'Pengguna ditandai wajib ganti password.',
                            );
                          } catch (err) {
                            setYoloError((err as Error).message);
                          } finally {
                            setYoloBusy(false);
                          }
                        }}
                      >
                        {user.mustChangePassword
                          ? 'Bypass wajib ganti password'
                          : 'Paksa wajib ganti password'}
                      </Button>
                      <Button
                        type="button"
                        className="secondary small"
                        disabled={yoloBusy}
                        onClick={async () => {
                          setYoloBusy(true);
                          setYoloError('');
                          try {
                            const res = await adminYoloPost<{ revokedCount: number }>(
                              'yolo/users/revoke-sessions',
                              { ids: [user.id] },
                            );
                            onToast(`${res.revokedCount} sesi aktif dicabut.`);
                          } catch (err) {
                            setYoloError((err as Error).message);
                          } finally {
                            setYoloBusy(false);
                          }
                        }}
                      >
                        Cabut sesi aktif
                      </Button>
                      <Button
                        type="button"
                        className="danger small"
                        disabled={yoloBusy || isSelf || isLastActiveAdmin}
                        onClick={async () => {
                          setYoloBusy(true);
                          setYoloError('');
                          setDeleteError('');
                          try {
                            const preview = await adminYoloPost<YoloImpactPreview>(
                              'yolo/users/preview-delete',
                              { ids: [user.id] },
                            );
                            setDeletePreview(preview);
                          } catch (err) {
                            setYoloError((err as Error).message);
                          } finally {
                            setYoloBusy(false);
                          }
                        }}
                      >
                        <Icon name="trash" />
                        Hapus pengguna permanen
                      </Button>
                    </div>
                  </form>
                </div>
              )}
            </div>
          )}
        </div>
      )}
      <YoloConfirmDialog
        open={!!deletePreview && !!user}
        onClose={() => !yoloBusy && setDeletePreview(null)}
        onConfirm={async () => {
          if (!user) return;
          setYoloBusy(true);
          setDeleteError('');
          try {
            await adminYoloPost('yolo/users/delete', { ids: [user.id] });
            setDeletePreview(null);
            onClose();
            await onRefresh();
            onToast(`Pengguna ${user.name} dihapus permanen.`);
          } catch (err) {
            setDeleteError((err as Error).message);
          } finally {
            setYoloBusy(false);
          }
        }}
        busy={yoloBusy}
        error={deleteError}
        title={`Hapus permanen ${user?.name ?? ''}?`}
        description={deletePreview?.summary}
        impacts={deletePreview?.impacts}
        warnings={deletePreview?.warnings}
        requireTyped={requiresTypedYoloConfirmation({
          count: 1,
          heavyCascade: deletePreview?.heavyCascade,
        })}
      />
    </Overlay>
  );
}
