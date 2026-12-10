import { closeConsumablesDb, stockLedgerDifferences } from '@plant/consumables-core';
try {
  const rows = await stockLedgerDifferences();
  console.log(JSON.stringify({ event: 'stock.reconciliation', differences: rows }));
  if (rows.length) process.exitCode = 1;
} catch {
  console.error(
    JSON.stringify({
      event: 'stock.reconciliation.failed',
      error: 'Rekonsiliasi belum dapat diverifikasi. Periksa koneksi database.',
    }),
  );
  process.exitCode = 1;
} finally {
  await closeConsumablesDb();
}
