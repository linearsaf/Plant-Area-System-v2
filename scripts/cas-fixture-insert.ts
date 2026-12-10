import type { Pool } from 'pg';

export async function insertCasFixtureRows(
  pool: Pool,
  table: string,
  columns: readonly string[],
  rows: readonly unknown[][],
) {
  // Callers use fixed table and column names from the fixture schema.
  for (let offset = 0; offset < rows.length; offset += 2000) {
    const batch = rows.slice(offset, offset + 2000);
    const values = batch.map(
      (row, i) => '(' + row.map((_, j) => '$' + (i * columns.length + j + 1)).join(', ') + ')',
    );
    await pool.query(
      'INSERT INTO ' + table + ' (' + columns.join(', ') + ') VALUES ' + values.join(', '),
      batch.flat(),
    );
  }
}
