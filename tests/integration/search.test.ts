import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from '@cantoo/pdf-lib';
import { desc, eq, inArray } from 'drizzle-orm';
import {
  authSchema,
  closeAuthDb,
  getAuthDb,
  getSearchSettings,
  resetSearchSettings,
  saveSearchSettings,
} from '@plant/auth-core';
import {
  closeConsumablesDb,
  consumablesOutboxStats,
  consumablesSchema,
  flushConsumablesSearchOutbox,
  getConsumablesDb,
  listMaterials,
  reindexConsumablesSearch,
  saveInventory,
  saveMaterial,
} from '@plant/consumables-core';
import { AppError, type DrawingsRole, type Identity } from '@plant/contracts';
import {
  checkRevision,
  closeDrawingsDb,
  createDrawing,
  createMaster,
  createRequest,
  decideApproval,
  drawingDetail,
  drawingsOutboxStats,
  flushDrawingsSearchOutbox,
  listDrawings,
  listMasters,
  listRequests,
  reindexDrawingsSearch,
  stageUpload,
  submitRevision,
  updateMaster,
  type DirectoryPerson,
} from '@plant/drawings-core';
import { defaultSearchSettings, getSearchClient } from '@plant/search-core';

if (
  process.env.TEST_DATABASE !== '1' ||
  !process.env.AUTH_DATABASE_URL?.includes('127.0.0.1:13306') ||
  !process.env.CONSUMABLES_DATABASE_URL?.includes('127.0.0.1:13306') ||
  !process.env.DRAWINGS_DATABASE_URL?.includes('127.0.0.1:13306')
) {
  throw Error('Integration search tests require the isolated test database on localhost:13306.');
}

if (!process.env.MEILISEARCH_URL) {
  throw Error('MEILISEARCH_URL wajib diatur untuk tests/integration/search.test.ts.');
}

const key = () => randomUUID();
const suffix = randomUUID().slice(0, 6).toUpperCase();

const portalAdmin: Identity = {
  id: randomUUID(),
  name: `Search Portal Admin ${suffix}`,
  email: `search-admin-${suffix}@example.test`,
  position: '',
  portalAdmin: true,
  mustChangePassword: false,
  grants: [
    { appId: 'consumables', role: 'admin' },
    { appId: 'drawings', role: 'admin' },
  ],
};

const nonPortalAdmin: Identity = {
  id: randomUUID(),
  name: `Search Operator ${suffix}`,
  email: `search-op-${suffix}@example.test`,
  position: '',
  portalAdmin: false,
  mustChangePassword: false,
  grants: [{ appId: 'consumables', role: 'viewer' }],
};

function drawingUser(role: DrawingsRole, label: string): Identity {
  return {
    id: randomUUID(),
    name: `${label} ${suffix}`,
    email: `${label}-${suffix}@example.test`,
    position: '',
    portalAdmin: false,
    mustChangePassword: false,
    grants: [{ appId: 'drawings', role }],
  };
}

const dViewer1 = drawingUser('viewer', 'Viewer1');
const dViewer2 = drawingUser('viewer', 'Viewer2');
const dDrafter1 = drawingUser('drafter', 'Drafter1');
const dDrafter2 = drawingUser('drafter', 'Drafter2');
const dLeader = drawingUser('leader', 'Leader');
const dApprover = drawingUser('approver', 'Approver');
const dAdmin = drawingUser('admin', 'Admin');

const directoryPeople: DirectoryPerson[] = [
  dViewer1,
  dViewer2,
  dDrafter1,
  dDrafter2,
  dLeader,
  dApprover,
  dAdmin,
].map((u) => ({
  id: u.id,
  name: u.name,
  position: '',
  role: (u.grants[0] as { role: string }).role,
}));
const directory = async () => directoryPeople;

let tmpDir = '';
const createdMaterialIds: string[] = [];

