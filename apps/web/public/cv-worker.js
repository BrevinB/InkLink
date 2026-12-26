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
// {type:'ready'} fires once cv is up (localize usable); {type:'orb-ready'} once matching works too.
/* global cv */

var params = new URLSearchParams(self.location.search);
var FLAT_W = parseInt(params.get('w'), 10);
var FLAT_H = parseInt(params.get('h'), 10);
var LAND_W = parseInt(params.get('lw'), 10);
var LAND_H = parseInt(params.get('lh'), 10);

// ---- ML card localizer (onnxruntime-web) --------------------------------------------------------
// A tiny U-Net segments the card from a busy/angled background where edge detection fails; we fit a
// quad to the clean mask. ort runtime + wasm load from CDN (keeps the repo lean); the model is a
// local app asset. All optional: if anything fails we fall back to edge-based localization.
var ML_SIZE = 224;
var mlSession = null;
var mlReady = false;
function loadMl() {
  var modelUrl = params.get('mlModel');
  var ortBase = params.get('ortBase');
  if (!modelUrl || !ortBase) return;
  try {
    importScripts(ortBase + 'ort.wasm.min.js');
    self.ort.env.wasm.wasmPaths = ortBase;
    self.ort.env.wasm.numThreads = 1; // single-threaded: no SharedArrayBuffer / COOP-COEP needed
    self.ort.InferenceSession.create(modelUrl, { executionProviders: ['wasm'] })
      .then(function (s) { mlSession = s; mlReady = true; self.postMessage({ type: 'ml-ready' }); })
      .catch(function (e) { self.postMessage({ type: 'ml-error', message: String(e) }); });
  } catch (e) {
    self.postMessage({ type: 'ml-error', message: String(e) });
  }
}

// ORB re-rank state. Matching runs in a small SIMD wasm module (tools/wasm/orb-match.wat) holding
// the query and every catalog descriptor in its own memory; it gives the same matches as OpenCV's
// BFMatcher at roughly a tenth of the time. Browsers without wasm SIMD fall back to OpenCV, with
// all descriptors in ONE cv.Mat so each card is a zero-copy rowRange view.
var ORB_BYTES = 32;
var ORB_QUERY_MAX = 512; // query rows reserved per orientation (detector is capped at 500)
var orbCards = null;  // { cardId: [rowOffset, rowCount, land] }
var orbPos = null;    // Uint8Array of (x, y) per descriptor row, 0-255 across the card
var orbSimd = null;   // { match, mem, pairs, pairsAt, base } when wasm SIMD is available
var orbAllMat = null; // fallback: (totalRows x 32) CV_8U — all descriptors concatenated
var orbDetector = null;
var orbMatcher = null;

function loadSimdMatcher(descriptors) {
  var url = params.get('orbWasm');
  if (!url) return Promise.resolve(null);
  return fetch(url)
    .then(function (r) { return r.arrayBuffer(); })
    .then(function (bytes) { return WebAssembly.instantiate(bytes); })
    .then(function (m) {
      var memory = m.instance.exports.memory;
      var pairsAt = 2 * ORB_QUERY_MAX * ORB_BYTES; // after both query blocks
      var base = pairsAt + ORB_QUERY_MAX * 4;
      memory.grow(Math.ceil((base + descriptors.length) / 65536));
      var mem = new Uint8Array(memory.buffer);
      mem.set(descriptors, base);
      return {
        match: m.instance.exports.match,
        mem: mem,
        pairsAt: pairsAt,
        pairs: new Uint16Array(memory.buffer, pairsAt, ORB_QUERY_MAX * 2),
        base: base,
      };
    })
    .catch(function () { return null; });
}

function loadOrbData() {
  var idxUrl = params.get('orbIdx');
  var binUrl = params.get('orbBin');
  if (!idxUrl || !binUrl) return;
  var totalRows = 0;
  fetch(idxUrl)
    .then(function (r) { return r.json(); })
    .then(function (j) {
      orbCards = j.cards;
      totalRows = j.totalRows;
      return fetch(binUrl);
    })
    .then(function (r) { return r.arrayBuffer(); })
    .then(function (buf) {
      var descriptors = new Uint8Array(buf, 0, totalRows * ORB_BYTES);
      orbPos = new Uint8Array(buf, totalRows * ORB_BYTES);
      return Promise.all([loadSimdMatcher(descriptors), cvReady]).then(function (r) {
        var simd = r[0];
        if (!simd) {
          orbAllMat = new cv.Mat(totalRows, ORB_BYTES, cv.CV_8U);
          orbAllMat.data.set(descriptors);
        }
        orbSimd = simd;
        self.postMessage({ type: 'orb-ready', message: simd ? 'simd' : 'opencv' });
      });
    })
    .catch(function (e) { self.postMessage({ type: 'orb-error', message: String(e) }); });
}

