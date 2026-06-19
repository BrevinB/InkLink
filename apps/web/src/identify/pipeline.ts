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

// pHash shortlist size handed to ORB re-rank. Generous for recall on real photos (the right card
// can sit ~rank 50-150) while ORB re-rank of ~200 candidates stays well under a second.
const ORB_SHORTLIST = 200;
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

interface MatchOpts {
  /** Scan the whole catalog instead of a pHash shortlist (drag-select; thorough but ~10x slower). */
  matchAll?: boolean;
  /** Surface the top match + alternates even on loose separation (deliberate selection). */
  forgiving?: boolean;
  /** Skip the stage-1 pHash shortlist (its recall is poor on busy/angled cards — go straight to the
   *  whole-catalog scan rather than waste a pass that will miss). */
  skipShortlist?: boolean;
}

const FAST_ACCEPT = 0.85; // confidence at/above which we trust stage 1 and skip the whole-catalog scan

/** Shared tail. Staged for speed: (1) a cheap pHash-shortlist ORB scan — returns immediately if it's
 *  a confident match (the common case, ~0.4s); (2) a whole-catalog ORB scan for recall when the
 *  shortlist is inconclusive or matchAll is forced; (3) wait on OCR only if still uncertain. OCR runs
 *  concurrently throughout. This keeps easy clicks fast while preserving recall on hard ones. */
async function matchFlattened(
  flat: Flattened,
  gray: Uint8Array,
  index: CatalogIndex,
  opts: MatchOpts = {},
): Promise<IdentifyResult | null> {
  const ocrPromise = (async () => {
    try {
      const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('ocr')), 4_000));
      return await Promise.race([ocrLines(flat.portrait), timeout]);
    } catch {
      return [] as string[];
    }
  })();

  let orb: Awaited<ReturnType<typeof orbRerank>> = null;

  // Stage 1 — fast pHash shortlist (skipped when matchAll forces an exhaustive scan, or when pHash
  // recall is known-poor for this flatten).
  if (!opts.matchAll && !opts.skipShortlist) {
    const shortlist = queryPHash(gray, ORB_SHORTLIST).map((n) => n.cardId);
    orb = await orbRerank(flat, shortlist).catch(() => null);
    const quick = fuse(index, { ocrLines: [], gray, orb, forgiving: opts.forgiving });
    if (quick && quick.confidence >= FAST_ACCEPT) {
      console.log('[identify] fast shortlist match:', quick.name, quick.confidence);
      return quick;
    }
  }

  // Stage 2 — whole-catalog scan for recall (busy/angled cards pHash can't shortlist reliably).
  const t2 = performance.now();
  orb = await orbRerank(flat, []).catch(() => null);
  console.log(`[identify] whole-catalog ORB took ${Math.round(performance.now() - t2)}ms`);
  console.log('[identify] ORB top:', orb?.slice(0, 4).map((o) => `${o.cardId}:${o.good}`).join('  ') ?? 'unavailable');
  const quick2 = fuse(index, { ocrLines: [], gray, orb, forgiving: opts.forgiving });
  if (quick2 && quick2.confidence >= FAST_ACCEPT) return quick2;

  // Stage 3 — still uncertain: let OCR's collector-number / name rescue or disambiguate.
  const ocr = await ocrPromise;
  const result = fuse(index, { ocrLines: ocr, gray, orb, forgiving: opts.forgiving });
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
  const ts = performance.now();
  const frames = await sampleFrames(video, clientX, clientY, opts.frames ?? 2, opts.gapMs ?? 110);
  console.log(`[identify] sampling+localize took ${Math.round(performance.now() - ts)}ms; topDists: ${frames.map((f) => f.topDist).join(', ')}`);
  if (frames.length === 0) return null;
  const best = frames.reduce((a, b) => (b.topDist < a.topDist ? b : a));
  console.log(`[identify] best frame topDist: ${best.topDist}`);
  // Always try the cheap pHash shortlist first (it nails clean cards in ~0.2s); only its CONFIDENT
  // result short-circuits, so a busy card that pHash can't shortlist falls through to the (two-stage,
  // fast) whole-catalog scan without risking a wrong fast answer.
  return matchFlattened(best.flat, best.gray, index, { forgiving: true });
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
  return matchFlattened(flat, gray, index, { matchAll: true, forgiving: true });
}
