import { pathToFileURL } from 'node:url';
import { initializeCasCatalog, seedCasMaster } from './postgres-cas';
import { createHash } from 'node:crypto';
import { getTableConfig } from 'drizzle-orm/pg-core';
import mysql from 'mysql2/promise';
import type { Client, QueryResultRow } from 'pg';
import {
  CutoverError,
  databases,
  endpoint,
  isPostgresOnlyTable,
  postgresClient,
  reportFailure,
  takeCutoverLock,
} from './postgres-databases';

const pageSize = 250;
type Row = Record<string, string | number | boolean | null> & QueryResultRow;
type Table = ReturnType<typeof getTableConfig>;
type Column = Table['columns'][number];

const mysqlName = (name: string) => '`' + name.replaceAll('`', '``') + '`';
const pgName = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const sourceTable = (database: string, table: string) => mysqlName(database) + '.' + mysqlName(table);
const targetTable = (table: string) => 'public.' + pgName(table);
const postgresType = (column: Column) => column.getSQLType().split(/[ (]/, 1)[0];

function primaryKey(table: Table) {
  const names = table.primaryKeys[0]?.columns.map((column) => column.name);
  const columns = names
    ? names.map((name) => table.columns.find((column) => column.name === name)!)
    : table.columns.filter((column) => column.primary);
  if (!columns.length) throw new CutoverError('Primary key diperlukan pada ' + table.name + '.');
  return columns;
}

async function checkSource(source: mysql.Connection, database: string, tables: Table[]) {
  const [actual] = await source.query<mysql.RowDataPacket[]>(
    "SELECT TABLE_NAME AS table_name, TABLE_TYPE AS table_type, ENGINE AS engine FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME <> '__drizzle_migrations'",
    [database],
  );
  const expected = new Set(
    tables.filter((table) => !isPostgresOnlyTable(table.name)).map((table) => table.name),
  );
  if (
    actual.length !== expected.size ||
    actual.some(
      (row) => !expected.has(row.table_name) || row.engine !== 'InnoDB' || row.table_type !== 'BASE TABLE',
    )
  )
    throw new CutoverError('Daftar tabel transaksional berbeda pada ' + database + '.');

  const [columns] = await source.query<mysql.RowDataPacket[]>(
    'SELECT TABLE_NAME AS table_name, COLUMN_NAME AS name, DATA_TYPE AS type, COLUMN_TYPE AS sql_type, IS_NULLABLE AS nullable, DATETIME_PRECISION AS datetime_precision, EXTRA AS extra FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ?',
    [database],
  );
  const mappings: Record<string, string[]> = {
    varchar: ['varchar'],
    char: ['char'],
    text: ['text', 'mediumtext'],
    boolean: ['tinyint'],
    integer: ['int'],
    bigint: ['bigint'],
    numeric: ['decimal'],
    timestamp: ['timestamp', 'datetime'],
    date: ['date'],
  };

  for (const table of tables) {
    if (isPostgresOnlyTable(table.name)) continue;
    const actualColumns = columns.filter((column) => column.table_name === table.name);
    // PostgreSQL-only generated columns (e.g. materials.search_text) are computed, never copied.
    const expected = table.columns.filter(
      (column) => !column.generated || actualColumns.some((actual) => actual.name === column.name),
    );
    if (actualColumns.length !== expected.length)
      throw new CutoverError('Jumlah kolom sumber berbeda pada ' + database + '.' + table.name + '.');
    for (const column of expected) {
      const sourceColumn = actualColumns.find((actualColumn) => actualColumn.name === column.name);
      const type = postgresType(column);
      const preciseType = column.getSQLType().split(' COLLATE ', 1)[0].replace(/\s+/g, '');
      if (
        !sourceColumn ||
        !mappings[type]?.includes(sourceColumn.type) ||
        column.notNull !== (sourceColumn.nullable === 'NO') ||
        Boolean(column.generated) !== (sourceColumn.extra === 'STORED GENERATED') ||
        (type === 'timestamp' && sourceColumn.datetime_precision !== 3) ||
        (['varchar', 'char', 'numeric'].includes(type) &&
          preciseType !== sourceColumn.sql_type.replace(/^decimal/, 'numeric').replace(/\s+/g, ''))
      )
        throw new CutoverError(
          'Definisi kolom sumber berbeda pada ' + database + '.' + table.name + '.' + column.name + '.',
        );
    }
  }
}

async function beginTarget(client: Client, tables: Table[]) {
  await client.query('BEGIN');
  const { rows } = await client.query<{ table_name: string }>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'",
  );
  const expected = new Set(tables.map((table) => table.name));
  if (rows.length !== expected.size || rows.some((row) => !expected.has(row.table_name)))
    throw new CutoverError('Baseline PostgreSQL belum cocok dengan daftar tabel yang akan dipindah.');

  const { rows: columns } = await client.query<{
    table_name: string;
    column_name: string;
    is_nullable: string;
    is_generated: string;
  }>(
    "SELECT table_name, column_name, is_nullable, is_generated FROM information_schema.columns WHERE table_schema = 'public'",
  );
  for (const table of tables) {
    const actual = columns.filter((column) => column.table_name === table.name);
    if (
      actual.length !== table.columns.length ||
      table.columns.some(
        (expected) =>
          !actual.some(
            (column) =>
              column.column_name === expected.name &&
              (column.is_nullable === 'NO') === expected.notNull &&
              (column.is_generated === 'ALWAYS') === Boolean(expected.generated),
          ),
      )
    )
      throw new CutoverError('Definisi kolom PostgreSQL berbeda pada ' + table.name + '.');
  }

  const names = tables.map((table) => targetTable(table.name));
  await client.query('LOCK TABLE ' + names.join(', ') + ' IN SHARE ROW EXCLUSIVE MODE NOWAIT');
  for (const name of names) {
    const { rows } = await client.query<{ populated: boolean }>(
      'SELECT EXISTS (SELECT 1 FROM ' + name + ') AS populated',
    );
    if (rows[0]?.populated) throw new CutoverError('Target harus kosong. Tabel berisi data: ' + name + '.');
  }
}

