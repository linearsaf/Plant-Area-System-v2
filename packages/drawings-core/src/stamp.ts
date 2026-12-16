import {
  AppError,
  clampStampPlacement,
  computeStampDimensions,
  defaultStampPlacement,
  type Identity,
  type StampScale,
  type StampSlotSuggestion,
} from '@plant/contracts';
import { revisionFile } from './drawings';
import { rustPdfPipelineEnabled } from './config';
import { stagedFileForOwner } from './files';
import { getPage1VisualSize, serialPdfJob } from './pdf';
import {
  fetchPage1VisualSizeViaRenderer,
  rendererBaseUrl,
  suggestStampSlot,
  type RendererFile,
} from './renderer';
import { withStorage, type Storage } from './storage';

export async function readStampSource(file: RendererFile, storage?: Storage) {
  return withStorage(async (s) => {
    const object = await s.get(file.storageKey);
    return Buffer.from(await new Response(object.body).arrayBuffer());
  }, storage);
}

export async function resolveStampPlacement(
  file: RendererFile,
  { widthPt: pageWidthPt, heightPt: pageHeightPt }: { widthPt: number; heightPt: number },
  scale: StampScale,
  search = true,
): Promise<StampSlotSuggestion> {
  const { widthPt, heightPt } = computeStampDimensions(pageWidthPt, pageHeightPt, scale);
  const slot = search ? await suggestStampSlot(file, widthPt, heightPt) : null;
  // PDFium and the final PDF must be using the same visible page box.
  const aligned =
    slot &&
    Math.abs(slot.pageWidthPt - pageWidthPt) < 0.5 &&
    Math.abs(slot.pageHeightPt - pageHeightPt) < 0.5;
  const placement = aligned
    ? clampStampPlacement({ x: slot.x, y: slot.y, scale }, pageWidthPt, pageHeightPt)
    : defaultStampPlacement(pageWidthPt, pageHeightPt, scale);
  return {
    ...placement,
    widthPt,
    heightPt,
    pageWidthPt,
    pageHeightPt,
    source: aligned ? 'auto' : 'fallback',
    clear: aligned ? slot.clear : false,
  };
}

export async function suggestStampPlacementForFile(
  actor: Identity,
  target: { kind: 'upload' | 'revision'; id: string },
  scale: StampScale,
  search = true,
) {
  const file =
    target.kind === 'upload'
      ? await stagedFileForOwner(actor, target.id)
      : (await revisionFile(actor, target.id, 'view')).file;
  if (file.kind !== 'pdf') throw new AppError(404, 'PDF tidak ditemukan.');
  const visual =
    (rustPdfPipelineEnabled() && rendererBaseUrl() && process.env.SERVICE_TOKEN
      ? await fetchPage1VisualSizeViaRenderer(file)
      : null) ?? (await serialPdfJob(async () => getPage1VisualSize(await readStampSource(file))));
  return resolveStampPlacement(file, visual, scale, search);
}
