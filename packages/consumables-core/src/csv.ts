import { AppError } from '@plant/contracts';

export type CsvRow = {
  row: number;
  values: Record<string, string>;
};

export function parseCsvTable<T extends readonly string[]>(contents: string, headers: T): CsvRow[] {
  if (contents.length > 64 * 1024 * 1024) throw new AppError(400, 'CSV maksimal 64 MB.');
  const source = contents.replace(/^\uFEFF/, ''),
    table: string[][] = [];
  let row: string[] = [],
    field = '',
    quoted = false,
    closed = false;
  const finishField = () => {
    row.push(field);
    field = '';
    closed = false;
  };
  const finishRow = () => {
    finishField();
    if (row.some((v) => v.trim())) table.push(row);
    row = [];
  };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c === '"') {
        if (source[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else field += c;
      continue;
    }
    if (c === '"') {
      if (field || closed) throw new AppError(400, 'Tanda petik CSV tidak valid.');
      quoted = true;
    } else if (c === ',') finishField();
    else if (c === '\r' || c === '\n') {
      if (c === '\r' && source[i + 1] === '\n') i++;
      finishRow();
    } else {
      if (closed) throw new AppError(400, 'Karakter setelah penutup petik CSV tidak valid.');
      field += c;
    }
  }
  if (quoted) throw new AppError(400, 'Petik CSV belum ditutup.');
  if (field || row.length || closed) finishRow();
  const header = table.shift()?.map((v) => v.trim());
  if (
    !header ||
    header.length !== headers.length ||
    new Set(header).size !== headers.length ||
    headers.some((h) => !header.includes(h))
  )
    throw new AppError(400, 'Header CSV wajib: ' + headers.join(','));
  if (!table.length || table.length > 100000) throw new AppError(400, 'CSV memerlukan 1–100.000 baris.');
  return table.map((cells, index) => {
    const rowNumber = index + 2;
    if (cells.length !== headers.length)
      throw new AppError(400, `Baris ${rowNumber}: Jumlah kolom tidak sesuai.`);
    const values = Object.fromEntries(header.map((h, i) => [h, cells[i].trim()]));
    if (Object.values(values).some((v) => /[\u0000-\u001f]/.test(v)))
      throw new AppError(400, `Baris ${rowNumber}: Field mengandung karakter kontrol.`);
    return { row: rowNumber, values };
  });
}