async function stagedPdf(owner: Identity): Promise<string> {
  const doc = await PDFDocument.create();
  doc.addPage([842, 595]);
  const bytes = await doc.save();
  const path = join(tmpDir, `${randomUUID()}.pdf`);
  await writeFile(path, bytes);
  const staged = await stageUpload(owner, 'pdf', 'search.pdf', 'application/pdf', {
    path,
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    head: Buffer.from(bytes.subarray(0, 64)),
  });
  return staged.fileId;
}

before(async () => {
  const client = getSearchClient('sync');
  if (!client || !(await client.isHealthy())) {
    throw Error(`Meilisearch tidak sehat di ${process.env.MEILISEARCH_URL}`);
  }
  tmpDir = await mkdtemp(join(tmpdir(), 'plant-search-it-'));
  process.env.DRAWINGS_STORAGE_DRIVER = 'fs';
  process.env.DRAWINGS_STORAGE_PATH = join(tmpDir, 'store');
  await reindexConsumablesSearch({ target: 'all', config: defaultSearchSettings() });
  await reindexDrawingsSearch({ target: 'all', config: defaultSearchSettings() });
});

after(async () => {
  try {
    await getConsumablesDb().transaction(async (tx) => {
      await tx.delete(consumablesSchema.audit).where(eq(consumablesSchema.audit.actorId, portalAdmin.id));
      if (createdMaterialIds.length) {
        await tx
          .delete(consumablesSchema.inventory)
          .where(inArray(consumablesSchema.inventory.materialId, createdMaterialIds));
        await tx
          .delete(consumablesSchema.materials)
          .where(inArray(consumablesSchema.materials.id, createdMaterialIds));
      }
    });
    await getAuthDb().delete(authSchema.searchSettings);
    await getAuthDb().delete(authSchema.audit).where(eq(authSchema.audit.actorId, portalAdmin.id));
  } finally {
    await Promise.allSettled([
      rm(tmpDir, { recursive: true, force: true }),
      closeAuthDb(),
      closeConsumablesDb(),
      closeDrawingsDb(),
    ]);
  }
});

test('1. RBAC, draft/WIP visibility, and request owner isolation hold in Meilisearch results', async () => {
  const discipline = (await listMasters()).disciplines.find((d) => d.active)!;
  const wipToken = `WIPONLY${suffix}`;
  const relToken = `RELONLY${suffix}`;

  const wip = await createDrawing(
    dDrafter1,
    {
      number: `SRCH-W-${suffix}`,
      title: `Draft Valve ${wipToken}`,
      hac: '561-BF1',
      disciplineId: discipline.id,
      fileId: await stagedPdf(dDrafter1),
    },
    key(),
  );
  const wipId = (wip.body as { id: string }).id;

  const rel = await createDrawing(
    dDrafter1,
    {
      number: `SRCH-R-${suffix}`,
      title: `Released Damper ${relToken}`,
      hac: '562-BF1',
      disciplineId: discipline.id,
      fileId: await stagedPdf(dDrafter1),
    },
    key(),
  );
  const relBody = rel.body as { id: string; revisionId: string };

  await submitRevision(
    dDrafter1,
    relBody.revisionId,
    { expectedVersion: (await drawingDetail(dDrafter1, relBody.id)).version },
    key(),
  );
  await checkRevision(
    dLeader,
    relBody.revisionId,
    {
      expectedVersion: (await drawingDetail(dLeader, relBody.id)).version,
      decision: 'approve',
      approverL1Id: dApprover.id,
      approverL2Id: null,
    },
    key(),
    directory,
  );
  await decideApproval(
    dApprover,
    1,
    relBody.revisionId,
    { expectedVersion: (await drawingDetail(dApprover, relBody.id)).version, decision: 'approve' },
    key(),
  );

  // Request owned by Viewer1 vs Viewer2
  const reqToken = `REQISOL${suffix}`;
  const req1 = await createRequest(
    dViewer1,
    {
      hac: '561-BF1',
      description: `Permintaan khusus ${reqToken}`,
      purpose: 'Perbaikan jalur bag filter',
      imageIds: [],
    },
    key(),
  );

  await flushDrawingsSearchOutbox();

  await assert.rejects(
    listDrawings(dViewer1, new URLSearchParams({ tab: 'wip', q: wipToken })),
    (e) => e instanceof AppError && e.status === 403,
  );
  const viewerReleasedWip = await listDrawings(
    dViewer1,
    new URLSearchParams({ tab: 'released', q: wipToken }),
  );
  assert.equal(viewerReleasedWip.items.length, 0);

  const viewerFinal = await listDrawings(dViewer1, new URLSearchParams({ tab: 'released', q: relToken }));
  assert.equal(viewerFinal.items.length, 1);
  assert.equal(viewerFinal.items[0]?.id, relBody.id);

  const drafter2Wip = await listDrawings(dDrafter2, new URLSearchParams({ tab: 'wip', q: wipToken }));
  assert.equal(drafter2Wip.items.length, 0);

  const ownerWip = await listDrawings(dDrafter1, new URLSearchParams({ tab: 'wip', q: wipToken }));
  assert.equal(ownerWip.items.length, 1);
  assert.equal(ownerWip.items[0]?.id, wipId);

  const viewer1Reqs = await listRequests(dViewer1, new URLSearchParams({ scope: 'mine', q: reqToken }));
  assert.equal(viewer1Reqs.items.length, 1);

  const viewer2Reqs = await listRequests(dViewer2, new URLSearchParams({ scope: 'mine', q: reqToken }));
  assert.equal(viewer2Reqs.items.length, 0);
});

