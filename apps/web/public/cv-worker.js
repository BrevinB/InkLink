// OpenCV.js card localization + perspective-flatten in a CLASSIC worker, served raw from
// public/ — deliberately outside Vite's module graph. Two hard-won constraints force this shape:
//   1. opencv.js compiled on the main thread freezes the tab for the whole wasm compile.
//   2. esbuild's CJS->ESM pre-bundle of the opencv UMD hangs its evaluation forever (in every
//      browser we tried), so it must be loaded RAW via importScripts, which needs a classic
//      worker that no bundler touches. Raw load initializes in <1s.
// The opencv asset URL and flat dimensions arrive as query params (single source of truth stays
// in cardGeometry.ts). Protocol matches opencv.ts:
//   localize: {id,width,height,buf,x,y} in -> {id, buf|null, width?, height?}
//   orb     : {id,kind:'orb',width,height,buf,shortlist:[cardId]} in -> {id, ranked:[{cardId,good}]}
// {type:'ready'} fires once cv is up (localize usable); ORB descriptors stream in lazily after.
/* global cv */

var params = new URLSearchParams(self.location.search);
var FLAT_W = parseInt(params.get('w'), 10);
var FLAT_H = parseInt(params.get('h'), 10);
var LAND_W = parseInt(params.get('lw'), 10);
var LAND_H = parseInt(params.get('lh'), 10);

// ORB re-rank state: descriptor blob + per-card [rowOffset,rowCount] map, fetched lazily.
var ORB_BYTES = 32;
var orbBlob = null; // Uint8Array of all concatenated descriptors
var orbCards = null; // { cardId: [rowOffset, rowCount] }
var orbDetector = null;
var orbMatcher = null;

function loadOrbData() {
  var idxUrl = params.get('orbIdx');
  var binUrl = params.get('orbBin');
  if (!idxUrl || !binUrl) return;
  fetch(idxUrl)
    .then(function (r) { return r.json(); })
    .then(function (j) {
      orbCards = j.cards;
      return fetch(binUrl);
    })
    .then(function (r) { return r.arrayBuffer(); })
    .then(function (buf) {
      orbBlob = new Uint8Array(buf);
      self.postMessage({ type: 'orb-ready' });
    })
    .catch(function (e) { self.postMessage({ type: 'orb-error', message: String(e) }); });
}

var ready = false;
try {
  importScripts(params.get('cv'));
  function onCvReady() {
    ready = true;
    self.postMessage({ type: 'ready' });
    loadOrbData();
  }
  if (typeof cv !== 'undefined' && cv && cv.Mat) {
    onCvReady();
  } else if (typeof cv !== 'undefined' && cv) {
    cv.onRuntimeInitialized = onCvReady;
  } else {
    self.postMessage({ type: 'init-error', message: 'importScripts succeeded but no cv global' });
  }
} catch (e) {
  self.postMessage({ type: 'init-error', message: String(e) });
}

