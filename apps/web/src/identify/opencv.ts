// Main-thread side of card localization: a thin RPC wrapper around public/cv-worker.js, where
// OpenCV.js actually lives. Two constraints shape this: (1) opencv's wasm compile on the main
// thread freezes the tab, so all cv work happens in a worker; (2) esbuild's pre-bundle of the
// opencv UMD hangs its evaluation forever, so the worker is a CLASSIC worker served raw from
// public/ that importScripts the untransformed asset (?url keeps it out of the module graph).
// Returns null on any failure or while the worker is still warming — the pipeline falls back to
// a centered crop.
import cvUrl from '@techstark/opencv-js/dist/opencv.js?url';
import orbBinUrl from '@inklink/phash/orb-descriptors?url';
import orbIdxUrl from '@inklink/phash/orb-index?url';
import { FLAT_H, FLAT_W, LAND_H, LAND_W } from './cardGeometry.js';
import type { GrabbedFrame } from './grabFrame.js';

export { CARD_ASPECT, FLAT_H, FLAT_W } from './cardGeometry.js';

export interface OrbResult {
  cardId: string;
  good: number;
}

/** A localized card warped to both orientations: portrait for normal cards, landscape for
 *  Location cards. ORB matches each candidate against the orientation it was indexed in. */
export interface Flattened {
  portrait: HTMLCanvasElement;
  landscape: HTMLCanvasElement;
}

/** Debug kill-switch: `localStorage.setItem('inklink.nocv','1')` skips OpenCV entirely and the
 *  pipeline uses the centered-crop fallback. Useful when the wasm load misbehaves in a browser. */
function cvDisabled(): boolean {
  try {
    return localStorage.getItem('inklink.nocv') === '1';
  } catch {
    return false;
  }
}

interface WorkerReply {
  type?: 'ready' | 'init-error' | 'orb-ready' | 'orb-error' | 'ml-ready' | 'ml-error';
  message?: string;
  id?: number;
  buf?: ArrayBuffer | null;
  width?: number;
  height?: number;
  landBuf?: ArrayBuffer | null;
  landWidth?: number;
  landHeight?: number;
  ranked?: OrbResult[] | null;
}

let worker: Worker | null = null;
let workerReady = false;
let orbReady = false;
let readyResolve: (() => void) | null = null;
const readyPromise = new Promise<void>((r) => {
  readyResolve = r;
});
/** Settles once the worker can match cards, or has failed and never will. */
let matcherSettled: (() => void) | null = null;
const matcherPromise = new Promise<void>((r) => {
  matcherSettled = r;
});
let nextId = 1;
const pending = new Map<number, (msg: WorkerReply) => void>();

function getWorker(): Worker {
  if (!worker) {
    console.log('[cv] starting OpenCV worker (wasm compiles off the UI thread)…');
    // ML card localizer: model is a local app asset; the ort runtime + wasm load from CDN.
    const ortBase = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.19.2/dist/';
    const q =
      `/cv-worker.js?cv=${encodeURIComponent(cvUrl)}&w=${FLAT_W}&h=${FLAT_H}&lw=${LAND_W}&lh=${LAND_H}` +
      `&orbBin=${encodeURIComponent(orbBinUrl)}&orbIdx=${encodeURIComponent(orbIdxUrl)}&orbWasm=${encodeURIComponent('/orb-match.wasm')}` +
      `&mlModel=${encodeURIComponent('/card-segmenter.onnx')}&ortBase=${encodeURIComponent(ortBase)}`;
    worker = new Worker(q);
    worker.onmessage = (e: MessageEvent) => {
      const msg = e.data as WorkerReply;
      if (msg.type === 'ready') {
        workerReady = true;
        readyResolve?.();
        console.log('[cv] OpenCV worker ready');
        return;
      }
      if (msg.type === 'orb-ready') {
        orbReady = true;
        matcherSettled?.();
        console.log(`[cv] ORB descriptors loaded (${msg.message ?? 'opencv'} matcher)`);
        return;
      }
      if (msg.type === 'init-error') {
        console.warn('[cv] OpenCV failed to initialize in the worker:', msg.message);
        matcherSettled?.();
        return;
      }
      if (msg.type === 'orb-error') {
        console.warn('[cv] ORB descriptors failed to load:', msg.message);
        matcherSettled?.();
        return;
      }
      if (msg.type === 'ml-ready') {
        console.log('[cv] ML card localizer ready');
        return;
      }
      if (msg.type === 'ml-error') {
        console.warn('[cv] ML localizer failed to load (using edge fallback):', msg.message);
        return;
      }
      if (msg.id === undefined) return;
      const resolve = pending.get(msg.id);
      if (!resolve) return;
      pending.delete(msg.id);
      resolve(msg);
    };
    worker.onerror = (e) => {
      console.warn('[cv] worker error:', e.message);
      matcherSettled?.();
    };
  }
  return worker;
}

