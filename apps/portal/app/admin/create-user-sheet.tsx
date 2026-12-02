'use client';
import { useEffect, useId, useState } from 'react';
import { Button, Icon, Input, Overlay } from '@plant/ui';
import { adminPost, buildCredentialCopyText, generateTemporaryPassword } from './admin-helpers';

type CreatedAccount = {
  id: string;
  name: string;
  email: string;
  password: string;
};

export function CreateUserSheet({
  open,
  onClose,
  onCreated,
  onOpenAccess,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (user: { id: string; name: string; email: string }) => Promise<void>;
  onOpenAccess: (userId: string) => void;
}) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [position, setPosition] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<CreatedAccount | null>(null);
  const [copiedKey, setCopiedKey] = useState<'all' | 'password' | null>(null);
  const pwHintId = useId();
  const errorId = useId();

  useEffect(() => {
    if (!open) return;
    setName('');
    setEmail('');
    setPosition('');
    setPassword('');
    setBusy(false);
    setError('');
    setCreated(null);
    setCopiedKey(null);
  }, [open]);

  async function copyText(text: string, key: 'all' | 'password') {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((current) => (current === key ? null : current)), 2000);
    } catch {
      setError('Tidak dapat menyalin otomatis. Salin secara manual dari kotak di atas.');
    }
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setError('');
    const trimmedName = name.trim();
    const trimmedEmail = email.trim();
    const trimmedPosition = position.trim();
    if (trimmedName.length < 2) {
      setError('Nama minimal 2 karakter.');
      return;
    }
    if (password.length < 12) {
      setError('Password sementara minimal 12 karakter.');
      return;
    }
    setBusy(true);
    try {
      const res = await adminPost<{ id: string }>('users', {
        name: trimmedName,
        email: trimmedEmail,
        position: trimmedPosition,
        password,
      });
      await onCreated({ id: res.id, name: trimmedName, email: trimmedEmail });
      setCreated({
        id: res.id,
        name: trimmedName,
        email: trimmedEmail,
        password,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gagal membuat akun pengguna.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Overlay
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={created ? 'Akun pengguna dibuat' : 'Tambah pengguna baru'}
      kind="sheet"
      className="admin-sheet"
    >
      {!created ? (
        <form className="admin-sheet-body" onSubmit={(e) => void handleSubmit(e)} noValidate>
          <p className="muted">
            Buat akun login baru untuk karyawan. Setelah akun dibuat, Anda dapat menyalin kredensial sementara
            dan langsung menetapkan hak akses aplikasinya.
          </p>

          {error && (
            <p className="notice error" role="alert" id={errorId}>
              {error}
            </p>
          )}

          <div className="form-stack">
            <label>
              Nama lengkap
              <Input
                name="name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                minLength={2}
                maxLength={100}
                placeholder="Mis. Budi Santoso"
                autoComplete="off"
              />
            </label>

            <label>
              Email perusahaan
              <Input
                name="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                maxLength={254}
                placeholder="nama@perusahaan.com"
                autoComplete="off"
              />
            </label>

            <label>
              Jabatan (opsional)
              <Input
                name="position"
                value={position}
                onChange={(e) => setPosition(e.target.value)}
                maxLength={100}
                placeholder="Mis. Maintenance Technician"
                autoComplete="off"
              />
            </label>

            <div className="admin-field-block">
              <div className="admin-field-head">
                <label htmlFor="create-temp-password">Password sementara</label>
                <Button
                  type="button"
                  className="secondary small"
                  onClick={() => setPassword(generateTemporaryPassword(16))}
                  disabled={busy}
                >
                  Buat acak
                </Button>
              </div>
              <Input
                id="create-temp-password"
                name="password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="new-password"
                required
                minLength={12}
                maxLength={128}
                aria-describedby={pwHintId}
              />
              <small id={pwHintId} className={password.length >= 12 ? 'positive-text' : 'muted'}>
                Minimal 12 karakter (saat ini {password.length}). Pengguna wajib menggantinya saat login
                pertama.
              </small>
            </div>
          </div>

          <div className="admin-sheet-footer">
            <span className="fine">Akun dibuat aktif tanpa akses aplikasi awal.</span>
            <div className="admin-sheet-footer-actions">
              <Button type="button" className="secondary" onClick={onClose} disabled={busy}>
                Batal
              </Button>
              <Button type="submit" className="primary" busy={busy}>
                Buat akun
              </Button>
            </div>
          </div>
        </form>
      ) : (
        <div className="admin-sheet-body">
          <p className="notice" role="status">
            Akun untuk <strong>{created.name}</strong> berhasil dibuat.
          </p>

          <div className="admin-credential-box">
            <div className="admin-credential-head">
              <strong>Kredensial login sementara</strong>
              <span className="badge orange">Tampil sekali</span>
            </div>
            <dl className="admin-credential-list">
              <div>
                <dt>Email</dt>
                <dd className="code-text">{created.email}</dd>
              </div>
              <div>
                <dt>Password sementara</dt>
                <dd className="code-text">{created.password}</dd>
              </div>
            </dl>
            <p className="fine">
              Password sementara hanya ditampilkan satu kali di sini dan wajib diganti saat login pertama.
            </p>
            <div className="inline">
              <Button
                type="button"
                className="secondary small"
                onClick={() =>
                  void copyText(buildCredentialCopyText(created.name, created.email, created.password), 'all')
                }
              >
                <Icon name={copiedKey === 'all' ? 'check' : 'copy'} />
                {copiedKey === 'all' ? 'Info login tersalin' : 'Salin info login'}
              </Button>
              <Button
                type="button"
                className="ghost small"
                onClick={() => void copyText(created.password, 'password')}
              >
                {copiedKey === 'password' ? 'Password tersalin' : 'Salin password'}
              </Button>
            </div>
          </div>

          <div className="admin-sheet-footer">
            <span className="fine">Lanjutkan dengan menetapkan role aplikasi untuk pengguna ini.</span>
            <div className="admin-sheet-footer-actions">
              <Button type="button" className="secondary" onClick={onClose}>
                Selesai
              </Button>
              <Button type="button" className="primary" onClick={() => onOpenAccess(created.id)}>
                Atur hak akses sekarang
                <Icon name="arrow" />
              </Button>
            </div>
          </div>
        </div>
      )}
    </Overlay>
  );
}