// Order the (winding-ordered) quad corners so the warp puts the card's long axis along the output's
// long axis — independent of how the card is rotated in the frame. The perspective warp removes the
// rotation entirely (any quad -> axis-aligned rect); matching the long edge to the long output side
// removes aspect squish for sideways cards (the 90/270-degree failure). The remaining 180-degree
// flip is absorbed by ORB's rotation-invariant descriptors.
function srcTriForAspect(pts, wantLandscape) {
  var e0 = sideLen(pts[0], pts[1]); // length of edge pts0->pts1 (becomes the output's top edge)
  var e1 = sideLen(pts[1], pts[2]);
  // Top edge should be the LONG physical edge for a landscape frame, the SHORT one for portrait.
  var startAt1 = wantLandscape ? e1 > e0 : e1 < e0;
  var o = startAt1 ? [pts[1], pts[2], pts[3], pts[0]] : [pts[0], pts[1], pts[2], pts[3]];
  return cv.matFromArray(4, 1, cv.CV_32FC2, [
    o[0].x, o[0].y, o[1].x, o[1].y, o[2].x, o[2].y, o[3].x, o[3].y,
  ]);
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
// Every cv.Mat is explicitly deleted (emscripten has no GC). maxAreaFrac caps a quad's size vs the
// frame: ~0.5 for a full feed (reject multi-card / playmat blobs), ~0.95 for a drag box (the card
// is expected to fill most of the crop).
function localizeAndFlatten(img, cx, cy, maxAreaFrac) {
  var maxFrac = maxAreaFrac || 0.5;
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
        // Lower bound rejects noise; upper bound rejects multi-card / playmat blobs (full feed) but
        // is relaxed for a drag box where the card fills most of the crop.
        if (cArea < imgArea * 0.01 || cArea > imgArea * maxFrac) continue;
        var rect = cv.minAreaRect(c);
        var rectArea = rect.size.width * rect.size.height;
        if (!rectArea || cArea / rectArea < 0.8) continue;
        var pts = cv.RotatedRect.points(rect); // 4 corners in winding order
        var w = (sideLen(pts[0], pts[1]) + sideLen(pts[2], pts[3])) / 2;
        var h = (sideLen(pts[1], pts[2]) + sideLen(pts[3], pts[0])) / 2;
        // Lorcana cards are 63x88 -> 0.716; accept 0.55..0.9 with skew (orientation-independent).
        var aspect = Math.min(w, h) / Math.max(w, h);
        // Pick the tightest (smallest) card-aspect quad over the click — the single card under the
        // finger, not a multi-card blob. ORB then confirms identity, so an occasional sub-region
        // crop yields a low-confidence miss rather than a wrong card.
        if (aspect > 0.55 && aspect < 0.9 && pointInQuad(cx, cy, pts) && rectArea < bestArea) {
          best = pts;
          bestArea = rectArea;
        }
      } finally {
        c.delete();
      }
    }

    if (!best) return null;

    // Warp the quad to BOTH a portrait and a landscape frame, each oriented by the quad's own long
    // axis so the card isn't squished regardless of how it's rotated in the feed. We don't know the
    // card's true orientation yet (Location cards are landscape, everything else portrait), so the
    // ORB step matches each candidate against the frame for its stored orientation. All warp Mats
    // route through the cleanup array so an exception can't leak wasm heap.
    var srcP = srcTriForAspect(best, false);
    var srcL = srcTriForAspect(best, true);
    mats.push(srcP, srcL);
    var portrait = warpTo(src, srcP, FLAT_W, FLAT_H, mats);
    var landscape = warpTo(src, srcL, LAND_W, LAND_H, mats);
    return { portrait: portrait, landscape: landscape };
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

// Warp the quad (srcTri) to a w x h frame; returns RGBA ImageData copied out of the wasm heap.
function warpTo(src, srcTri, w, h, mats) {
  var dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w, 0, w, h, 0, h]);
  var M = cv.getPerspectiveTransform(srcTri, dstTri);
  var dst = new cv.Mat();
  mats.push(dstTri, M, dst);
  cv.warpPerspective(src, dst, M, new cv.Size(w, h));
  return new ImageData(new Uint8ClampedArray(dst.data), w, h);
}

// Compute ORB descriptors for one flattened ImageData (or null). Caller owns deletion of the Mat.
function describeFlat(img) {
  if (!img) return null;
  var src = cv.matFromImageData(img);
  var gray = new cv.Mat();
  var kp = new cv.KeyPointVector();
  var des = new cv.Mat();
  var mask = new cv.Mat();
  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    orbDetector.detectAndCompute(gray, mask, kp, des);
    return des.rows >= 8 ? des : (des.delete(), null);
  } catch (e) {
    des.delete();
    return null;
  } finally {
    src.delete();
    gray.delete();
    kp.delete();
    mask.delete();
  }
}