/** Warm the worker (and its wasm compile) ahead of first identify. */
export function warmCv(): void {
  if (cvDisabled()) return;
  getWorker();
}

/** Wait (up to maxMs) for the first-use download of OpenCV and the card index. Without the index
 *  almost nothing can be identified, so a first click should wait for it rather than fail. Returns
 *  early if either failed to load; the pipeline then does what it can with OCR and pHash. */
export async function matcherReadyWithin(maxMs: number): Promise<boolean> {
  if (cvDisabled()) return false;
  getWorker();
  await Promise.race([matcherPromise, new Promise((r) => setTimeout(r, maxMs))]);
  return orbReady;
}

/** True once OpenCV alone is usable (localization, not matching), waiting up to maxMs. */
export async function cvReadyWithin(maxMs: number): Promise<boolean> {
  if (cvDisabled()) return false;
  getWorker();
  if (workerReady) return true;
  await Promise.race([readyPromise, new Promise((r) => setTimeout(r, maxMs))]);
  return workerReady;
}

function imageDataToCanvas(buf: ArrayBuffer, width: number, height: number): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  out.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(buf), width, height), 0, 0);
  return out;
}

/**
 * Localize the card under (frame.x, frame.y) and return it warped to BOTH portrait and landscape
 * frames (ORB matches each candidate against its indexed orientation), or null if no card-shaped
 * quad is found (or the worker isn't ready yet).
 */
export async function localizeAndFlatten(
  frame: GrabbedFrame,
  maxAreaFrac?: number,
  /** Use only the ML localizer — a second opinion when the edge-detected quad matched nothing. */
  skipEdges = false,
): Promise<Flattened | null> {
  if (cvDisabled()) return null;
  const w = getWorker();
  // No per-frame waiting: the pipeline gates on cvReadyWithin() once per identify.
  if (!workerReady) return null;

  const ctx = frame.canvas.getContext('2d');
  if (!ctx) return null;
  const img = ctx.getImageData(0, 0, frame.canvas.width, frame.canvas.height);

  const id = nextId++;
  return new Promise<Flattened | null>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      console.warn('[cv] localize timed out');
      resolve(null);
    }, 8_000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      if (msg.buf && msg.width && msg.height && msg.landBuf && msg.landWidth && msg.landHeight) {
        resolve({
          portrait: imageDataToCanvas(msg.buf, msg.width, msg.height),
          landscape: imageDataToCanvas(msg.landBuf, msg.landWidth, msg.landHeight),
        });
      } else {
        resolve(null);
      }
    });
    w.postMessage(
      { id, width: img.width, height: img.height, buf: img.data.buffer, x: frame.x, y: frame.y, maxAreaFrac, skipEdges },
      [img.data.buffer],
    );
  });
}

/** True once the ORB descriptor blob has loaded in the worker. */
export function orbReadyNow(): boolean {
  return orbReady;
}

function canvasImageData(canvas: HTMLCanvasElement): ImageData | null {
  const ctx = canvas.getContext('2d');
  return ctx ? ctx.getImageData(0, 0, canvas.width, canvas.height) : null;
}

/**
 * Re-rank a pHash shortlist of cardIds by ORB feature matches against the flattened card. The
 * heavy lifting is in the worker; this ships both orientation flattens over and returns
 * [{cardId, good}] sorted by match count. Returns null if ORB data isn't loaded or worker not ready.
 */
export async function orbRerank(
  flat: Flattened,
  shortlist: string[],
): Promise<OrbResult[] | null> {
  if (cvDisabled() || !workerReady || !orbReady) return null;
  const w = getWorker();
  const p = canvasImageData(flat.portrait);
  const l = canvasImageData(flat.landscape);
  if (!p || !l) return null;

  const id = nextId++;
  return new Promise<OrbResult[] | null>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      console.warn('[cv] orb rerank timed out');
      resolve(null);
    }, 20_000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg.ranked ?? null);
    });
    w.postMessage(
      {
        id,
        kind: 'orb',
        width: p.width, height: p.height, buf: p.data.buffer,
        landWidth: l.width, landHeight: l.height, landBuf: l.data.buffer,
        shortlist,
      },
      [p.data.buffer, l.data.buffer],
    );
  });
}