function sourceValue(row: Row, column: Column) {
  const value = row[column.name];
  if (value === null) return null;
  if (postgresType(column) === 'boolean') {
    if (value !== 0 && value !== 1) throw new CutoverError('Nilai boolean sumber di luar 0/1.');
    return value === 1;
  }
  if (postgresType(column) === 'timestamp') return String(value).replace(' ', 'T') + 'Z';
  return value;
}

function pgProjection(column: Column) {
  const name = pgName(column.name);
  switch (postgresType(column)) {
    case 'timestamp':
      return 'to_char(' + name + ' AT TIME ZONE \'UTC\', \'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"\') AS ' + name;
    case 'date':
    case 'char':
      return name + '::text AS ' + name;
    default:
      return name;
  }
}

export async function transferTable(
  source: mysql.Connection,
  target: Client,
  database: string,
  table: Table,
) {
  const key = primaryKey(table);
  const mysqlColumns = table.columns.map((column) => mysqlName(column.name)).join(', ');
  const keyColumns = key.map((column) => mysqlName(column.name)).join(', ');
  const keyParameters = key.map((column) =>
    postgresType(column) === 'bigint' ? 'CAST(? AS DECIMAL(20,0))' : '?',
  );
  const insertable = table.columns.filter((column) => !column.generated);
  const inserts = insertable.map((column) => pgName(column.name)).join(', ');
  const returning = table.columns.map(pgProjection).join(', ');
  const hash = createHash('sha256');
  const identity = (row: Row) => JSON.stringify(key.map((column) => row[column.name]));
  let after: (string | number | boolean | null)[] | undefined;
  let count = 0;

  while (true) {
    const filter = after ? ' WHERE (' + keyColumns + ') > (' + keyParameters.join(', ') + ')' : '';
    const [batch] = await source.query<mysql.RowDataPacket[]>(
      'SELECT ' +
        mysqlColumns +
        ' FROM ' +
        sourceTable(database, table.name) +
        filter +
        ' ORDER BY ' +
        keyColumns +
        ' LIMIT ?',
      [...(after ?? []), pageSize],
    );
    if (!batch.length) break;
    const expected = batch.map((row) =>
      Object.fromEntries(table.columns.map((column) => [column.name, sourceValue(row, column)])),
    );
    const params = expected.flatMap((row) => insertable.map((column) => row[column.name]));
    const placeholders = expected
      .map(
        (_, index) =>
          '(' +
          insertable.map((__, column) => '$' + (index * insertable.length + column + 1)).join(', ') +
          ')',
      )
      .join(', ');
    const { rows } = await target.query<Row>(
      'INSERT INTO ' +
        targetTable(table.name) +
        ' (' +
        inserts +
        ') VALUES ' +
        placeholders +
        ' RETURNING ' +
        returning,
      params,
    );
    const actual = new Map(rows.map((row) => [identity(row), row]));
    if (rows.length !== expected.length)
      throw new CutoverError('Jumlah baris yang dimuat berbeda dari sumber.');
    for (const row of expected) {
      const stored = actual.get(identity(row));
      if (!stored) throw new CutoverError('Primary key target tidak ditemukan.');
      for (const column of table.columns) {
        if (stored[column.name] !== row[column.name])
          throw new CutoverError('Nilai hasil load berbeda pada kolom ' + column.name + '.');
      }
      hash.update(JSON.stringify(table.columns.map((column) => row[column.name])) + '\n', 'utf8');
    }
    count += rows.length;
    after = key.map((column) => batch[batch.length - 1][column.name]);
  }
  return { database, table: table.name, rows: count, sha256: hash.digest('hex') };
}

