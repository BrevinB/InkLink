// Orchestrates one click-to-identify: sample a few frames, localize+flatten each (OpenCV, with a
// centered card-crop fallback), score by pHash to pick the clearest frame, OCR that one, and fuse.
// Sampling several frames and keeping the best is our cheap "multi-frame voting" against glare/
// motion flicker without paying for OCR on every frame.
import type { IdentifyResult } from '@inklink/shared';
import type { CatalogIndex } from './catalogIndex.js';
import { fuse } from './fuse.js';
import { grabFrame, type GrabbedFrame } from './grabFrame.js';
import { CARD_ASPECT, FLAT_H, FLAT_W, localizeAndFlatten } from './opencv.js';
import { ocrLines } from './ocr.js';
import { toGray32 } from './canvasGray.js';
import { queryPHash } from './phashMatch.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Fallback when OpenCV finds no quad: take a centered, card-aspect region around the click. */
function regionCrop(frame: GrabbedFrame): HTMLCanvasElement {
  const fh = frame.canvas.height;
  const h = Math.min(fh * 0.5, frame.canvas.width / CARD_ASPECT);
  const w = h * CARD_ASPECT;
  const sx = Math.max(0, Math.min(frame.canvas.width - w, frame.x - w / 2));
  const sy = Math.max(0, Math.min(frame.canvas.height - h, frame.y - h / 2));
  const out = document.createElement('canvas');
  out.width = FLAT_W;
  out.height = FLAT_H;
  out.getContext('2d')!.drawImage(frame.canvas, sx, sy, w, h, 0, 0, FLAT_W, FLAT_H);
  return out;
}

interface FrameCandidate {
  flat: HTMLCanvasElement;
  gray: Uint8Array;
  topDist: number;
}

async function sampleFrames(
  video: HTMLVideoElement,
  clientX: number,
  clientY: number,
  count: number,
  gapMs: number,
): Promise<FrameCandidate[]> {
  const out: FrameCandidate[] = [];
  for (let i = 0; i < count; i++) {
    const frame = grabFrame(video, clientX, clientY);
    if (frame) {
      const flat = (await localizeAndFlatten(frame).catch(() => null)) ?? regionCrop(frame);
      const gray = toGray32(flat);
      const nn = queryPHash(gray, 1);
      out.push({ flat, gray, topDist: nn[0]?.distance ?? 64 });
    }
    if (i < count - 1) await sleep(gapMs);
  }
  return out;
}

export interface IdentifyOptions {
  frames?: number;
  gapMs?: number;
}

export async function identifyAt(
  video: HTMLVideoElement,
  clientX: number,
  clientY: number,
  index: CatalogIndex,
  opts: IdentifyOptions = {},
): Promise<IdentifyResult | null> {
  const frames = await sampleFrames(video, clientX, clientY, opts.frames ?? 3, opts.gapMs ?? 110);
  if (frames.length === 0) return null;
  const best = frames.reduce((a, b) => (b.topDist < a.topDist ? b : a));
  let ocr: string[] = [];
  try {
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('ocr timeout')), 10_000),
    );
    ocr = await Promise.race([ocrLines(best.flat), timeout]);
  } catch {
    /* OCR is best-effort; pHash can carry the match */
  }
  return fuse(index, { ocrLines: ocr, gray: best.gray });
}