test('2. Exact-code typo disablement vs Indonesian/English synonyms on Consumables', async () => {
  const matA = await saveMaterial(portalAdmin, {
    mmid: `99100234`,
    description: `Pneumatic Solenoid Actuator Valve ${suffix}`,
    commonName: 'Katup Selenoid',
    aliases: 'katup solenoid 24v',
    unit: 'EA',
    category: 'Pneumatic',
    mrpType: 'PD',
    critical: false,
    packSize: '1.000000',
    active: true,
  });
  createdMaterialIds.push(matA.id!);
  await saveInventory(portalAdmin, { materialId: matA.id!, rack: 'R-91' });

  await flushConsumablesSearchOutbox();

  // Exact numeric MMID matches
  const exactMmid = await listMaterials(portalAdmin, new URLSearchParams({ q: '99100234', active: 'all' }));
  assert.ok(exactMmid.items.some((item) => item.id === matA.id));

  // Digit-typo MMID does NOT falsely match 99100234 because disableOnNumbers=true & disableOnAttributes=['mmid']
  const wrongMmid = await listMaterials(portalAdmin, new URLSearchParams({ q: '99100235', active: 'all' }));
  assert.ok(!wrongMmid.items.some((item) => item.id === matA.id));

  // Synonym ID <-> EN: "kran" resolves "Valve" / "Katup Selenoid" and typo "pnuematic" -> "Pneumatic"
  const synonymRes = await listMaterials(
    portalAdmin,
    new URLSearchParams({ q: `kran ${suffix}`, active: 'all' }),
  );
  assert.ok(synonymRes.items.some((item) => item.id === matA.id));

  const typoRes = await listMaterials(
    portalAdmin,
    new URLSearchParams({ q: `pnuematic ${suffix}`, active: 'all' }),
  );
  assert.ok(typoRes.items.some((item) => item.id === matA.id));
});

test('3. Transactional search_outbox enqueue, flush, and discipline rename fan-out', async () => {
  const customDisc = await createMaster(dAdmin, 'disciplines', { name: `DiscAlpha-${suffix}` });

  const drawing = await createDrawing(
    dAdmin,
    {
      number: `FAN-${suffix}`,
      title: `Fanout Piping ${suffix}`,
      hac: '421-BF1',
      disciplineId: customDisc.id,
      fileId: await stagedPdf(dAdmin),
    },
    key(),
  );
  const drawingId = (drawing.body as { id: string }).id;

  await flushDrawingsSearchOutbox();

  await updateMaster(dAdmin, 'disciplines', customDisc.id, {
    expectedVersion: customDisc.version,
    name: `DiscBetaRenamed-${suffix}`,
  });

  const statsBeforeFlush = await drawingsOutboxStats();
  assert.ok(statsBeforeFlush.pending >= 1);

  const flushed = await flushDrawingsSearchOutbox();
  assert.ok(flushed >= 1);

  const foundRenamed = await listDrawings(
    dAdmin,
    new URLSearchParams({ tab: 'wip', q: `DiscBetaRenamed-${suffix}` }),
  );
  assert.equal(foundRenamed.items.length, 1);
  assert.equal(foundRenamed.items[0]?.id, drawingId);
});

