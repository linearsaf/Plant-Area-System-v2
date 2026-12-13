'use client';
import { useEffect, useState } from 'react';
import { IMAGE_MAX_PER_ITEM } from '@plant/contracts';
import { Button, FileDrop } from '@plant/ui';
import { compressImage } from './compress-image';

type Item = { fileId: string; name: string };
const MAX = IMAGE_MAX_PER_ITEM;
const MAX_BYTES = 25 * 1024 * 1024;
const TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/**
 * Unggah maksimal 10 gambar JPEG/PNG/WebP (≤ 25 MB) sebagai lampiran. Gambar dikecilkan ke WebP di
 * browser lebih dulu; server memeriksa magic bytes dan menyimpan WebP ≤ 2560 px beserta thumbnail.
 */
export function ImageUpload({
  onChange,
  label = 'Lampiran gambar (opsional)',
}: {
  onChange: (ids: string[]) => void;
  label?: string;
}) {
  const [items, setItems] = useState<Item[]>([]),
    [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  useEffect(() => onChange(items.map((i) => i.fileId)), [items, onChange]);
  async function add(list: FileList | null) {
    if (!list) return;
    setError('');
    const files = [...list].slice(0, MAX - items.length);
    if (list.length > files.length) setError(`Maksimal ${MAX} gambar.`);
    try {
      for (const [index, original] of files.entries()) {
        if (!TYPES.includes(original.type))
          throw Error(`${original.name}: gunakan JPEG, PNG atau WebP. SVG tidak diterima.`);
        if (original.size > MAX_BYTES) throw Error(`${original.name}: melebihi 25 MB.`);
        const step = files.length > 1 ? ` ${index + 1}/${files.length}` : '';
        setBusy(`Memproses gambar${step}…`);
        const file = await compressImage(original);
        setBusy(`Mengunggah gambar${step}…`);
        const r = await fetch('/drawings/api/uploads?kind=image', {
          method: 'POST',
          headers: { 'Content-Type': file.type, 'X-File-Name': encodeURIComponent(file.name) },
          body: file,
        });
        const body = await r.json().catch(() => ({}));
        if (r.status !== 201) throw Error(body.error || 'Unggahan gambar gagal.');
        setItems((v) => [...v, { fileId: body.fileId, name: body.name }]);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  return (
    <div className="form-stack">
      <FileDrop
        label={label}
        hint={
          busy ||
          (items.length >= MAX
            ? `Batas ${MAX} gambar tercapai. Hapus satu untuk mengganti.`
            : `Pilih atau tarik gambar ke sini · maks. ${MAX}, JPEG/PNG/WebP ≤ 25 MB`)
        }
        accept="image/jpeg,image/png,image/webp"
        multiple
        disabled={!mounted || !!busy || items.length >= MAX}
        onFiles={(files) => void add(files)}
      />
      {error && (
        <p className="notice error" role="alert">
          {error}
        </p>
      )}
      {!!items.length && (
        <ul className="attachment-list">
          {items.map((i) => (
            <li key={i.fileId}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`/drawings/api/uploads/${i.fileId}/file?variant=thumb`}
                alt={i.name}
                width={72}
                height={72}
              />
              <Button
                type="button"
                className="small secondary attachment-remove"
                aria-label={`Hapus ${i.name}`}
                onClick={() => setItems((v) => v.filter((x) => x.fileId !== i.fileId))}
              >
                Hapus
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
