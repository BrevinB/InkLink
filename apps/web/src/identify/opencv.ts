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
import { FLAT_H, FLAT_W } from './cardGeometry.js';
import type { GrabbedFrame } from './grabFrame.js';

export { CARD_ASPECT, FLAT_H, FLAT_W } from './cardGeometry.js';

export interface OrbResult {
  cardId: string;
  good: number;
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
  type?: 'ready' | 'init-error' | 'orb-ready' | 'orb-error';
  message?: string;
  id?: number;
  buf?: ArrayBuffer | null;
  width?: number;
  height?: number;
  ranked?: OrbResult[] | null;
}

let worker: Worker | null = null;
let workerReady = false;
let orbReady = false;
let readyResolve: (() => void) | null = null;
const readyPromise = new Promise<void>((r) => {
  readyResolve = r;
});
let nextId = 1;
const pending = new Map<number, (msg: WorkerReply) => void>();

function getWorker(): Worker {
  if (!worker) {
    console.log('[cv] starting OpenCV worker (wasm compiles off the UI thread)…');
    const q =
      `/cv-worker.js?cv=${encodeURIComponent(cvUrl)}&w=${FLAT_W}&h=${FLAT_H}` +
      `&orbBin=${encodeURIComponent(orbBinUrl)}&orbIdx=${encodeURIComponent(orbIdxUrl)}`;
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
        console.log('[cv] ORB descriptors loaded');
        return;
      }
      if (msg.type === 'init-error') {
        console.warn('[cv] OpenCV failed to initialize in the worker:', msg.message);
        return;
      }
      if (msg.type === 'orb-error') {
        console.warn('[cv] ORB descriptors failed to load:', msg.message);
        return;
      }
      if (msg.id === undefined) return;
      const resolve = pending.get(msg.id);
      if (!resolve) return;
      pending.delete(msg.id);
      resolve(msg);
    };
    worker.onerror = (e) => console.warn('[cv] worker error:', e.message);
  }
  return worker;
}

/** Warm the worker (and its wasm compile) ahead of first identify. */
export function warmCv(): void {
  if (cvDisabled()) return;
  getWorker();
}

/** True once the worker is usable, waiting up to maxMs. Call once per identify (not per frame)
 *  so a still-compiling worker costs one wait, not one per sampled frame. */
export async function cvReadyWithin(maxMs: number): Promise<boolean> {
  if (cvDisabled()) return false;
  getWorker();
  if (workerReady) return true;
  await Promise.race([readyPromise, new Promise((r) => setTimeout(r, maxMs))]);
  return workerReady;
}

/**
 * Localize the card under (frame.x, frame.y) and return a flattened FLAT_W x FLAT_H canvas, or
 * null if no card-shaped quad is found (or the worker isn't ready yet).
 */
export async function localizeAndFlatten(frame: GrabbedFrame): Promise<HTMLCanvasElement | null> {
  if (cvDisabled()) return null;
  const w = getWorker();
  // No per-frame waiting: the pipeline gates on cvReadyWithin() once per identify.
  if (!workerReady) return null;

  const ctx = frame.canvas.getContext('2d');
  if (!ctx) return null;
  const img = ctx.getImageData(0, 0, frame.canvas.width, frame.canvas.height);

  const id = nextId++;
  const result = await new Promise<ImageData | null>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      console.warn('[cv] localize timed out');
      resolve(null);
    }, 8_000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(
        msg.buf && msg.width && msg.height
          ? new ImageData(new Uint8ClampedArray(msg.buf), msg.width, msg.height)
          : null,
      );
    });
    w.postMessage(
      { id, width: img.width, height: img.height, buf: img.data.buffer, x: frame.x, y: frame.y },
      [img.data.buffer],
    );
  });

  if (!result) return null;
  const out = document.createElement('canvas');
  out.width = result.width;
  out.height = result.height;
  out.getContext('2d')!.putImageData(result, 0, 0);
  return out;
}

/** True once the ORB descriptor blob has loaded in the worker. */
export function orbReadyNow(): boolean {
  return orbReady;
}

/**
 * Re-rank a pHash shortlist of cardIds by ORB feature matches against the flattened card. The
 * heavy lifting is in the worker; this ships the flatten over and returns [{cardId, good}] sorted
 * by match count. Returns null if ORB data isn't loaded or the worker isn't ready.
 */
export async function orbRerank(
  flat: HTMLCanvasElement,
  shortlist: string[],
): Promise<OrbResult[] | null> {
  if (cvDisabled() || !workerReady || !orbReady) return null;
  const w = getWorker();
  const ctx = flat.getContext('2d');
  if (!ctx) return null;
  const img = ctx.getImageData(0, 0, flat.width, flat.height);

  const id = nextId++;
  return new Promise<OrbResult[] | null>((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      console.warn('[cv] orb rerank timed out');
      resolve(null);
    }, 8_000);
    pending.set(id, (msg) => {
      clearTimeout(timer);
      resolve(msg.ranked ?? null);
    });
    w.postMessage(
      { id, kind: 'orb', width: img.width, height: img.height, buf: img.data.buffer, shortlist },
      [img.data.buffer],
    );
  });
}
