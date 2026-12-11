import { databaseErrorCode, type YoloSqlExecutor } from '@plant/contracts';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg, { type QueryResult } from 'pg';

export function createPostgresPool(variable: string, errorEvent: string) {
  const connectionString = process.env[variable];
  const url = connectionString && URL.parse(connectionString);
  if (!url || !url.hostname || !['postgresql:', 'postgres:'].includes(url.protocol))
    throw new Error(`${variable} harus berupa URL PostgreSQL.`);
  const pool = new pg.Pool({
    connectionString,
    // Guard rails: a stuck transaction must not hold row locks or block VACUUM (migrations use their own client).
    options: '-c timezone=UTC -c statement_timeout=30s -c idle_in_transaction_session_timeout=60s',
    max: 10,
    connectionTimeoutMillis: 15_000,
    ...(process.env.NODE_ENV === 'development' ? { idleTimeoutMillis: 60_000 } : {}),
  });
  pool.on('error', (error) => {
    console.error(JSON.stringify({ event: errorEvent, code: databaseErrorCode(error) }));
  });
  return pool;
}

/** One lazily opened pool per app database, closed by `close`. */
export function postgresDatabase<S extends Record<string, unknown>>(
  variable: string,
  errorEvent: string,
  cacheKey: string,
  schema: S,
) {
  // Next development recompiles modules; sockets must survive those module instances.
  const development = process.env.NODE_ENV === 'development';
  const cache = globalThis as Record<string, unknown>;
  const create = (client: pg.Pool) => drizzle({ client, schema });
  let pool = development ? (cache[cacheKey] as pg.Pool | undefined) : undefined;
  let db: ReturnType<typeof create> | undefined;
  function getDb() {
    if (!db) {
      pool ??= createPostgresPool(variable, errorEvent);
      if (development) cache[cacheKey] = pool;
      db = create(pool);
    }
    return db;
  }
  return {
    getDb,
    getPool() {
      getDb();
      return pool!;
    },
    async close() {
      await pool?.end();
      if (cache[cacheKey] === pool) delete cache[cacheKey];
      pool = undefined;
      db = undefined;
    },
  };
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
    async query<T>(statement: string, params: unknown[] = []) {
      return postgresResultRows(await run(statement, params)) as T[];
    },
    async execute(statement: string, params: unknown[] = []) {
      return { affectedRows: (await run(statement, params)).rowCount ?? 0 };
    },
  };
}