export async function resetBagIdentity(
  source: mysql.Connection,
  target: Client,
  database = 'plant_bag_filter',
) {
  const [stats] = await source.query<mysql.RowDataPacket[]>(
    "SELECT CAST(AUTO_INCREMENT AS CHAR) AS next_id FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'installations'",
    [database],
  );
  const sourceNext = stats[0]?.next_id;
  if (typeof sourceNext !== 'string' || !/^\d+$/.test(sourceNext))
    throw new CutoverError('Counter installations MySQL tidak tersedia.');
  const { rows } = await target.query<{ next_id: string }>(
    'SELECT (COALESCE(MAX(id), 0)::numeric + 1)::text AS next_id FROM public.installations',
  );
  const rowNext = BigInt(rows[0].next_id);
  const originalNext = BigInt(sourceNext);
  const next = rowNext > originalNext ? rowNext : originalNext;
  if (next > 9_223_372_036_854_775_807n)
    throw new CutoverError('Counter installations di luar rentang identity PostgreSQL.');
  await target.query(
    "SELECT setval(pg_get_serial_sequence('public.installations','id'), $1::bigint, false)",
    [next.toString()],
  );
  return next.toString();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const targets: Client[] = [];
  let source: mysql.Connection | undefined;
  let stage = 'config';
  try {
    const sourceUrl = endpoint('PLANT_MYSQL_SOURCE_URL', ['mysql:']);
    const targetUrl = endpoint('PLANT_POSTGRES_TARGET_URL', ['postgresql:', 'postgres:']);
    source = await mysql.createConnection({
      uri: sourceUrl.toString(),
      connectTimeout: 15_000,
      timezone: 'Z',
      dateStrings: true,
      supportBigNumbers: true,
      bigNumberStrings: true,
      decimalNumbers: false,
    });
    await source.query("SET SESSION time_zone = '+00:00'");
    await source.query('SET SESSION information_schema_stats_expiry = 0');
    await source.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await source.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');

    stage = 'preflight:cas';
    const initializeCas = process.argv.includes('--initialize-cas');
    if (initializeCas) {
      const [grants] = await source.query<mysql.RowDataPacket[]>('SHOW GRANTS FOR CURRENT_USER');
      if (
        !grants.some((row) =>
          /\b(?:ALL PRIVILEGES|SHOW DATABASES)\b.* ON \*\.\*/.test(String(Object.values(row)[0])),
        )
      ) {
        throw new CutoverError(
          'Inisialisasi CAS memerlukan akun baca-saja yang dapat melihat seluruh database sumber (SHOW DATABASES).',
        );
      }
      const [cas] = await source.query<mysql.RowDataPacket[]>(
        "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = 'plant_compressed_air'",
      );
      if (cas.length)
        throw new CutoverError(
          'CAS ditemukan pada sumber. Transfer database yang ada tanpa --initialize-cas.',
        );
    }
    const sourceDatabases = databases.filter(({ name }) => !initializeCas || name !== 'plant_compressed_air');

    for (const database of databases) {
      stage = 'preflight:' + database.name;
      if (sourceDatabases.includes(database)) {
        await checkSource(source, database.name, database.tables.map(getTableConfig));
      }
      const client = postgresClient(targetUrl, database.name);
      targets.push(client);
      await client.connect();
      if (targets.length === 1) await takeCutoverLock(client);
      await beginTarget(client, database.tables.map(getTableConfig));
    }

    const results: Awaited<ReturnType<typeof transferTable>>[] = [];
    for (const [index, database] of sourceDatabases.entries()) {
      for (const table of database.tables
        .map(getTableConfig)
        .filter((table) => !isPostgresOnlyTable(table.name))) {
        stage = 'copy:' + database.name + '.' + table.name;
        results.push(await transferTable(source, targets[index], database.name, table));
      }
    }
    stage = 'identity:plant_bag_filter.installations';
    const installationIdentityNext = await resetBagIdentity(source, targets[1]);
    if (initializeCas) {
      stage = 'initialize:plant_compressed_air';
      await initializeCasCatalog(targets[0]);
      await seedCasMaster(targets[databases.findIndex(({ name }) => name === 'plant_compressed_air')]);
    }
    for (const [index, client] of targets.entries()) {
      stage = 'commit:' + databases[index].name;
      await client.query('COMMIT');
    }
    for (const [index, client] of targets.entries()) {
      stage = 'analyze:' + databases[index].name;
      await client.query('ANALYZE');
    }
    console.log(
      JSON.stringify({
        event: 'postgres.transfer.complete',
        installationIdentityNext,
        casSource: initializeCas ? 'initialized' : 'transferred',
        tables: results,
      }),
    );
  } catch (error) {
    reportFailure('postgres.transfer.failed', stage, error);
  } finally {
    await Promise.allSettled([source?.end(), ...targets.map((target) => target.end())]);
  }
}
