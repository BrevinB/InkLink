// OpenCV.js card localization + perspective-flatten in a CLASSIC worker, served raw from
// public/ — deliberately outside Vite's module graph. Two hard-won constraints force this shape:
//   1. opencv.js compiled on the main thread freezes the tab for the whole wasm compile.
//   2. esbuild's CJS->ESM pre-bundle of the opencv UMD hangs its evaluation forever (in every
//      browser we tried), so it must be loaded RAW via importScripts, which needs a classic
//      worker that no bundler touches. Raw load initializes in <1s.
// The opencv asset URL and flat dimensions arrive as query params (single source of truth stays
// in cardGeometry.ts). Protocol matches opencv.ts: {id,width,height,buf,x,y} in;
// {type:'ready'} once, then {id, buf|null, width?, height?} per request.
/* global cv */

var params = new URLSearchParams(self.location.search);
var FLAT_W = parseInt(params.get('w'), 10);
var FLAT_H = parseInt(params.get('h'), 10);

var ready = false;
try {
  importScripts(params.get('cv'));
  if (typeof cv !== 'undefined' && cv && cv.Mat) {
    ready = true;
    self.postMessage({ type: 'ready' });
  } else if (typeof cv !== 'undefined' && cv) {
    cv.onRuntimeInitialized = function () {
      ready = true;
      self.postMessage({ type: 'ready' });
    };
  } else {
    self.postMessage({ type: 'init-error', message: 'importScripts succeeded but no cv global' });
  }
} catch (e) {
  self.postMessage({ type: 'init-error', message: String(e) });
}

function orderCorners(pts) {
  // tl=min(x+y), br=max(x+y), tr=min(y-x), bl=max(y-x)
  var bySum = pts.slice().sort(function (a, b) {
    return a.x + a.y - (b.x + b.y);
  });
  var byDiff = pts.slice().sort(function (a, b) {
    return a.y - a.x - (b.y - b.x);
  });
  return [bySum[0], byDiff[0], bySum[3], byDiff[3]]; // tl, tr, br, bl
}

function pointInQuad(px, py, q) {
  var inside = false;
  for (var i = 0, j = q.length - 1; i < q.length; j = i++) {
    var a = q[i];
    var b = q[j];
    if (a.y > py !== b.y > py && px < ((b.x - a.x) * (py - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function sideLen(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// Localize the card under (cx, cy) and return a flattened FLAT_W x FLAT_H ImageData, or null.
// Every cv.Mat is explicitly deleted (emscripten has no GC).
function localizeAndFlatten(img, cx, cy) {
  var src = cv.matFromImageData(img);
  var gray = new cv.Mat();
  var edges = new cv.Mat();
  var contours = new cv.MatVector();
  var hierarchy = new cv.Mat();
  var mats = [src, gray, edges, contours, hierarchy];

  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
    // Low thresholds on purpose: a black card border on a dark playmat is a ~30-gray edge that
    // 50/150 misses entirely. The rect/aspect/click filters below absorb the extra edge noise.
    cv.Canny(gray, edges, 20, 60);
    var kernel = cv.Mat.ones(3, 3, cv.CV_8U);
    cv.dilate(edges, edges, kernel);
    kernel.delete();
    cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

    var imgArea = src.rows * src.cols;
    var best = null;
    var bestArea = Infinity;

    // Cards have ROUNDED corners, so approxPolyDP never yields a clean 4-point quad. Instead
    // fit a minAreaRect to every large contour and keep solid-rectangular ones (contour fills
    // >=80% of its rect — rejects L-shapes and sprawling edge tangles).
    for (var i = 0; i < contours.size(); i++) {
      var c = contours.get(i);
      try {
        var cArea = cv.contourArea(c);
        if (cArea < imgArea * 0.01) continue;
        var rect = cv.minAreaRect(c);
        var rectArea = rect.size.width * rect.size.height;
        if (!rectArea || cArea / rectArea < 0.8) continue;
        var pts = cv.RotatedRect.points(rect);
        var corners = orderCorners(pts);
        var tl = corners[0];
        var tr = corners[1];
        var br = corners[2];
        var bl = corners[3];
        var w = (sideLen(tl, tr) + sideLen(bl, br)) / 2;
        var h = (sideLen(tl, bl) + sideLen(tr, br)) / 2;
        // Orientation-independent: minAreaRect reports w/h in arbitrary order, so a portrait card
        // can come back "landscape". Lorcana cards are 63x88 -> 0.716; accept 0.55..0.9 with skew.
        var aspect = Math.min(w, h) / Math.max(w, h);
        // pick tightest card-aspect quad over the click
        if (aspect > 0.55 && aspect < 0.9 && pointInQuad(cx, cy, pts) && rectArea < bestArea) {
          best = corners;
          bestArea = rectArea;
        }
      } finally {
        c.delete();
      }
    }

    if (!best) return null;

    // Route all warp Mats through the cleanup array so an exception in getPerspectiveTransform/
    // warpPerspective can't leak wasm heap.
    var srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
      best[0].x, best[0].y, best[1].x, best[1].y, best[2].x, best[2].y, best[3].x, best[3].y,
    ]);
    var dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, FLAT_W, 0, FLAT_W, FLAT_H, 0, FLAT_H]);
    var M = cv.getPerspectiveTransform(srcTri, dstTri);
    var dst = new cv.Mat();
    mats.push(srcTri, dstTri, M, dst);
    cv.warpPerspective(src, dst, M, new cv.Size(FLAT_W, FLAT_H));

    // src came from ImageData, so dst is RGBA — copy it out of the wasm heap.
    return new ImageData(new Uint8ClampedArray(dst.data), FLAT_W, FLAT_H);
  } catch (e) {
    return null;
  } finally {
    for (var m = 0; m < mats.length; m++) {
      try {
        mats[m].delete();
      } catch (e2) {
        /* already freed */
      }
    }
  }
}

self.onmessage = function (e) {
  var req = e.data;
  if (!ready) {
    self.postMessage({ id: req.id, buf: null });
    return;
  }
  var result = null;
  try {
    var img = new ImageData(new Uint8ClampedArray(req.buf), req.width, req.height);
    result = localizeAndFlatten(img, req.x, req.y);
  } catch (err) {
    result = null;
  }
  if (result) {
    self.postMessage(
      { id: req.id, buf: result.data.buffer, width: result.width, height: result.height },
      [result.data.buffer],
    );
  } else {
    self.postMessage({ id: req.id, buf: null });
  }
};
