import { AppError, canDraw, type Identity } from '@plant/contracts';
import { getDrawingsDb } from './database';
import { disciplines } from './postgres-schema';
export { getDrawingsDb, getDrawingsPool, closeDrawingsDb } from './database';
export * as drawingsSchema from './postgres-schema';
export * from './yolo';
export {
  enqueueDrawingsSearch,
  flushDrawingsSearchOutbox,
  scheduleDrawingsSearchFlush,
  drawingsOutboxStats,
  reindexDrawingsSearch,
} from './search';
export {
  maxPdfBytes,
  pdfCompressionEnabled,
  rustDirectStorageEnabled,
  rustWarmerEnabled,
  inAppStagedCleanupEnabled,
  storageConfig,
  IMAGE_MAX_BYTES,
  STAGED_TTL_MS,
  type StorageConfig,
} from './config';
export { processPdf, type ProcessedPdf } from './pdf-compress';
export {
  isCleanWebp,
  webpName,
  processImageOffloaded,
  type ProcessedFile,
  type ProcessedImage,
} from './images';
export {
  createStorage,
  getStorage,
  withStorage,
  storageKey,
  thumbKey,
  assertKey,
  FsStorage,
  S3Storage,
  StorageUnavailable,
  type Storage,
  type ByteRange,
} from './storage';
export { validatePdf, detectImage } from './pdf';
export {
  stageUpload,
  stagedFileForOwner,
  cleanupStagedFiles,
  fileObjects,
  serveFile,
  serveImage,
  parseRange,
  contentDisposition,
  requireUpload,
  requireContentType,
  fileNameFromHeader,
  uploadLimit,
  type UploadKind,
  type StagedFile,
} from './files';
export {
  rendererBaseUrl,
  parseRendererTarget,
  rendererEtag,
  serveRendererResponse,
  warmRendererPreview,
  requestQrMatrix,
  suggestStampSlot,
  optimizeImageViaRenderer,
  processPdfViaRenderer,
  stampPdfViaRenderer,
  fetchPage1VisualSizeViaRenderer,
  type RendererFile,
  type RendererTarget,
  type OptimizedImageVariantResult,
  type OptimizedImageResult,
  type ProcessPdfViaRendererResult,
  type StampPdfViaRendererMeta,
  type StampPdfViaRendererResult,
} from './renderer';
export { suggestStampPlacementForFile } from './stamp';
export { getPublicVerification } from './verify';

/** Menolak identitas tanpa grant Drawing Database (403). */
export function requireDrawings(actor: Identity) {
  if (!canDraw(actor, 'read')) throw new AppError(403, 'Akses Drawing Control belum diberikan.');
}

/** Readiness database: memastikan role runtime bisa membaca tabel Drawing Control. */
export async function drawingsDatabaseReady() {
  await getDrawingsDb().select({ id: disciplines.id }).from(disciplines).limit(1);
}

export { listMasters, createMaster, updateMaster, type MasterKind } from './masters';
export {
  createDrawing,
  createLegacyDrawing,
  updateDrawing,
  voidDrawing,
  transferOwner,
  listDrawings,
  libraryOwners,
  drawingTimeline,
  auditList,
  hacSuggestions,
  revisionFile,
  revisionContext,
  type DirectoryPerson,
  type FileIntent,
} from './drawings';
export {
  submitRevision,
  checkRevision,
  decideApproval,
  updateApprovalPlan,
  createRevision,
  cancelRevision,
  drawingDetail,
  listTasks,
  drawingsTaskOverview,
  taskOverviewWindows,
  actionableNotifications,
  attachmentFile,
  approverCandidates,
} from './approval';
export { listNotifications, markNotificationsRead } from './notifications';
export {
  parseCsv,
  legacyImportRow,
  legacyImportKey,
  type LegacyImportRow,
  type LegacyImportOutcome,
} from './legacy-import';
export {
  createRequest,
  reviewRequest,
  drafterDecision,
  cancelRequest,
  listRequests,
  requestDetail,
  requestImage,
} from './requests';
export {
  drawingsDashboard,
  drawingsPortalSummary,
  drawingsPortalTrend,
  drawingsActivity,
  drawingsDiscovery,
} from './summary';
