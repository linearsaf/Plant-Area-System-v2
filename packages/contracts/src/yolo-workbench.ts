import { AppError, databaseErrorCode } from './index';
import type { YoloColumnMeta, YoloRowKey, YoloTableMeta, YoloTablePage } from './yolo';

export type YoloTableSpec = {
  name: string;
  label: string;
  primaryKey: string[];
  defaultSort: { column: string; dir: 'ASC' | 'DESC' };
  searchColumns: string[];
  readOnly?: boolean;
  isAudit?: boolean;
  columns: YoloColumnMeta[];
};

export interface YoloSqlExecutor {
  dialect?: 'postgres';
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  execute(sql: string, params?: unknown[]): Promise<{ affectedRows: number }>;
}

// The raw workbench statements and domain audit must share the same MySQL connection.
interface QueryClient {
  query(statement: string, params: unknown[]): Promise<[unknown, unknown]>;
}
interface WorkbenchConnection extends QueryClient {
  beginTransaction(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  release(): void;
}
export function workbenchExecutor(client: QueryClient): YoloSqlExecutor {
  return {
    async query<T>(statement: string, params: unknown[] = []) {
      const [rows] = await client.query(statement, params);
      return rows as T[];
    },
    async execute(statement: string, params: unknown[] = []) {
      const [res] = await client.query(statement, params);
      return { affectedRows: (res as { affectedRows: number }).affectedRows };
    },
  };
}

export async function workbenchTransaction<C extends WorkbenchConnection, T>(
  pool: { getConnection(): Promise<C> },
  run: (exec: YoloSqlExecutor, connection: C) => Promise<T>,
): Promise<T> {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    try {
      const result = await run(workbenchExecutor(connection), connection);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback();
      throw error;
    }
  } finally {
    connection.release();
  }
}

export function optionalYoloFlag(value: unknown): boolean {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new AppError(400, 'Opsi YOLO harus berupa boolean.');
  return value;
}

const IDENTIFIER_RE = /^[a-z_][a-z0-9_]*$/;

function quoteId(identifier: string, exec: YoloSqlExecutor): string {
  if (!IDENTIFIER_RE.test(identifier)) {
    throw new AppError(400, `Nama kolom atau tabel tidak valid: ${identifier}`);
  }
  const quote = exec.dialect === 'postgres' ? '"' : '`';
  return quote + identifier + quote;
}

export function findTableSpec(specs: readonly YoloTableSpec[], name: string): YoloTableSpec {
  const found = specs.find((spec) => spec.name === name);
  if (!found) throw new AppError(404, 'Tabel tidak ditemukan.');
  return found;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => '\\' + ch);
}

function maskAndNormalizeValue(col: YoloColumnMeta, raw: unknown): unknown {
  if (col.masked) {
    return raw !== null && raw !== undefined && raw !== '' ? '••••••••' : null;
  }
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) return raw.toISOString();
  if (col.type === 'boolean') return Boolean(raw);
  if (col.type === 'number') return typeof raw === 'bigint' ? Number(raw) : Number(raw);
  if (typeof raw === 'bigint') return raw.toString();
  return raw;
}

export function maskWorkbenchRow(spec: YoloTableSpec, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const col of spec.columns) {
    out[col.name] = maskAndNormalizeValue(col, row[col.name]);
  }
  return out;
}

function toMeta(spec: YoloTableSpec, rowCount: number): YoloTableMeta {
  return {
    name: spec.name,
    label: spec.label,
    primaryKey: [...spec.primaryKey],
    ...(spec.readOnly ? { readOnly: true } : {}),
    ...(spec.isAudit ? { isAudit: true } : {}),
    rowCount,
    columns: spec.columns.map((c) => ({ ...c })),
  };
}

export async function listWorkbenchTables(
  specs: readonly YoloTableSpec[],
  exec: YoloSqlExecutor,
): Promise<YoloTableMeta[]> {
  const results: YoloTableMeta[] = [];
  for (const spec of specs) {
    const rows = await exec.query<{ cnt: number | string }>(
      `SELECT COUNT(*) AS cnt FROM ${quoteId(spec.name, exec)}`,
    );
    results.push(toMeta(spec, Number(rows[0]?.cnt ?? 0)));
  }
  return results;
}