test('4. Zero-downtime reindexConsumablesSearch & reindexDrawingsSearch complete with swapIndexes', async () => {
  const matB = await saveMaterial(portalAdmin, {
    mmid: `REIDX-${suffix}`,
    description: `Bearing Spherical Roller ${suffix}`,
    commonName: 'Laher Drum',
    aliases: 'bantalan bola',
    unit: 'EA',
    category: 'Mechanical',
    mrpType: 'PD',
    critical: false,
    packSize: '1.000000',
    active: true,
  });
  createdMaterialIds.push(matB.id!);
  await saveInventory(portalAdmin, { materialId: matB.id!, rack: 'B-12' });

  const matStats = await reindexConsumablesSearch({ target: 'all', config: defaultSearchSettings() });
  const drwStats = await reindexDrawingsSearch({ target: 'all', config: defaultSearchSettings() });
  assert.ok(matStats.consumables_materials >= 1);
  assert.ok(drwStats.drawings >= 1);

  const consumablesOutbox = await consumablesOutboxStats();
  assert.equal(typeof consumablesOutbox.pending, 'number');
});

test('5. Admin search_settings optimistic locking, 403 RBAC, audit entry, and reset defaults', async () => {
  const initial = await getSearchSettings();
  assert.equal(initial.version, 0);

  await assert.rejects(
    saveSearchSettings(nonPortalAdmin, { expectedVersion: 0, config: initial.config }),
    (e) => e instanceof AppError && e.status === 403,
  );

  const nextConfig = defaultSearchSettings();
  nextConfig.maxTotalHits = 350;
  const saved = await saveSearchSettings(portalAdmin, { expectedVersion: 0, config: nextConfig });
  assert.equal(saved.version, 1);
  assert.equal(saved.config.maxTotalHits, 350);

  await assert.rejects(
    saveSearchSettings(portalAdmin, { expectedVersion: 0, config: nextConfig }),
    (e) => e instanceof AppError && e.status === 409 && e.code === 'VERSION_CONFLICT',
  );

  const [auditRow] = await getAuthDb()
    .select()
    .from(authSchema.audit)
    .where(eq(authSchema.audit.actorId, portalAdmin.id))
    .orderBy(desc(authSchema.audit.createdAt))
    .limit(1);
  assert.equal(auditRow?.action, 'search.settings_updated');

  const reset = await resetSearchSettings(portalAdmin, saved.version);
  assert.equal(reset.version, 2);
  assert.equal(reset.config.maxTotalHits, defaultSearchSettings().maxTotalHits);
});

test('6. Graceful PostgreSQL fallback works when MEILISEARCH_URL is absent', async () => {
  const matC = await saveMaterial(portalAdmin, {
    mmid: `FALLBACK-${suffix}`,
    description: `Grease Lithium High Temp ${suffix}`,
    commonName: 'Gemuk',
    aliases: '',
    unit: 'KG',
    category: 'Lubricant',
    mrpType: 'PD',
    critical: false,
    packSize: '1.000000',
    active: true,
  });
  createdMaterialIds.push(matC.id!);

  const prevUrl = process.env.MEILISEARCH_URL;
  delete process.env.MEILISEARCH_URL;
  try {
    const res = await listMaterials(
      portalAdmin,
      new URLSearchParams({ q: `FALLBACK-${suffix}`, active: 'all' }),
    );
    assert.ok(res.items.some((item) => item.id === matC.id));
  } finally {
    if (prevUrl) process.env.MEILISEARCH_URL = prevUrl;
  }
});
