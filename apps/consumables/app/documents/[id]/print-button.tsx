'use client';
import { useState } from 'react';
import { Button } from '@plant/ui';

export function PrintButton() {
  return (
    <Button
      className="primary"
      onClick={async () => {
        await document.fonts?.ready;
        window.print();
      }}
    >
      Cetak bukti
    </Button>
  );
}

export function DownloadPdfButton({
  documentId,
  documentNumber,
  enabled,
}: {
  documentId: string;
  documentNumber: string;
  enabled: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!enabled) return null;

  const download = async () => {
    setBusy(true);
    setError('');
    let objectUrl = '';
    try {
      const res = await fetch(`/consumables/api/documents/${encodeURIComponent(documentId)}/pdf`, {
        method: 'GET',
        cache: 'no-store',
      });
      if (!res.ok) {
        let msg = 'Gagal membuat PDF. Gunakan tombol Cetak bukti.';
        try {
          const body = (await res.json()) as { error?: string };
          if (body.error) msg = body.error;
        } catch {
          // ignore non-JSON error body
        }
        throw new Error(msg);
      }
      const disposition = res.headers.get('Content-Disposition') ?? '';
      const serverName = /filename="([^"]+)"/.exec(disposition)?.[1];
      const fallback = `${documentNumber.replace(/[^A-Za-z0-9._-]/g, '') || 'r22-document'}.pdf`;
      const blob = await res.blob();
      objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = serverName || fallback;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setBusy(false);
    }
  };

  return (
    <>
      <Button className="secondary" busy={busy} onClick={download}>
        Unduh PDF
      </Button>
      {error && (
        <span className="fine" role="alert" style={{ color: 'var(--danger)' }}>
          {error}
        </span>
      )}
    </>
  );
}
