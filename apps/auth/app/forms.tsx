'use client';
import { Input, Button } from '@plant/ui';
import { useState } from 'react';
import { safeReturnTo } from '@plant/contracts';

async function checkAuthResponse(response: Response, fallback: string) {
  const result = await response.json().catch(() => null);
  if (response.ok && result?.ok === true) return;
  throw new Error(
    !response.ok && typeof result?.error === 'string' && result.error ? result.error : fallback,
  );
}

export function LoginForm({ returnTo }: { returnTo: string }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  return (
    <form
      method="post"
      className="form-stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        const data = Object.fromEntries(new FormData(e.currentTarget));
        const fallback = 'Belum dapat masuk. Coba lagi.';
        try {
          const response = await fetch('/auth/api/sign-in/email', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data),
          }).catch(() => {
            throw new Error(fallback);
          });
          await checkAuthResponse(response, fallback);
          window.location.replace(safeReturnTo(returnTo));
        } catch (err) {
          setError(err instanceof Error ? err.message : fallback);
          setBusy(false);
        }
      }}
    >
      <label>
        Email
        <Input
          name="email"
          type="email"
          autoComplete="username"
          spellCheck={false}
          required
          maxLength={254}
        />
      </label>
      <label>
        Password
        <Input
          name="password"
          type="password"
          aria-label="Password"
          autoComplete="current-password"
          required
          maxLength={128}
        />
      </label>
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      <Button className="primary" busy={busy}>
        Masuk →
      </Button>
    </form>
  );
}
export function PasswordForm({ temporary, returnTo }: { temporary: boolean; returnTo: string }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  return (
    <form
      method="post"
      className="form-stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError('');
        const data = Object.fromEntries(new FormData(e.currentTarget));
        if (data.newPassword !== data.confirmPassword) {
          setError('Konfirmasi password belum sama.');
          setBusy(false);
          return;
        }
        const fallback =
          'Perubahan password belum dapat dikonfirmasi. Periksa dengan masuk memakai password baru.';
        try {
          const response = await fetch('/auth/manage/password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ currentPassword: data.currentPassword, newPassword: data.newPassword }),
          }).catch(() => {
            throw new Error(fallback);
          });
          await checkAuthResponse(response, fallback);
          const target = safeReturnTo(returnTo);
          const params = new URLSearchParams({ changed: '1' });
          if (target !== '/') params.set('returnTo', target);
          window.location.replace(`/auth/login?${params}`);
        } catch (err) {
          setError(err instanceof Error ? err.message : fallback);
          setBusy(false);
        }
      }}
    >
      <label>
        {temporary ? 'Password sementara' : 'Password saat ini'}
        <Input
          name="currentPassword"
          type="password"
          aria-label={temporary ? 'Password sementara' : 'Password saat ini'}
          autoComplete="current-password"
          required
          maxLength={128}
        />
      </label>
      <label>
        Password baru
        <Input
          name="newPassword"
          type="password"
          aria-label="Password baru"
          autoComplete="new-password"
          required
          minLength={12}
          maxLength={128}
        />
        <small>12–128 karakter.</small>
      </label>
      <label>
        Ulangi password baru
        <Input
          name="confirmPassword"
          type="password"
          aria-label="Ulangi password baru"
          autoComplete="new-password"
          required
          minLength={12}
          maxLength={128}
        />
      </label>
      {error && (
        <p role="alert" className="notice error">
          {error}
        </p>
      )}
      <Button className="primary" busy={busy}>
        Ganti password
      </Button>
      <p className="fine">Seluruh sesi akan diakhiri. Masuk kembali dengan password baru.</p>
    </form>
  );
}
