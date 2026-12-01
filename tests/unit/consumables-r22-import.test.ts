import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppError } from '@plant/contracts';
import { parseR22ManualCsv } from '../../packages/consumables-core/src/r22-manual-import';

const header = 'mmid,description,unit,quantity,sap_unit,pack_size,aliases,reason\n';

test('R22 manual CSV parser accepts initialized, zero, uncounted, BOM, CRLF, aliases, and area/decimal units', () => {
  const csv =
    '\uFEFFreason,unit,mmid,quantity,pack_size,sap_unit,aliases,description\r\n' +
    '"Migrasi awal",EA,R22-LOC-0001,12,,BOX,"kode lama 3, baut m8","Baut sintetis M10"\r\n' +
    ',SET,SYN-002,0,,,,Baut kosong nol\r\n' +
    ',ROLL,SYN-003,,,,,"Packing sintetis tanpa qty"\r\n' +
    ',MM²,SYN-004,1330700.5,12,BOX,,Gasket lembaran\r\n';
  const parsed = parseR22ManualCsv(csv);
  assert.equal(parsed.rows.length, 4);
  assert.equal(parsed.rows[0].mmid, 'R22-LOC-0001');
  assert.equal(parsed.rows[0].quantity, '12.000000');
  assert.equal(parsed.rows[0].sapUnit, 'BOX');
  assert.equal(parsed.rows[0].aliases, 'kode lama 3, baut m8');
  assert.equal(parsed.rows[0].reason, 'Migrasi awal');
  assert.equal(parsed.rows[1].quantity, '0.000000');
  assert.equal(parsed.rows[1].reason, 'Migrasi saldo awal catatan manual R22');
  assert.equal(parsed.rows[3].unit, 'MM²');
  assert.equal(parsed.rows[3].quantity, '1330700.500000');
  assert.equal(parsed.rows[3].packSize, '12.000000');
});

test('R22 manual CSV parser marks empty quantity as uncounted and rejects invalid inputs', () => {
  const validUncounted = header + 'SYN-003,Item belum dihitung,EA,,,,,\n';
  const uncounted = parseR22ManualCsv(validUncounted);
  assert.equal(uncounted.rows[0].quantity, null);

  for (const bad of [
    'mmid,description,unit\nA,B,EA\n',
    header + 'DUP,Satu,EA,1,,,,\nDUP,Dua,EA,2,,,,\n',
    header + ',Tanpa MMID,EA,1,,,,\n',
    header + 'SYN-NEG,Negatif,KG,-1,,,,\n',
    header + 'SYN-FRAC,Count pecah,EA,1.5,,,,\n',
    header + 'SYN-PACK,Pack nol,EA,1,BOX,0,,\n',
    header + 'SYN-BADQ,Qty teks,EA,abc,,,,\n',
    header + `SYN-ALIAS,Alias kepanjangan,EA,1,,,${'x'.repeat(41)},\n`,
  ]) {
    assert.throws(
      () => parseR22ManualCsv(bad),
      (e) => e instanceof AppError && e.status === 400,
    );
  }
});
