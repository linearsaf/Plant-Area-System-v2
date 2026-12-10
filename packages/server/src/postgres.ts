import { databaseErrorCode, type YoloSqlExecutor } from '@plant/contracts';
import { sql } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg, { type QueryResult } from 'pg';

export function createPostgresPool(variable: string, errorEvent: string) {
  const connectionString = process.env[variable];
  const url = connectionString && URL.parse(connectionString);
  if (!url || !url.hostname || !['postgresql:', 'postgres:'].includes(url.protocol))
    throw new Error(`${variable} harus berupa URL PostgreSQL.`);
  const pool = new pg.Pool({
    connectionString,
    options: '-c timezone=UTC',
    max: 10,
    connectionTimeoutMillis: 15_000,
    ...(process.env.NODE_ENV === 'development' ? { idleTimeoutMillis: 60_000 } : {}),
  });
  pool.on('error', (error) => {
    console.error(JSON.stringify({ event: errorEvent, code: databaseErrorCode(error) }));
  });
  return pool;
}

export function postgresResultRows({ rows, fields }: QueryResult) {
  for (const { name, dataTypeID } of fields) {
    // Drizzle leaves raw timestamps as strings. Preserve the ISO UTC API contract.
    if (dataTypeID !== pg.types.builtins.TIMESTAMPTZ) continue;
    for (const row of rows) {
      const value = row[name];
      if (typeof value === 'string' || value instanceof Date) row[name] = new Date(value).toISOString();
    }
  }
  return rows;
}

export function postgresWorkbenchExecutor(db: Pick<NodePgDatabase, 'execute'>): YoloSqlExecutor {
  function run(statement: string, params: unknown[]) {
    // Workbench builds this SQL from validated identifiers and positional placeholders.
    const parts = statement.split('?');
    if (parts.length !== params.length + 1) throw new Error('Jumlah parameter Workbench tidak sesuai.');
    const query = sql.raw(parts[0]);
    params.forEach((value, index) => query.append(sql`${value}${sql.raw(parts[index + 1])}`));
    return db.execute(query);
  }
  return {
    dialect: 'postgres',
    async query<T>(statement: string, params: unknown[] = []) {
      return postgresResultRows(await run(statement, params)) as T[];
    },
    async execute(statement: string, params: unknown[] = []) {
      return { affectedRows: (await run(statement, params)).rowCount ?? 0 };
    },
  };
}
