import { AppError } from '@plant/contracts';

export type Cursor = { at: string; id: string };

export function encodeCursor(at: string, id: string) {
  return Buffer.from(JSON.stringify({ at, id })).toString('base64url');
}

export function decodeCursor(value: string | null): Cursor | null {
  if (!value) return null;
  try {
    if (value.length > 256) throw Error();
    const p = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (
      typeof p.at !== 'string' ||
      !Number.isFinite(Date.parse(p.at)) ||
      typeof p.id !== 'string' ||
      !/^[A-Za-z0-9-]{1,64}$/.test(p.id)
    )
      throw Error();
    return p;
  } catch {
    throw AppError.technical(400, 'Cursor tidak valid.');
  }
}
