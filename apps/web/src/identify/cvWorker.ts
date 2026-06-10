// OpenCV.js card localization + perspective-flatten, inside a dedicated worker: the ~10MB wasm
// compile and per-click contour work never touch the UI thread (it visibly freezes both Safari
// and Chrome when done on the main thread). Every cv.Mat is explicitly deleted (emscripten has
// no GC). Replies null on any failure; the pipeline falls back to a centered crop.
//
// Protocol: in  {id, width, height, buf, x, y}  (buf = RGBA pixels, transferred)
//           out {type:'ready'} once, then per-request {id, buf|null, width?, height?}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type CV = any; // opencv-js ships no usable TS types
// Static import: the worker itself is the lazy boundary (spawned on demand), and Rollup can't
// bundle a dynamic import inside a single-chunk worker.
import cvModule from '@techstark/opencv-js';
import { FLAT_H, FLAT_W } from './cardGeometry.js';

// Typed view of the worker scope (the project tsconfig uses the DOM lib, not webworker).
const scope = self as unknown as {
  postMessage(msg: unknown, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent) => void) | null;
};

interface Req {
  id: number;
  width: number;
  height: number;
  buf: ArrayBuffer;
  x: number;
  y: number;
}

let cvPromise: Promise<CV> | null = null;

function loadCv(): Promise<CV> {
  if (!cvPromise) {
    cvPromise = (async () => {
      const cv: CV = cvModule;
      // Some builds expose a ready promise; prefer it when present.
      if (cv.ready && typeof cv.ready.then === 'function') await cv.ready;
      if (!cv.Mat) {
        // onRuntimeInitialized misses if the runtime beat us to it — poll as a safety net.
        await new Promise<void>((resolve, reject) => {
          const started = Date.now();
          const poll = setInterval(() => {
            if (cv.Mat) {
              clearInterval(poll);
              resolve();
            } else if (Date.now() - started > 60_000) {
              clearInterval(poll);
              reject(new Error('OpenCV init timed out'));
            }
          }, 100);
          cv.onRuntimeInitialized = () => {
            clearInterval(poll);
            resolve();
          };
        });
      }
      return cv;
    })();
  }
  return cvPromise;
}

interface Pt {
  x: number;
  y: number;
}

function orderCorners(pts: Pt[]): [Pt, Pt, Pt, Pt] {
  // tl=min(x+y), br=max(x+y), tr=min(y-x), bl=max(y-x)
  const bySum = [...pts].sort((a, b) => a.x + a.y - (b.x + b.y));
  const byDiff = [...pts].sort((a, b) => a.y - a.x - (b.y - b.x));
  return [bySum[0]!, byDiff[0]!, bySum[3]!, byDiff[3]!]; // tl, tr, br, bl
}

function pointInQuad(px: number, py: number, q: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = q.length - 1; i < q.length; j = i++) {
    const a = q[i]!;
    const b = q[j]!;
    if (a.y > py !== b.y > py && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function sideLen(a: Pt, b: Pt): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Localize the card under (cx, cy) and return a flattened FLAT_W x FLAT_H ImageData, or null. */
function localizeAndFlatten(cv: CV, img: ImageData, cx: number, cy: number): ImageData | null {
  const src = cv.matFromImageData(img);
  const gray = new cv.Mat();
  const edges = new cv.Mat();
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  const mats: { delete(): void }[] = [src, gray, edges, contours, hierarchy];

  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
    cv.Canny(gray, edges, 50, 150);
    const kernel = cv.Mat.ones(3, 3, cv.CV_8U);
    cv.dilate(edges, edges, kernel);
    kernel.delete();
    cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

    const imgArea = src.rows * src.cols;
    let best: [Pt, Pt, Pt, Pt] | null = null;
    let bestArea = Infinity;

    for (let i = 0; i < contours.size(); i++) {
      const c = contours.get(i);
      const approx = new cv.Mat();
      try {
        const peri = cv.arcLength(c, true);
        cv.approxPolyDP(c, approx, 0.02 * peri, true);
        if (approx.rows === 4 && cv.isContourConvex(approx)) {
          const area = cv.contourArea(approx);
          if (area > imgArea * 0.01) {
            const pts: Pt[] = [];
            for (let r = 0; r < 4; r++) pts.push({ x: approx.intAt(r, 0), y: approx.intAt(r, 1) });
            const [tl, tr, br, bl] = orderCorners(pts);
            const w = (sideLen(tl, tr) + sideLen(bl, br)) / 2;
            const h = (sideLen(tl, bl) + sideLen(tr, br)) / 2;
            const aspect = w / h;
            // accept portrait-ish card aspect with skew tolerance; pick tightest quad over the click
            if (aspect > 0.45 && aspect < 0.95 && pointInQuad(cx, cy, pts) && area < bestArea) {
              best = [tl, tr, br, bl];
              bestArea = area;
            }
          }
        }
      } finally {
        approx.delete();
        c.delete();
      }
    }

    if (!best) return null;

    const [tl, tr, br, bl] = best;
    // Route all warp Mats through the cleanup array so an exception in getPerspectiveTransform/
    // warpPerspective can't leak wasm heap.
    const srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y]);
    const dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, FLAT_W, 0, FLAT_W, FLAT_H, 0, FLAT_H]);
    const M = cv.getPerspectiveTransform(srcTri, dstTri);
    const dst = new cv.Mat();
    mats.push(srcTri, dstTri, M, dst);
    cv.warpPerspective(src, dst, M, new cv.Size(FLAT_W, FLAT_H));

    // src came from ImageData, so dst is RGBA — copy it out of the wasm heap.
    return new ImageData(new Uint8ClampedArray(dst.data), FLAT_W, FLAT_H);
  } catch {
    return null;
  } finally {
    for (const m of mats) {
      try {
        m.delete();
      } catch {
        /* already freed */
      }
    }
  }
}

// Start compiling immediately and tell the main thread when we're usable.
loadCv()
  .then(() => scope.postMessage({ type: 'ready' }))
  .catch((e: unknown) => scope.postMessage({ type: 'init-error', message: String(e) }));

scope.onmessage = async (e: MessageEvent) => {
  const req = e.data as Req;
  let cv: CV;
  try {
    cv = await loadCv();
  } catch {
    scope.postMessage({ id: req.id, buf: null });
    return;
  }
  let result: ImageData | null = null;
  try {
    const img = new ImageData(new Uint8ClampedArray(req.buf), req.width, req.height);
    result = localizeAndFlatten(cv, img, req.x, req.y);
  } catch {
    result = null;
  }
  if (result) {
    scope.postMessage(
      { id: req.id, buf: result.data.buffer, width: result.width, height: result.height },
      [result.data.buffer],
    );
  } else {
    scope.postMessage({ id: req.id, buf: null });
  }
};