var ready = false;
var cvReadyResolve;
var cvReady = new Promise(function (resolve) { cvReadyResolve = resolve; });
loadOrbData(); // ~18MB: download alongside OpenCV rather than after it
try {
  importScripts(params.get('cv'));
  function onCvReady() {
    ready = true;
    self.postMessage({ type: 'ready' });
    cvReadyResolve();
    loadMl();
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

// Edge-based quad detection: the fallback localizer for clean/plain scenes. Returns the 4 corners
// (img-pixel winding order) of the card under (cx, cy), or null. maxAreaFrac caps a quad's size vs
// the frame: ~0.5 full feed (reject multi-card/playmat blobs), ~0.95 drag box (card fills the crop).
function findQuadEdges(img, cx, cy, maxAreaFrac) {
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
    cv.Canny(gray, edges, 20, 60);
    var kernel = cv.Mat.ones(3, 3, cv.CV_8U);
    cv.dilate(edges, edges, kernel);
    kernel.delete();
    cv.findContours(edges, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    var imgArea = src.rows * src.cols;
    var best = null;
    var bestArea = Infinity;
    for (var i = 0; i < contours.size(); i++) {
      var c = contours.get(i);
      try {
        var cArea = cv.contourArea(c);
        if (cArea < imgArea * 0.01 || cArea > imgArea * maxFrac) continue;
        var rect = cv.minAreaRect(c);
        var rectArea = rect.size.width * rect.size.height;
        if (!rectArea || cArea / rectArea < 0.8) continue;
        var pts = cv.RotatedRect.points(rect);
        var w = (sideLen(pts[0], pts[1]) + sideLen(pts[2], pts[3])) / 2;
        var h = (sideLen(pts[1], pts[2]) + sideLen(pts[3], pts[0])) / 2;
        var aspect = Math.min(w, h) / Math.max(w, h);
        if (aspect > 0.55 && aspect < 0.9 && pointInQuad(cx, cy, pts) && rectArea < bestArea) {
          best = pts.map(function (p) { return { x: p.x, y: p.y }; });
          bestArea = rectArea;
        }
      } finally {
        c.delete();
      }
    }
    return best;
  } catch (e) {
    return null;
  } finally {
    for (var m = 0; m < mats.length; m++) { try { mats[m].delete(); } catch (e2) {} }
  }
}

// Warp a quad (4 img-pixel corners) to BOTH a portrait and a landscape frame, each oriented by the
// quad's own long axis so the card isn't squished regardless of rotation. We don't know the card's
// true orientation yet (Location cards are landscape), so ORB matches each candidate in its frame.
function flattenFromQuad(img, quad) {
  var src = cv.matFromImageData(img);
  var srcP = srcTriForAspect(quad, false);
  var srcL = srcTriForAspect(quad, true);
  var mats = [src, srcP, srcL];
  try {
    var portrait = warpTo(src, srcP, FLAT_W, FLAT_H, mats);
    var landscape = warpTo(src, srcL, LAND_W, LAND_H, mats);
    return { portrait: portrait, landscape: landscape };
  } catch (e) {
    return null;
  } finally {
    for (var m = 0; m < mats.length; m++) { try { mats[m].delete(); } catch (e2) {} }
  }
}

// Primary localize: edge detection first (precise on clean/plain scenes), then the ML segmenter as
// a fallback when edges find nothing (busy playmats, steep angles — exactly where edges drown).
// Async because ML inference (ort) is async. Returns {portrait, landscape} or null.
// skipEdges goes straight to the segmenter, for a second opinion when the edge quad matched nothing
// (edges sometimes lock onto the art box inside the card).
function localizeAndFlatten(img, cx, cy, maxAreaFrac, skipEdges) {
  var edgeQuad = skipEdges ? null : findQuadEdges(img, cx, cy, maxAreaFrac);
  if (edgeQuad) return Promise.resolve(flattenFromQuad(img, edgeQuad));
  return mlLocalizeQuad(img, cx, cy).then(function (quad) {
    return quad ? flattenFromQuad(img, quad) : null;
  });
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

// ML localize: segment the card (U-Net) and fit a quad to the mask. Returns 4 corners in img-pixel
// winding order, or null. Robust where edge detection drowns in busy-playmat clutter. Async (ort).
function mlLocalizeQuad(img, cx, cy) {
  if (!mlReady || !mlSession) return Promise.resolve(null);
  // build the 224x224 NCHW float input from the ROI image
  var src = cv.matFromImageData(img);
  var small = new cv.Mat();
  cv.resize(src, small, new cv.Size(ML_SIZE, ML_SIZE), 0, 0, cv.INTER_AREA);
  var rgb = new cv.Mat();
  cv.cvtColor(small, rgb, cv.COLOR_RGBA2RGB);
  var n = ML_SIZE * ML_SIZE;
  var data = new Float32Array(3 * n);
  var px = rgb.data; // RGB bytes, length 3n
  for (var i = 0; i < n; i++) {
    data[i] = px[i * 3] / 255;             // R plane
    data[n + i] = px[i * 3 + 1] / 255;     // G plane
    data[2 * n + i] = px[i * 3 + 2] / 255; // B plane
  }
  src.delete(); small.delete(); rgb.delete();
  var tensor = new self.ort.Tensor('float32', data, [1, 3, ML_SIZE, ML_SIZE]);
  return mlSession.run({ input: tensor }).then(function (out) {
    var logits = out.mask.data; // 224*224
    var mask = new cv.Mat(ML_SIZE, ML_SIZE, cv.CV_8UC1);
    var md = mask.data;
    var on = 0;
    for (var i = 0; i < n; i++) { var v = logits[i] > 0 ? 255 : 0; md[i] = v; if (v) on++; }
    var pts = null;
    if (on > n * 0.02) {
      var contours = new cv.MatVector();
      var hierarchy = new cv.Mat();
      cv.findContours(mask, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
      var bestC = null, bestA = 0;
      for (var c = 0; c < contours.size(); c++) {
        var ct = contours.get(c); var a = cv.contourArea(ct);
        if (a > bestA) { bestA = a; if (bestC) bestC.delete(); bestC = ct; } else ct.delete();
      }
      if (bestC && bestA > n * 0.02) {
        var rect = cv.minAreaRect(bestC);
        var box = cv.RotatedRect.points(rect);
        var sx = img.width / ML_SIZE, sy = img.height / ML_SIZE;
        var quad = box.map(function (p) { return { x: p.x * sx, y: p.y * sy }; });
        var w = (sideLen(quad[0], quad[1]) + sideLen(quad[2], quad[3])) / 2;
        var h = (sideLen(quad[1], quad[2]) + sideLen(quad[3], quad[0])) / 2;
        var aspect = Math.min(w, h) / Math.max(w, h);
        if (aspect > 0.5 && aspect < 0.92 && pointInQuad(cx, cy, quad)) pts = quad;
      }
      if (bestC) bestC.delete();
      contours.delete(); hierarchy.delete();
    }
    mask.delete();
    return pts;
  }).catch(function () { return null; });
}

// Compute ORB features for one flattened ImageData: { des, xy, w, h } with xy in output pixels, or
// null. Caller owns deletion of des.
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
    if (des.rows < 8) { des.delete(); return null; }
    var xy = new Float32Array(des.rows * 2);
    for (var i = 0; i < des.rows; i++) {
      var pt = kp.get(i).pt;
      xy[i * 2] = pt.x;
      xy[i * 2 + 1] = pt.y;
    }
    return { des: des, xy: xy, w: img.width, h: img.height };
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

function queryBytes(des) {
  return des.data.subarray(0, Math.min(des.rows, ORB_QUERY_MAX) * ORB_BYTES);
}

// OpenCV fallback for the wasm matcher: fills cvPairs with (queryRow, trainRow), returns the count.
var cvPairs = new Uint16Array(ORB_QUERY_MAX * 2);
function matchWithCv(qdes, rowOff, rows) {
  var tdes = orbAllMat.rowRange(rowOff, rowOff + rows); // zero-copy view into the catalog Mat
  var matches = new cv.DMatchVectorVector();
  var n = 0;
  try {
    orbMatcher.knnMatch(qdes, tdes, matches, 2);
    for (var m = 0; m < matches.size() && n < ORB_QUERY_MAX; m++) {
      var pair = matches.get(m);
      if (pair.size() >= 2 && pair.get(0).distance < 0.75 * pair.get(1).distance) {
        cvPairs[n * 2] = pair.get(0).queryIdx;
        cvPairs[n * 2 + 1] = pair.get(0).trainIdx;
        n++;
      }
      pair.delete();
    }
  } finally {
    matches.delete();
    tdes.delete(); // deletes the view header only, not orbAllMat's data
  }
  return n;
}

// Geometric check. A raw match count rewards cards with generic texture, which pick up ~30 stray
// matches against anything. On the right card the matched features also sit in the same PLACE, so
// count only the largest group of matches that agree on one small offset (the flatten is never
// pixel-exact), trying the card both ways up. Each catalog feature counts once.
var MAX_SHIFT = 90; // px in the flattened frame
var SHIFT_AGREE = 20;
var dxs = new Float32Array(ORB_QUERY_MAX);
var dys = new Float32Array(ORB_QUERY_MAX);
function countAligned(pairs, n, q, rowOff) {
  var best = 0;
  for (var flip = 0; flip < 2; flip++) {
    var k = 0;
    var seen = new Set();
    for (var i = 0; i < n; i++) {
      var qi = pairs[i * 2];
      var row = rowOff + pairs[i * 2 + 1];
      var tx = orbPos[row * 2];
      var ty = orbPos[row * 2 + 1];
      var qx = q.xy[qi * 2];
      var qy = q.xy[qi * 2 + 1];
      var dx = (flip ? q.w - qx : qx) - (tx / 255) * q.w;
      var dy = (flip ? q.h - qy : qy) - (ty / 255) * q.h;
      if (Math.abs(dx) >= MAX_SHIFT || Math.abs(dy) >= MAX_SHIFT) continue;
      var key = tx * 256 + ty;
      if (seen.has(key)) continue;
      seen.add(key);
      dxs[k] = dx;
      dys[k] = dy;
      k++;
    }
    if (k <= best) continue;
    for (var a = 0; a < k; a++) {
      var agree = 0;
      for (var b = 0; b < k; b++) {
        if (Math.abs(dxs[a] - dxs[b]) < SHIFT_AGREE && Math.abs(dys[a] - dys[b]) < SHIFT_AGREE) agree++;
      }
      if (agree > best) best = agree;
    }
  }
  return best;
}

// Re-rank a pHash shortlist by ORB feature matches against the flattened card. ORB survives the
// photo-vs-scan domain gap that wrecks pHash: the right card lands ~5-10x the good-match count of
// any wrong one. Each candidate is matched against the query flatten for ITS stored orientation
// (portrait, or landscape if its scan is). Returns [{cardId, good}] sorted desc, or null.
function orbRerank(portraitImg, landscapeImg, shortlist) {
  if ((!orbSimd && !orbAllMat) || !orbCards) return null;
  if (!orbDetector) orbDetector = new cv.ORB(500);
  if (!orbMatcher) orbMatcher = new cv.BFMatcher(cv.NORM_HAMMING, false);

  var qPortrait = describeFlat(portraitImg);
  var qLandscape = describeFlat(landscapeImg);
  var ranked = [];
  try {
    if (!qPortrait && !qLandscape) return [];
    var landQueryAt = ORB_QUERY_MAX * ORB_BYTES;
    if (orbSimd) {
      if (qPortrait) orbSimd.mem.set(queryBytes(qPortrait.des), 0);
      if (qLandscape) orbSimd.mem.set(queryBytes(qLandscape.des), landQueryAt);
    }
    // Empty shortlist => match the WHOLE catalog. A full scan (no coarse pre-rank that could drop
    // the right card) keeps accuracy; the cv.Mat row-view matching keeps it as fast as it can be.
    var ids = shortlist && shortlist.length ? shortlist : Object.keys(orbCards);
    for (var i = 0; i < ids.length; i++) {
      var cardId = ids[i];
      var entry = orbCards[cardId];
      if (!entry) continue;
      var land = entry[2] === 1;
      var q = land ? qLandscape : qPortrait;
      if (!q) continue;
      var n = orbSimd
        ? orbSimd.match(
            land ? landQueryAt : 0, Math.min(q.des.rows, ORB_QUERY_MAX),
            orbSimd.base + entry[0] * ORB_BYTES, entry[1], orbSimd.pairsAt)
        : matchWithCv(q.des, entry[0], entry[1]);
      ranked.push({ cardId: cardId, good: countAligned(orbSimd ? orbSimd.pairs : cvPairs, n, q, entry[0]) });
    }
    ranked.sort(function (a, b) { return b.good - a.good; });
    return ranked;
  } catch (err) {
    return [];
  } finally {
    if (qPortrait) qPortrait.des.delete();
    if (qLandscape) qLandscape.des.delete();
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

  var img = new ImageData(new Uint8ClampedArray(req.buf), req.width, req.height);
  Promise.resolve()
    .then(function () { return localizeAndFlatten(img, req.x, req.y, req.maxAreaFrac, req.skipEdges); })
    .catch(function () { return null; })
    .then(function (result) { replyLocalize(req.id, result); });
};

function replyLocalize(id, result) {
  if (result) {
    var p = result.portrait, l = result.landscape;
    self.postMessage(
      {
        id: id,
        buf: p.data.buffer, width: p.width, height: p.height,
        landBuf: l.data.buffer, landWidth: l.width, landHeight: l.height,
      },
      [p.data.buffer, l.data.buffer],
    );
  } else {
    self.postMessage({ id: id, buf: null });
  }
}