export async function browseWorkbenchTable(
  specs: readonly YoloTableSpec[],
  exec: YoloSqlExecutor,
  tableName: string,
  options: { q?: string; page?: number; pageSize?: number } = {},
): Promise<YoloTablePage> {
  const spec = findTableSpec(specs, tableName);
  const page = Number.isInteger(options.page) && (options.page ?? 0) >= 1 ? options.page! : 1;
  const pageSize =
    Number.isInteger(options.pageSize) && (options.pageSize ?? 0) >= 1 && (options.pageSize ?? 0) <= 100
      ? options.pageSize!
      : 25;
  const q = (options.q ?? '').trim();
  if (q.length > 200) throw new AppError(400, 'Kata kunci pencarian maksimal 200 karakter.');

  const whereParts: string[] = [];
  const params: unknown[] = [];
  if (q && spec.searchColumns.length > 0) {
    const like = `%${escapeLike(q)}%`;
    const orParts = spec.searchColumns.map((col) => {
      const meta = spec.columns.find((c) => c.name === col);
      if (!meta) throw new AppError(500, `Kolom pencarian tidak terdaftar: ${col}`);
      params.push(like);
      const castType = exec.dialect === 'postgres' ? 'TEXT' : 'CHAR';
      return `CAST(${quoteId(col, exec)} AS ${castType}) LIKE ?`;
    });
    whereParts.push(`(${orParts.join(' OR ')})`);
  }
  const whereSql = whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : '';

  const countRows = await exec.query<{ cnt: number | string }>(
    `SELECT COUNT(*) AS cnt FROM ${quoteId(spec.name, exec)} ${whereSql}`,
    params,
  );
  const total = Number(countRows[0]?.cnt ?? 0);

  const selectCols = spec.columns.map((c) => quoteId(c.name, exec)).join(', ');
  const sortCol = quoteId(spec.defaultSort.column, exec);
  const sortDir = spec.defaultSort.dir === 'ASC' ? 'ASC' : 'DESC';
  const pkTie = spec.primaryKey
    .filter((pk) => pk !== spec.defaultSort.column)
    .map((pk) => `${quoteId(pk, exec)} ${sortDir}`)
    .join(', ');
  const orderSql = pkTie ? `${sortCol} ${sortDir}, ${pkTie}` : `${sortCol} ${sortDir}`;
  const offset = (page - 1) * pageSize;

  const rawRows = await exec.query<Record<string, unknown>>(
    `SELECT ${selectCols} FROM ${quoteId(spec.name, exec)} ${whereSql} ORDER BY ${orderSql} LIMIT ? OFFSET ?`,
    [...params, pageSize, offset],
  );

  return {
    table: toMeta(spec, total),
    rows: rawRows.map((row) => maskWorkbenchRow(spec, row)),
    total,
    page,
    pageSize,
  };
}

function validateAndCoerceKey(spec: YoloTableSpec, key: unknown): YoloRowKey {
  if (!key || typeof key !== 'object' || Array.isArray(key)) {
    throw new AppError(400, 'Kunci baris tidak valid.');
  }
  const record = key as Record<string, unknown>;
  const keyCols = Object.keys(record);
  if (keyCols.length !== spec.primaryKey.length || spec.primaryKey.some((pk) => !(pk in record))) {
    throw new AppError(400, 'Primary key baris tidak lengkap.');
  }
  const coerced: YoloRowKey = {};
  for (const pk of spec.primaryKey) {
    const col = spec.columns.find((c) => c.name === pk);
    if (!col) throw new AppError(500, `Primary key ${pk} tidak ada di metadata kolom.`);
    const val = record[pk];
    if (col.type === 'number') {
      const n = typeof val === 'number' ? val : Number(val);
      if (!Number.isInteger(n) || n < 0) throw new AppError(400, `Kunci ${pk} harus bilangan bulat.`);
      coerced[pk] = n;
    } else {
      if (typeof val !== 'string' || !val.length) {
        throw new AppError(400, `Kunci ${pk} harus berupa string.`);
      }
      coerced[pk] = val;
    }
  }
  return coerced;
}

