// OpenCV.js card localization + perspective correction. Finds the card-shaped quadrilateral
// under the click and warps it flat/upright — this is what makes overhead-angle play recognizable
// (and where SpellTable falls down). Heavy wasm, so loaded lazily. Every cv.Mat is explicitly
// deleted (emscripten has no GC). Returns null on any failure; the pipeline falls back to a crop.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type CV = any;
import type { GrabbedFrame } from './grabFrame.js';

/** Lorcana card is 63x88mm -> portrait aspect ~0.716 (w/h). */
export const CARD_ASPECT = 63 / 88;
export const FLAT_W = 350;
export const FLAT_H = Math.round(FLAT_W / CARD_ASPECT); // ~489

let cvPromise: Promise<CV> | null = null;

export async function loadCv(): Promise<CV> {
  if (!cvPromise) {
    cvPromise = import('@techstark/opencv-js').then(async (mod) => {
      const cv: CV = (mod as { default?: CV }).default ?? mod;
      if (!cv.Mat) {
        await new Promise<void>((resolve) => {
          cv.onRuntimeInitialized = () => resolve();
        });
      }
      return cv;
    });
  }
  return cvPromise;
}

/** Warm the wasm runtime ahead of first identify. */
export function warmCv(): void {
  void loadCv();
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

/**
 * Localize the card under (frame.x, frame.y) and return a flattened FLAT_W x FLAT_H canvas, or
 * null if no card-shaped quad is found.
 */
export async function localizeAndFlatten(frame: GrabbedFrame): Promise<HTMLCanvasElement | null> {
  const cv = await loadCv();
  const src = cv.imread(frame.canvas);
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
            if (aspect > 0.45 && aspect < 0.95 && pointInQuad(frame.x, frame.y, pts) && area < bestArea) {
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
    // warpPerspective/imshow can't leak wasm heap.
    const srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y]);
    const dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, FLAT_W, 0, FLAT_W, FLAT_H, 0, FLAT_H]);
    const M = cv.getPerspectiveTransform(srcTri, dstTri);
    const dst = new cv.Mat();
    mats.push(srcTri, dstTri, M, dst);
    cv.warpPerspective(src, dst, M, new cv.Size(FLAT_W, FLAT_H));

    const out = document.createElement('canvas');
    out.width = FLAT_W;
    out.height = FLAT_H;
    cv.imshow(out, dst);
    return out;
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
