// Main-thread side of card localization: a thin RPC wrapper around cvWorker.ts, where OpenCV.js
// actually lives. The ~10MB wasm compile freezes the UI thread for tens of seconds (Safari and
// Chrome both), so all cv work happens in the worker; this file just ships pixels back and forth.
// Returns null on any failure or while the worker is still warming — the pipeline falls back to
// a centered crop.
import type { GrabbedFrame } from './grabFrame.js';

export { CARD_ASPECT, FLAT_H, FLAT_W } from './cardGeometry.js';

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
  type?: 'ready' | 'init-error';
  message?: string;
  id?: number;
  buf?: ArrayBuffer | null;
  width?: number;
  height?: number;
}

let worker: Worker | null = null;
let workerReady = false;
let readyResolve: (() => void) | null = null;
const readyPromise = new Promise<void>((r) => {
  readyResolve = r;
});
let nextId = 1;
const pending = new Map<number, (r: ImageData | null) => void>();

function getWorker(): Worker {
  if (!worker) {
    console.log('[cv] starting OpenCV worker (wasm compiles off the UI thread)…');
    worker = new Worker(new URL('./cvWorker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent) => {
      const msg = e.data as WorkerReply;
      if (msg.type === 'ready') {
        workerReady = true;
        readyResolve?.();
        console.log('[cv] OpenCV worker ready');
        return;
      }
      if (msg.type === 'init-error') {
        console.warn('[cv] OpenCV failed to initialize in the worker:', msg.message);
        return;
      }
      if (msg.id === undefined) return;
      const resolve = pending.get(msg.id);
      if (!resolve) return;
      pending.delete(msg.id);
      if (msg.buf && msg.width && msg.height) {
        resolve(new ImageData(new Uint8ClampedArray(msg.buf), msg.width, msg.height));
      } else {
        resolve(null);
      }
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

/**
 * Localize the card under (frame.x, frame.y) and return a flattened FLAT_W x FLAT_H canvas, or
 * null if no card-shaped quad is found (or the worker isn't ready yet).
 */
export async function localizeAndFlatten(frame: GrabbedFrame): Promise<HTMLCanvasElement | null> {
  if (cvDisabled()) return null;
  const w = getWorker();

  // Give a just-started worker a few seconds, then fall back to the crop for this click —
  // the compile keeps going and later clicks get real localization.
  if (!workerReady) {
    await Promise.race([readyPromise, new Promise((r) => setTimeout(r, 4_000))]);
    if (!workerReady) {
      console.warn('[cv] worker not ready yet — falling back to crop for this click');
      return null;
    }
  }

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
    pending.set(id, (r) => {
      clearTimeout(timer);
      resolve(r);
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
