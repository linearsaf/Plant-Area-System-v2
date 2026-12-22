'use client';
import { useEffect, useState } from 'react';
import { Breadcrumbs, Icon, type BreadcrumbItem } from '@plant/ui';

/**
 * Judul detail: Drawing Name sebagai judul tetap (selaras dengan daftar), Drawing Number · Rev
 * sebagai baris kedua. Nomor dapat disalin dengan satu ketukan untuk dikutip di WO atau chat.
 */
export function DrawingTitle({
  name,
  number,
  copyValue,
  breadcrumbs,
  children,
}: {
  name: string | null;
  /** Baris nomor yang ditampilkan, termasuk revisi berlaku. */
  number: string;
  /** Drawing Number tanpa revisi; tombol salin hanya tampil bila ada. */
  copyValue?: string | null;
  breadcrumbs?: readonly BreadcrumbItem[];
  children?: React.ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    if (!copyValue) return;
    try {
      await navigator.clipboard.writeText(copyValue);
      setCopied(true);
    } catch {}
  };
  const copyButton = copyValue ? (
    <button
      type="button"
      className="icon-button ghost copy-number"
      aria-label={copied ? 'Drawing No. disalin' : `Salin Drawing No. ${copyValue}`}
      title={copied ? 'Disalin' : 'Salin Drawing No.'}
      onClick={() => void copy()}
    >
      <Icon name={copied ? 'check' : 'copy'} />
    </button>
  ) : null;
  return (
    <div className="heading drawing-heading">
      <div>
        <Breadcrumbs
          items={
            breadcrumbs ?? [
              { label: 'Drawing Control', href: '/drawings' },
              { label: 'Drawing Library', href: '/drawings/library', preferBack: true },
              { label: copyValue || name || 'Detail drawing', code: !!copyValue },
            ]
          }
          fallback={<p className="eyebrow">Drawing Control</p>}
        />
        {name ? (
          <>
            <h1 className="drawing-title">{name}</h1>
            <p className="drawing-number muted">
              <span className="code-text">{number}</span>
              {copyButton}
            </p>
          </>
        ) : (
          <>
            <h1 className="drawing-title drawing-number">
              <span className="code-text">{number}</span>
              {copyButton}
            </h1>
            <p className="muted">Nama drawing belum diisi.</p>
          </>
        )}
        <span className="sr-only" role="status">
          {copied ? 'Drawing No. disalin.' : ''}
        </span>
      </div>
      {children}
    </div>
  );
}