function formatUtcMysqlDatetime(date: Date): string {
  return date.toISOString().replace('T', ' ').slice(0, 23);
}

function coerceColumnValue(col: YoloColumnMeta, value: unknown): unknown {
  if (value === null) {
    if (!col.nullable) throw new AppError(400, `Kolom ${col.name} tidak boleh NULL.`);
    return null;
  }
  switch (col.type) {
    case 'boolean': {
      if (typeof value === 'boolean') return value ? 1 : 0;
      if (value === 0 || value === 1 || value === '0' || value === '1') return Number(value);
      if (value === 'true') return 1;
      if (value === 'false') return 0;
      throw new AppError(400, `Kolom ${col.name} harus boolean.`);
    }
    case 'number': {
      const n =
        typeof value === 'number'
          ? value
          : typeof value === 'string' && value.trim() !== ''
            ? Number(value)
            : NaN;
      if (!Number.isInteger(n)) throw new AppError(400, `Kolom ${col.name} harus bilangan bulat.`);
      return n;
    }
    case 'decimal': {
      const s = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : '';
      if (!/^-?\d{1,12}(\.\d{1,6})?$/.test(s)) {
        throw new AppError(400, `Kolom ${col.name} harus angka desimal (maks 12 digit, 6 desimal).`);
      }
      return s;
    }
    case 'datetime': {
      if (typeof value !== 'string' || !value.trim()) {
        throw new AppError(400, `Kolom ${col.name} harus tanggal/waktu ISO yang valid.`);
      }
      const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(value.trim())
        ? value.trim().replace(' ', 'T') + (value.trim().endsWith('Z') ? '' : 'Z')
        : value.trim();
      const ms = Date.parse(normalized);
      if (!Number.isFinite(ms)) throw new AppError(400, `Format tanggal/waktu ${col.name} tidak valid.`);
      return formatUtcMysqlDatetime(new Date(ms));
    }
    case 'date': {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
        throw new AppError(400, `Kolom ${col.name} harus format YYYY-MM-DD.`);
      }
      return value.trim();
    }
    case 'json': {
      const s = typeof value === 'string' ? value : JSON.stringify(value);
      try {
        JSON.parse(s);
      } catch {
        throw new AppError(400, `Kolom ${col.name} harus JSON yang valid.`);
      }
      return s;
    }
    case 'text':
    case 'string': {
      if (typeof value !== 'string') throw new AppError(400, `Kolom ${col.name} harus berupa teks.`);
      if (col.maxLength && value.length > col.maxLength) {
        throw new AppError(400, `Kolom ${col.name} maksimal ${col.maxLength} karakter.`);
      }
      return value;
    }
  }
}

function translateWorkbenchError(err: unknown, operation: 'update' | 'delete' = 'update'): never {
  if (err instanceof AppError) throw err;
  const code = databaseErrorCode(err);
  if (code === 'ER_DUP_ENTRY' || code === '23505') {
    throw new AppError(409, 'Nilai unik sudah digunakan oleh baris lain.');
  }
  if (
    code === 'ER_ROW_IS_REFERENCED_2' ||
    code === 'ER_ROW_IS_REFERENCED' ||
    (code === '23503' && operation === 'delete')
  ) {
    throw new AppError(
      409,
      'Baris masih dirujuk oleh tabel lain (foreign key). Gunakan hapus domain Smart Cascade atau hapus baris anak lebih dulu.',
    );
  }
  if (code === 'ER_NO_REFERENCED_ROW_2' || code === 'ER_NO_REFERENCED_ROW' || code === '23503') {
    throw new AppError(400, 'Nilai referensi foreign key tidak ditemukan.');
  }
  if (code === 'ER_CHECK_CONSTRAINT_VIOLATED' || code === '23514') {
    throw new AppError(400, 'Nilai melanggar batasan tabel (mis. quantity harus >= 0).');
  }
  if (
    code === 'ER_DATA_TOO_LONG' ||
    code === 'ER_TRUNCATED_WRONG_VALUE' ||
    code === 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD' ||
    code === '22001' ||
    code === '22003' ||
    code === '22P02'
  ) {
    throw new AppError(400, 'Format atau panjang nilai tidak valid untuk kolom target.');
  }
  throw err;
}

