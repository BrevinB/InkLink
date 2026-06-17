// Orchestrates one click-to-identify: sample a few frames, localize+flatten each (OpenCV, with a
// centered card-crop fallback), score by pHash to pick the clearest frame, OCR that one, and fuse.
// Sampling several frames and keeping the best is our cheap "multi-frame voting" against glare/
// motion flicker without paying for OCR on every frame.
import type { IdentifyResult } from '@inklink/shared';
import type { CatalogIndex } from './catalogIndex.js';
import { fuse } from './fuse.js';
import { grabFrame, type GrabbedFrame } from './grabFrame.js';
import { CARD_ASPECT, FLAT_H, FLAT_W, cvReadyWithin, localizeAndFlatten, orbRerank, type Flattened } from './opencv.js';
import { LAND_H, LAND_W } from './cardGeometry.js';

// pHash shortlist size handed to ORB re-rank. Generous: pHash recall on real photos puts the right
// card as deep as ~rank 50 for clean flattens, and ORB re-rank of ~120 candidates is still fast.
const ORB_SHORTLIST = 120;
import { ocrLines } from './ocr.js';
import { toGray32 } from './canvasGray.js';
import { queryPHash } from './phashMatch.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Debug aid: `localStorage.setItem('inklink.dumpframe','1')` downloads the raw captured frame
 *  on each identify, so localization can be tuned against real camera imagery offline. */
function debugDumpFrame(frame: GrabbedFrame): void {
  try {
    if (localStorage.getItem('inklink.dumpframe') !== '1') return;
    console.log(
      `[identify] dump: click at (${Math.round(frame.x)}, ${Math.round(frame.y)}) of ${frame.canvas.width}x${frame.canvas.height}`,
    );
    const a = document.createElement('a');
    a.href = frame.canvas.toDataURL('image/png');
    a.download = `inklink-frame-${Date.now()}.png`;
    a.click();
  } catch {
    /* debug only */
  }
}

/** Fallback when OpenCV finds no quad: take a centered, card-aspect region around the click, warped
 *  into both orientation frames (degraded — no perspective correction — but lets ORB still try). */
function regionCrop(frame: GrabbedFrame): Flattened {
  const fh = frame.canvas.height;
  const h = Math.min(fh * 0.5, frame.canvas.width / CARD_ASPECT);
  const w = h * CARD_ASPECT;
  const sx = Math.max(0, Math.min(frame.canvas.width - w, frame.x - w / 2));
  const sy = Math.max(0, Math.min(frame.canvas.height - h, frame.y - h / 2));
  const make = (cw: number, ch: number) => {
    const c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    c.getContext('2d')!.drawImage(frame.canvas, sx, sy, w, h, 0, 0, cw, ch);
    return c;
  };
  return { portrait: make(FLAT_W, FLAT_H), landscape: make(LAND_W, LAND_H) };
}

interface FrameCandidate {
  flat: Flattened;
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
      if (i === 0) debugDumpFrame(frame);
      console.log(`[identify] frame ${i}: grabbed, running OpenCV…`);
      const cvFlat = await localizeAndFlatten(frame).catch((e) => { console.warn(`[identify] OpenCV failed frame ${i}:`, e); return null; });
      const flat = cvFlat ?? regionCrop(frame);
      console.log(`[identify] frame ${i}: ${cvFlat ? 'cv found card quad' : 'NO quad — crop fallback'}, running pHash…`);
      const gray = toGray32(flat.portrait);
      const nn = queryPHash(gray, 1);
      console.log(`[identify] frame ${i}: pHash topDist=${nn[0]?.distance ?? 64}`);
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
  const cvUp = await cvReadyWithin(4_000);
  if (!cvUp) console.warn('[identify] OpenCV not ready — centered-crop fallback this round');
  console.log('[identify] sampling frames…');
  const frames = await sampleFrames(video, clientX, clientY, opts.frames ?? 3, opts.gapMs ?? 110);
  console.log(`[identify] got ${frames.length} frames, topDists: ${frames.map((f) => f.topDist).join(', ')}`);
  if (frames.length === 0) return null;
  const best = frames.reduce((a, b) => (b.topDist < a.topDist ? b : a));
  console.log(`[identify] best frame topDist: ${best.topDist}`);

  // Two-stage visual match: pHash shortlists candidates (cheap, wide recall), ORB re-ranks them by
  // feature matches (robust to the photo-vs-scan gap). Runs concurrently with OCR.
  const shortlist = queryPHash(best.gray, ORB_SHORTLIST).map((n) => n.cardId);
  const orbPromise = orbRerank(best.flat, shortlist).catch(() => null);

  let ocr: string[] = [];
  try {
    console.log('[identify] starting OCR…');
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('ocr timeout')), 10_000),
    );
    ocr = await Promise.race([ocrLines(best.flat.portrait), timeout]);
    console.log('[identify] OCR lines:', ocr);
  } catch (e) {
    console.warn('[identify] OCR failed/timed out:', e);
  }

  const orb = await orbPromise;
  console.log('[identify] ORB top:', orb?.slice(0, 4).map((o) => `${o.cardId}:${o.good}`).join('  ') ?? 'unavailable');
  const result = fuse(index, { ocrLines: ocr, gray: best.gray, orb });
  console.log('[identify] fuse result:', result);
  return result;
}
