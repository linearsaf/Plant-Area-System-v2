// Parser CSV bersama: manifest impor Drawing Database dan export Google Sheets CAS.

/** Parser CSV RFC 4180: kutip ganda, koma dan baris baru di dalam kutip, BOM di awal. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [],
    field = '',
    quoted = false;
  const source = text.replace(/^﻿/, '');
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (source[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && source[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else field += c;
  }
  if (quoted) throw Error('CSV tidak valid: kutip tidak ditutup.');
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  const [header, ...body] = rows.filter((r) => r.length > 1 || r[0] !== '');
  if (!header) return [];
  return body.map((r, n) => {
    if (r.length !== header.length)
      throw Error(`CSV tidak valid: baris ${n + 2} berisi ${r.length} kolom, seharusnya ${header.length}.`);
    return Object.fromEntries(header.map((name, i) => [name.trim(), r[i]]));
  });
}