export const translateWorkbenchMysqlError = translateWorkbenchError;

export async function updateWorkbenchRow(
  specs: readonly YoloTableSpec[],
  exec: YoloSqlExecutor,
  tableName: string,
  input: { key: unknown; patch: unknown },
): Promise<{ updated: true; row: Record<string, unknown> }> {
  const spec = findTableSpec(specs, tableName);
  if (spec.readOnly) throw new AppError(403, `Tabel ${spec.name} bersifat read-only.`);

  const key = validateAndCoerceKey(spec, input.key);
  if (!input.patch || typeof input.patch !== 'object' || Array.isArray(input.patch)) {
    throw new AppError(400, 'Data perubahan tidak valid.');
  }
  const patchRecord = input.patch as Record<string, unknown>;
  const patchEntries = Object.entries(patchRecord);
  if (patchEntries.length === 0) {
    throw new AppError(400, 'Minimal satu kolom harus diubah.');
  }

  const setClauses: string[] = [];
  const setParams: unknown[] = [];
  for (const [colName, rawVal] of patchEntries) {
    const col = spec.columns.find((c) => c.name === colName);
    if (!col) throw new AppError(400, `Kolom ${colName} tidak terdaftar pada tabel ${spec.name}.`);
    if (col.primaryKey || col.readOnly || col.masked || col.generated) {
      throw new AppError(400, `Kolom ${colName} tidak dapat diedit.`);
    }
    setClauses.push(`${quoteId(col.name, exec)} = ?`);
    setParams.push(coerceColumnValue(col, rawVal));
  }

  const whereClauses = spec.primaryKey.map((pk) => `${quoteId(pk, exec)} = ?`);
  const whereParams = spec.primaryKey.map((pk) => key[pk]);

  try {
    await exec.execute(
      `UPDATE ${quoteId(spec.name, exec)} SET ${setClauses.join(', ')} WHERE ${whereClauses.join(' AND ')}`,
      [...setParams, ...whereParams],
    );
    const updatedRows = await exec.query<Record<string, unknown>>(
      `SELECT ${spec.columns.map((c) => quoteId(c.name, exec)).join(', ')} FROM ${quoteId(spec.name, exec)} WHERE ${whereClauses.join(' AND ')}`,
      whereParams,
    );
    if (!updatedRows.length) throw new AppError(404, 'Baris tidak ditemukan.');
    return { updated: true, row: maskWorkbenchRow(spec, updatedRows[0]) };
  } catch (err) {
    translateWorkbenchError(err);
  }
}

export async function deleteWorkbenchRows(
  specs: readonly YoloTableSpec[],
  exec: YoloSqlExecutor,
  tableName: string,
  input: { keys: unknown },
): Promise<{ deletedCount: number; keys: YoloRowKey[] }> {
  const spec = findTableSpec(specs, tableName);
  if (spec.readOnly) throw new AppError(403, `Tabel ${spec.name} bersifat read-only.`);
  if (!Array.isArray(input.keys) || input.keys.length === 0 || input.keys.length > 100) {
    throw new AppError(400, 'Pilih 1 sampai 100 baris untuk dihapus.');
  }
  const coercedKeys = input.keys.map((k) => validateAndCoerceKey(spec, k));

  const singleClause = `(${spec.primaryKey.map((pk) => `${quoteId(pk, exec)} = ?`).join(' AND ')})`;
  const whereSql = coercedKeys.map(() => singleClause).join(' OR ');
  const params = coercedKeys.flatMap((k) => spec.primaryKey.map((pk) => k[pk]));

  try {
    const res = await exec.execute(`DELETE FROM ${quoteId(spec.name, exec)} WHERE ${whereSql}`, params);
    return { deletedCount: res.affectedRows, keys: coercedKeys };
  } catch (err) {
    translateWorkbenchError(err, 'delete');
  }
}
