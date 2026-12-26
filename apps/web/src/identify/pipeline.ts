// Orchestrates one click-to-identify: sample a few frames, localize+flatten each (OpenCV, with a
// centered card-crop fallback), score by pHash to pick the clearest frame, OCR that one, and fuse.
// Sampling several frames and keeping the best is our cheap "multi-frame voting" against glare/
// motion flicker without paying for OCR on every frame.
import type { IdentifyResult } from '@inklink/shared';
import type { CatalogIndex } from './catalogIndex.js';
import { fuse, orbIsClear } from './fuse.js';
import { cropAround, grabAroundClick, grabFrame, grabRegion, type GrabbedFrame } from './grabFrame.js';
import { CARD_ASPECT, FLAT_H, FLAT_W, localizeAndFlatten, matcherReadyWithin, orbRerank, type Flattened, type OrbResult } from './opencv.js';
import { LAND_H, LAND_W } from './cardGeometry.js';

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
  roi: GrabbedFrame | null;
  full: GrabbedFrame | null;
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
    // Escalate: localize the click-centred ROI first (isolates the clicked card from neighbours in
    // a cluttered feed), then fall back to localizing the whole frame (handles clean / off-centre
    // clicks where the card extends past the ROI), then a plain centred crop.
    const roi = grabAroundClick(video, clientX, clientY, CLICK_ROI_W, CLICK_ROI_H);
    const full = grabFrame(video, clientX, clientY);
    if (i === 0 && full) debugDumpFrame(full);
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
      out.push({ flat: base, gray, topDist: nn[0]?.distance ?? 64, roi, full });
    }
    if (i < count - 1) await sleep(gapMs);
  }
  return out;
}

export interface IdentifyOptions {
  frames?: number;
  gapMs?: number;
  /** Internal: this is already the second look at a feed that sharpened. */
  finalTry?: boolean;
}

interface MatchOpts {
  /** Surface the top match + alternates even on loose separation (deliberate selection). */
  forgiving?: boolean;
  /** Other ways to crop the card, tried in order only while ORB hasn't settled on an answer. */
  retries?: Array<() => Promise<Flattened | null>>;
}

const FIRST_LOAD_MS = 60_000; // ~26MB on first use, browser-cached after
const CLEAR = 0.6; // confidence ORB gives a match that stands on its own
const SHARPEN_WAIT_MS = 1_500;
const SHARP_ENOUGH_W = 1_280;
const SLOW_SCAN_MS = 2_500;
const FAST_ACCEPT = 0.85; // confidence at/above which we skip waiting on OCR

/** Shared tail. Accuracy first: a whole-catalog ORB scan (no pHash shortlist that might drop the
 *  card), then wait on OCR only if still uncertain. OCR runs concurrently throughout. */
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

  const t = performance.now();
  let orb = await orbRerank(flat, []).catch(() => null);
  // Without wasm SIMD one scan takes seconds, so a retry would cost more than a second click.
  const retries = performance.now() - t < SLOW_SCAN_MS ? (opts.retries ?? []) : [];
  for (const retry of retries) {
    if (!orb || orbIsClear(index, orb)) break;
    const again: OrbResult[] | null = await retry()
      .then((f) => (f ? orbRerank(f, []) : null))
      .catch(() => null);
    if (again && (again[0]?.good ?? 0) > (orb[0]?.good ?? 0)) orb = again;
  }
  console.log(`[identify] whole-catalog ORB took ${Math.round(performance.now() - t)}ms`);
  console.log('[identify] ORB top:', orb?.slice(0, 4).map((o) => `${o.cardId}:${o.good}`).join('  ') ?? 'unavailable');
  const quick = fuse(index, { ocrLines: [], gray, orb, forgiving: opts.forgiving });
  if (quick && quick.confidence >= FAST_ACCEPT) return quick;

  // Still uncertain: let OCR's collector-number / name rescue or disambiguate.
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
  if (!(await matcherReadyWithin(FIRST_LOAD_MS))) console.warn('[identify] card index not loaded — OCR/pHash only this round');
  console.log('[identify] sampling frames…');
  const ts = performance.now();
  const frames = await sampleFrames(video, clientX, clientY, opts.frames ?? 2, opts.gapMs ?? 110);
  console.log(`[identify] sampling+localize took ${Math.round(performance.now() - ts)}ms; topDists: ${frames.map((f) => f.topDist).join(', ')}`);
  if (frames.length === 0) return null;
  const best = frames.reduce((a, b) => (b.topDist < a.topDist ? b : a));
  console.log(`[identify] best frame topDist: ${best.topDist}`);
  // Strict thresholds: an auto-localized click may have cropped badly, so a loose ORB win should
  // surface as low-confidence "did you mean" via the fuse tally, not as an accepted match.
  // The localizers do best when the card fills a good part of the picture, and we don't know how big
  // it is or where on it the click landed, so look again at a few zooms (the ML pass unless noted).
  const { roi, full } = best;
  const zoom = (w: number, h: number) => async () => {
    const crop = full && cropAround(full, w, h);
    return crop && localizeAndFlatten(crop, 0.97, true);
  };
  const retries = [
    zoom(0.25, 0.36),
    zoom(0.5, 0.75),
    async () => full && localizeAndFlatten(full), // edges, whole frame
    zoom(CLICK_ROI_W, CLICK_ROI_H),
    zoom(0.6, 0.9),
    async () => roi && regionCrop(roi),
  ];
  const result = await matchFlattened(best.flat, best.gray, index, { retries });
  if (opts.finalTry || (result && result.confidence >= CLEAR)) return result;
  // Clicking a remote feed asks for its full-resolution layer, which takes a moment to arrive. If
  // the picture has sharpened since we sampled it, look again.
  const sampledWidth = full?.canvas.width ?? 0;
  for (let waited = 0; waited < SHARPEN_WAIT_MS && video.videoWidth <= sampledWidth; waited += 100) {
    if (sampledWidth >= SHARP_ENOUGH_W) return result;
    await sleep(100);
  }
  if (video.videoWidth <= sampledWidth) return result;
  const again = await identifyAt(video, clientX, clientY, index, { ...opts, finalTry: true });
  return (again?.confidence ?? 0) > (result?.confidence ?? 0) ? again : result;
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
  await matcherReadyWithin(FIRST_LOAD_MS);
  const region = grabRegion(video, c0x, c0y, c1x, c1y);
  if (!region) return null;
  // Localize the card within the box (high area cap — the card fills most of the crop), so an
  // angled card is perspective-corrected; fall back to stretching the whole box.
  const cvFlat = await localizeAndFlatten(region, 0.97).catch(() => null);
  const flat = cvFlat ?? wholeToFlattened(region.canvas);
  console.log(`[identify] region: ${cvFlat ? 'quad found in box' : 'using whole box'}`);
  const gray = toGray32(flat.portrait);
  return matchFlattened(flat, gray, index, { forgiving: true });
}
