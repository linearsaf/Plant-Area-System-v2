import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Renders compose.yaml with placeholder secrets; no engine or container is needed.
function drivers(env: Record<string, string>) {
  const required = [...readFileSync('compose.yaml', 'utf8').matchAll(/\$\{([A-Z0-9_]+):\?/g)].map(
    ([, name]) => name,
  );
  const dir = mkdtempSync(join(tmpdir(), 'compose-driver-'));
  try {
    const file = join(dir, 'test.env');
    const values = { ...Object.fromEntries(required.map((name) => [name, 'x'])), ...env };
    writeFileSync(
      file,
      Object.entries(values)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(''),
    );
    const childEnv = { ...process.env };
    delete childEnv.DRAWINGS_STORAGE_DRIVER;
    delete childEnv.BACKUP_DRAWINGS_STORAGE_DRIVER;
    const config = JSON.parse(
      execFileSync(
        'docker',
        ['compose', '--env-file', file, '-f', 'compose.yaml', '--profile', '*', 'config', '--format', 'json'],
        { encoding: 'utf8', env: childEnv },
      ),
    );
    return Object.fromEntries(
      ['drawings', 'plant-worker', 'drawings-renderer', 'drawings-ops', 'backup', 'restore'].map(
        (service) => [service, config.services[service].environment.DRAWINGS_STORAGE_DRIVER],
      ),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('backup and restore inherit the Drawing driver by default', () => {
  assert.deepEqual(drivers({ DRAWINGS_STORAGE_DRIVER: 'fs' }), {
    drawings: undefined,
    'plant-worker': 'fs',
    'drawings-renderer': 'fs',
    'drawings-ops': 'fs',
    backup: 'fs',
    restore: 'fs',
  });
  assert.deepEqual(drivers({ DRAWINGS_STORAGE_DRIVER: 's3', BACKUP_DRAWINGS_STORAGE_DRIVER: '' }), {
    drawings: undefined,
    'plant-worker': 's3',
    'drawings-renderer': 's3',
    'drawings-ops': 's3',
    backup: 's3',
    restore: 's3',
  });
});

test('a database-only backup leaves plant-worker and drawings-renderer on fs', () => {
  assert.deepEqual(drivers({ DRAWINGS_STORAGE_DRIVER: 'fs', BACKUP_DRAWINGS_STORAGE_DRIVER: 's3' }), {
    drawings: undefined,
    'plant-worker': 'fs',
    'drawings-renderer': 'fs',
    'drawings-ops': 'fs',
    backup: 's3',
    restore: 's3',
  });
});

test('drawings-ops and search-ops use the plant-worker image', () => {
  const required = [...readFileSync('compose.yaml', 'utf8').matchAll(/\$\{([A-Z0-9_]+):\?/g)].map(
    ([, name]) => name,
  );
  const dir = mkdtempSync(join(tmpdir(), 'compose-ops-'));
  try {
    const file = join(dir, 'test.env');
    writeFileSync(
      file,
      required.map((name) => `${name}=x\n`).join(''),
    );
    const config = JSON.parse(
      execFileSync(
        'docker',
        ['compose', '--env-file', file, '-f', 'compose.yaml', '--profile', '*', 'config', '--format', 'json'],
        { encoding: 'utf8' },
      ),
    );
    assert.match(config.services['drawings-ops'].image, /^plant-worker:/);
    assert.match(config.services['search-ops'].image, /^plant-worker:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
