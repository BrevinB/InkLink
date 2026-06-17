// Orchestrates one click-to-identify: sample a few frames, localize+flatten each (OpenCV, with a
// centered card-crop fallback), score by pHash to pick the clearest frame, OCR that one, and fuse.
// Sampling several frames and keeping the best is our cheap "multi-frame voting" against glare/
// motion flicker without paying for OCR on every frame.
import type { IdentifyResult } from '@inklink/shared';
import type { CatalogIndex } from './catalogIndex.js';
import { fuse } from './fuse.js';
import { grabAroundClick, grabFrame, grabRegion, type GrabbedFrame } from './grabFrame.js';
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

// A click is treated as a small auto-box centred on the click point — proportional to the frame so
// it scales with resolution. Localization runs *inside* this crop (high area cap, since the card
// fills it), which isolates the clicked card from neighbours far better than localizing the whole
// cluttered frame. Generous enough to hold a card + margin at typical framings.
const CLICK_ROI_W = 0.36;
const CLICK_ROI_H = 0.5;

async function sampleFrames(
  video: HTMLVideoElement,
  clientX: number,
  clientY: number,
  count: number,
  gapMs: number,
): Promise<FrameCandidate[]> {
  const out: FrameCandidate[] = [];
  for (let i = 0; i < count; i++) {
    if (i === 0) {
      const full = grabFrame(video, clientX, clientY);
      if (full) debugDumpFrame(full);
    }
    // Escalate: localize the click-centred ROI first (isolates the clicked card from neighbours in
    // a cluttered feed), then fall back to localizing the whole frame (handles clean / off-centre
    // clicks where the card extends past the ROI), then a plain centred crop.
    const roi = grabAroundClick(video, clientX, clientY, CLICK_ROI_W, CLICK_ROI_H);
    const full = grabFrame(video, clientX, clientY);
    let cvFlat: Flattened | null = null;
    let how = 'crop fallback';
    if (roi) {
      cvFlat = await localizeAndFlatten(roi, 0.97).catch(() => null);
      if (cvFlat) how = 'quad in ROI';
    }
    if (!cvFlat && full) {
      cvFlat = await localizeAndFlatten(full).catch(() => null);
      if (cvFlat) how = 'quad in full frame';
    }
    const base = cvFlat ?? (roi ? regionCrop(roi) : full ? regionCrop(full) : null);
    if (base) {
      console.log(`[identify] frame ${i}: ${how}, running pHash…`);
      const gray = toGray32(base.portrait);
      const nn = queryPHash(gray, 1);
      console.log(`[identify] frame ${i}: pHash topDist=${nn[0]?.distance ?? 64}`);
      out.push({ flat: base, gray, topDist: nn[0]?.distance ?? 64 });
    }
    if (i < count - 1) await sleep(gapMs);
  }
  return out;
}

export interface IdentifyOptions {
  frames?: number;
  gapMs?: number;
}

/** Shared tail: ORB re-rank (concurrent with OCR), then fuse into a result. When `matchAll`, ORB
 *  scans the whole catalog (drag-select); otherwise a pHash shortlist bounds the work (one click). */
async function matchFlattened(
  flat: Flattened,
  gray: Uint8Array,
  index: CatalogIndex,
  matchAll = false,
): Promise<IdentifyResult | null> {
  // Two-stage visual match: pHash shortlists candidates (cheap, wide recall), ORB re-ranks them by
  // feature matches (robust to the photo-vs-scan gap). Runs concurrently with OCR. matchAll (drag-
  // select) scans the whole catalog and surfaces the top match + alternates to confirm.
  const shortlist = matchAll ? [] : queryPHash(gray, ORB_SHORTLIST).map((n) => n.cardId);
  const orbPromise = orbRerank(flat, shortlist).catch(() => null);

  let ocr: string[] = [];
  try {
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('ocr timeout')), 10_000),
    );
    ocr = await Promise.race([ocrLines(flat.portrait), timeout]);
  } catch (e) {
    console.warn('[identify] OCR failed/timed out:', e);
  }

  const orb = await orbPromise;
  console.log('[identify] ORB top:', orb?.slice(0, 4).map((o) => `${o.cardId}:${o.good}`).join('  ') ?? 'unavailable');
  const result = fuse(index, { ocrLines: ocr, gray, orb, forgiving: matchAll });
  console.log('[identify] fuse result:', result);
  return result;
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
  const frames = await sampleFrames(video, clientX, clientY, opts.frames ?? 2, opts.gapMs ?? 110);
  console.log(`[identify] got ${frames.length} frames, topDists: ${frames.map((f) => f.topDist).join(', ')}`);
  if (frames.length === 0) return null;
  const best = frames.reduce((a, b) => (b.topDist < a.topDist ? b : a));
  console.log(`[identify] best frame topDist: ${best.topDist}`);
  // A click is an auto-box around the click point, matched with the SAME thoroughness as a drag:
  // whole-catalog ORB + forgiving (surface the top match + alternates). This is what made drag work
  // where click didn't — the difference was the matcher, not the box.
  return matchFlattened(best.flat, best.gray, index, true);
}

/** Stretch an entire canvas (a tight drag-selected region) into both orientation frames. */
function wholeToFlattened(canvas: HTMLCanvasElement): Flattened {
  const make = (w: number, h: number) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d')!.drawImage(canvas, 0, 0, w, h);
    return c;
  };
  return { portrait: make(FLAT_W, FLAT_H), landscape: make(LAND_W, LAND_H) };
}

/**
 * Drag-to-select identify: the user dragged a box around a card. Crop it, try to localize the card
 * quad *within* the box (perspective-correct angled cards), else use the whole box, then match.
 * Robust where one-click auto-detect fails (small / clustered / steeply-angled cards).
 */
export async function identifyRegion(
  video: HTMLVideoElement,
  c0x: number,
  c0y: number,
  c1x: number,
  c1y: number,
  index: CatalogIndex,
): Promise<IdentifyResult | null> {
  await cvReadyWithin(4_000);
  const region = grabRegion(video, c0x, c0y, c1x, c1y);
  if (!region) return null;
  // Localize the card within the box (high area cap — the card fills most of the crop), so an
  // angled card is perspective-corrected; fall back to stretching the whole box.
  const cvFlat = await localizeAndFlatten(region, 0.97).catch(() => null);
  const flat = cvFlat ?? wholeToFlattened(region.canvas);
  console.log(`[identify] region: ${cvFlat ? 'quad found in box' : 'using whole box'}`);
  const gray = toGray32(flat.portrait);
  return matchFlattened(flat, gray, index, true /* exhaustive ORB over the catalog */);
}