function countGood(qdes, rowOff, rows) {
  var tdes = new cv.Mat(rows, ORB_BYTES, cv.CV_8U);
  tdes.data.set(orbBlob.subarray(rowOff * ORB_BYTES, (rowOff + rows) * ORB_BYTES));
  var matches = new cv.DMatchVectorVector();
  var good = 0;
  try {
    orbMatcher.knnMatch(qdes, tdes, matches, 2);
    for (var m = 0; m < matches.size(); m++) {
      var pair = matches.get(m);
      if (pair.size() >= 2 && pair.get(0).distance < 0.75 * pair.get(1).distance) good++;
      pair.delete();
    }
  } finally {
    matches.delete();
    tdes.delete();
  }
  return good;
}

// Re-rank a pHash shortlist by ORB feature matches against the flattened card. ORB survives the
// photo-vs-scan domain gap that wrecks pHash: the right card lands ~5-10x the good-match count of
// any wrong one. Each candidate is matched against the query flatten for ITS stored orientation
// (portrait, or landscape for Location cards). Returns [{cardId, good}] sorted desc, or null.
function orbRerank(portraitImg, landscapeImg, shortlist) {
  if (!orbBlob || !orbCards) return null;
  if (!orbDetector) orbDetector = new cv.ORB(500);
  if (!orbMatcher) orbMatcher = new cv.BFMatcher(cv.NORM_HAMMING, false);

  var qPortrait = describeFlat(portraitImg);
  var qLandscape = describeFlat(landscapeImg);
  var ranked = [];
  try {
    if (!qPortrait && !qLandscape) return [];
    // Empty shortlist => match the WHOLE catalog (drag-select: the user isolated the card, so a
    // pHash prefilter that might drop it is skipped in favor of exhaustive ORB).
    var ids = shortlist && shortlist.length ? shortlist : Object.keys(orbCards);
    for (var i = 0; i < ids.length; i++) {
      var cardId = ids[i];
      var entry = orbCards[cardId];
      if (!entry) continue;
      var land = entry[2] === 1;
      var qdes = land ? qLandscape : qPortrait;
      if (!qdes) continue;
      ranked.push({ cardId: cardId, good: countGood(qdes, entry[0], entry[1]) });
    }
    ranked.sort(function (a, b) { return b.good - a.good; });
    return ranked;
  } catch (err) {
    return [];
  } finally {
    if (qPortrait) qPortrait.delete();
    if (qLandscape) qLandscape.delete();
  }
}

self.onmessage = function (e) {
  var req = e.data;
  if (!ready) {
    self.postMessage(req.kind === 'orb' ? { id: req.id, ranked: null } : { id: req.id, buf: null });
    return;
  }

  if (req.kind === 'orb') {
    var ranked = null;
    try {
      var pimg = req.buf ? new ImageData(new Uint8ClampedArray(req.buf), req.width, req.height) : null;
      var limg = req.landBuf ? new ImageData(new Uint8ClampedArray(req.landBuf), req.landWidth, req.landHeight) : null;
      ranked = orbRerank(pimg, limg, req.shortlist);
    } catch (err) {
      ranked = [];
    }
    self.postMessage({ id: req.id, ranked: ranked });
    return;
  }

  var result = null;
  try {
    var img = new ImageData(new Uint8ClampedArray(req.buf), req.width, req.height);
    result = localizeAndFlatten(img, req.x, req.y, req.maxAreaFrac);
  } catch (err) {
    result = null;
  }
  if (result) {
    var p = result.portrait, l = result.landscape;
    self.postMessage(
      {
        id: req.id,
        buf: p.data.buffer, width: p.width, height: p.height,
        landBuf: l.data.buffer, landWidth: l.width, landHeight: l.height,
      },
      [p.data.buffer, l.data.buffer],
    );
  } else {
    self.postMessage({ id: req.id, buf: null });
  }
};
