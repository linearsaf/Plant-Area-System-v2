import { z } from 'zod';
import type { ApprovalLevel } from './drawings-workflow';

export const stampScales = ['sm', 'md', 'lg'] as const;
export type StampScale = (typeof stampScales)[number];
export const STAMP_ASPECT_RATIO = 2.75;
export const STAMP_BASE_A3_HEIGHT_PT = 64;
export const STAMP_SCALE_MULTIPLIER = { sm: 0.8, md: 1, lg: 1.25 } as const;
export const drawingVerifyToken = /^[A-Za-z0-9_-]{22,64}$/;

export const stampPlacementSchema = z
  .object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1), scale: z.enum(stampScales) })
  .strict();
export type StampPlacement = z.infer<typeof stampPlacementSchema>;

export type StampSlotSuggestion = StampPlacement & {
  widthPt: number;
  heightPt: number;
  pageWidthPt: number;
  pageHeightPt: number;
  source: 'auto' | 'fallback';
  clear: boolean;
};

export function computeStampDimensions(
  visualWidthPt: number,
  visualHeightPt: number,
  scale: StampScale = 'md',
) {
  const areaFactor = Math.sqrt((visualWidthPt * visualHeightPt) / (1191 * 842));
  const paperFactor = Math.max(0.78, Math.min(1.55, areaFactor));
  const heightPt = Math.min(
    STAMP_BASE_A3_HEIGHT_PT * paperFactor * STAMP_SCALE_MULTIPLIER[scale],
    0.45 * visualHeightPt,
    (0.45 * visualWidthPt) / STAMP_ASPECT_RATIO,
  );
  const shortest = Math.min(visualWidthPt, visualHeightPt);
  const marginPt = Math.min(Math.max(12, 0.02 * shortest), 0.25 * shortest);
  return { heightPt, widthPt: heightPt * STAMP_ASPECT_RATIO, marginPt };
}

export function clampStampPlacement(
  placement: StampPlacement,
  visualWidthPt: number,
  visualHeightPt: number,
): StampPlacement {
  const { widthPt, heightPt, marginPt } = computeStampDimensions(
    visualWidthPt,
    visualHeightPt,
    placement.scale,
  );
  return {
    x: Math.max(marginPt / visualWidthPt, Math.min(placement.x, 1 - (widthPt + marginPt) / visualWidthPt)),
    y: Math.max(marginPt / visualHeightPt, Math.min(placement.y, 1 - (heightPt + marginPt) / visualHeightPt)),
    scale: placement.scale,
  };
}

export function defaultStampPlacement(
  visualWidthPt: number,
  visualHeightPt: number,
  scale: StampScale = 'md',
): StampPlacement {
  return clampStampPlacement({ x: 0, y: 1, scale }, visualWidthPt, visualHeightPt);
}

export type PublicDrawingVerification = {
  drawingId: string;
  number: string | null;
  title: string | null;
  hac: string;
  otherHacs: string[];
  discipline: string | null;
  revisionNo: string;
  drawnBy: string;
  releasedAt: string;
  status: 'valid' | 'obsolete' | 'void';
  voidedAt: string | null;
  latestRevisionNo: string | null;
  latestReleasedAt: string | null;
  approvals: {
    level: ApprovalLevel;
    label: string;
    actorName: string;
    actorRoleLabel: string;
    decidedAt: string;
  }[];
};
