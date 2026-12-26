# RECOGNITION.md — Click-to-identify pipeline

> How InkLink turns "user clicked a card in a remote overhead video feed" into a confident
> high-res card identity. This is the killer feature (Phase 2). This doc is the build spec and
> records the key architecture decision: **OCR-first hybrid, not pHash-first** — with pHash
> weighted up for the video-feed context.

## What the legacy app actually did (and the plan got wrong)

The *Ink Well Keeper* native scanner is **OCR-first**. There is **zero** use of
`VNGenerateImageFeaturePrintRequest` / pHash / dHash. End to end:

1. Capture a still (auto every 1.5s, 3s debounce after a hit).
2. Fan out 3 Vision requests in parallel: `VNRecognizeTextRequest` (the real identifier),
   `VNDetectRectanglesRequest` (presence hint only — *not* required), `VNDetectContoursRequest`
   (rarity glyph guess).
3. Identify purely from OCR strings, in priority order:
   - **`findCardByNumber`** — parse the printed collector line `207/204 · EN · 9`
     → `(cardNumber, setTotal, setNumber)`. **Single most reliable identifier**; gives exact
     set + variant, trivially separates same-art reprints.
   - **`extractCardNames` → `findBestMatch`** — fuzzy name match on the title.
   - Combined-text fallback.
4. `resolveCardSet` disambiguates reprints/enchanted via set number, set card-count, and the
   contour-derived rarity; if still ambiguous, ask the user.

The matching/parsing/heuristics layer is **pure string/array logic with no ML and no reference
images** — it ports to TypeScript verbatim. That is the biggest accelerator from the legacy app.

## Why InkLink's context shifts the weighting toward pHash

Ink Well Keeper reads **one card held close** to the camera → the ~6pt collector line is
readable. InkLink reads **one of ~10 cards on an overhead playmat over a compressed WebRTC
stream** → the collector line is often too small/noisy to OCR. The **card art**, by contrast,
stays large and distinctive even at low res.

⇒ pHash is a genuine **peer** of OCR here, not a mere fallback. We build the pHash index in
Phase 0 so Phase 2 can fuse both. OCR (especially the collector line, when readable) remains the
disambiguator for same-art reprints — the one thing pHash cannot do.

## Web pipeline (Phase 2), runs client-side on the viewer

| Step | Implementation |
|------|----------------|
| 1. Frame grab | draw clicked `<video>` → offscreen `<canvas>`, read pixels (works for remote peer streams). |
| 2. Localize | OpenCV.js: grayscale → blur → Canny/threshold → `findContours` → `approxPolyDP`, pick the card-shaped quad nearest the click. Filter aspect ∈ [0.4,1.0], area ≥ 0.05, à la legacy `detectCardInImage`. |
| 3. Flatten | OpenCV.js `getPerspectiveTransform` + `warpPerspective` → upright fixed-size card. **This is what overhead-angle play needs and where SpellTable fails.** |
| 4a. Visual match | pHash the warped crop → Hamming NN over `packages/phash` index. |
| 4b. Text read | Tesseract.js on (a) title bar crop and (b) bottom collector-line crop, in parallel with 4a. |
| 5. Fuse | see below. |
| 6. Multi-frame vote | sample 3–5 frames over ~400ms, majority-vote the fused result (kills glare/foil/motion flicker). |
| 7. Result UI | high-res modal; if top-2 fused confidences are close, show a "did you mean?" alternates strip instead of guessing. |

### Fusion rule
1. If the **collector line parses** (ported `parseCardNumber` + `findCardByNumber`) →
   accept as exact (highest confidence): it pins set + number + variant.
2. Else take pHash NN top-k as visual candidates; use the **OCR title name**
   (ported `extractCardNames` + `findBestMatch`) to disambiguate/confirm among them.
3. Else fall back to whichever of pHash / name-match is confident alone.
4. Combine into `IdentifyResult.confidence`; surface `alternates[]` when close.

## Legacy logic to port (pure TS) — from the recognition audit

- `extractCardNames` token classification: ALL-CAPS main name (count≥3 & ==uppercased),
  Title-Case subtitle (has space & ==capitalized & count>5, excl. 'ground'/'haven'),
  single-word OTHER (count>3 & first upper & no space); build `MAIN - Sub` priority queries.
  Noise filters: drop count<2, all-number/punct, `excludeKeywords`
  ["characters get","at the start","while here","/204","© while here"], `rulesTextPatterns`
  ["get +","+1 ©"," turn"].
- `findBestMatch` tiered short-circuit: exact → main+sub exact → both contained → sub-only →
  main-exact (disambiguate by subtitle word count>3 in detected text, else newer-set first) →
  prefix → contains → first. (Not edit-distance.)
- `normalizeSearchText`: lowercase, strip apostrophes, `-`→space, collapse spaces.
- `parseCardNumber` regexes:
  full `(\d{1,4})\s*\/\s*(\d{2,4})\s*[·.\-\s]+\s*EN\s*[·.\-\s]+\s*([A-Z0-9]+)`,
  simple `(\d{1,4})\s*\/\s*(\d{2,4})`.
- `findCardByNumber` chain: `findSetBySetNumber` → `findSetByCardCount` (unique only) →
  `findSetsByCardCount` (±2 OCR tolerance). `resolveVariant`: cardNumber>setTotal ⇒
  enchanted/epic/iconic.

### Ported thresholds (starting points — re-tune on the web fixture set)
downscale 1200px · OCR min text height 0.02 · rect aspect 0.4–1.0 · rect area ≥0.05 ·
rect confidence ≥0.5 · set-count tolerance ±2 · disambiguation word length >3 ·
combined-text token length >2. **Vision thresholds will NOT transfer 1:1** — re-tune against
the Phase 2 fixture set (20 photographed cards at overhead angles; assert top-1 or top-3).

## Not portable (Vision → web)
`VNRecognizeTextRequest`→Tesseract.js (eng, tune OEM/PSM) · `VNDetectRectanglesRequest`→OpenCV.js
contour/quad detect · `VNDetectContoursRequest`+simd→OpenCV.js `findContours`/`contourArea`/
`arcLength` (rarity glyph; advisory only) · AVCapture→`getUserMedia`+canvas.

## Graceful failure
No confident match → "couldn't read that — try again or search manually" + text search over the
catalog. Foil/Enchanted are the known hard cases — prefer showing alternates over a wrong guess.

## What ships today (2026-12-26)

ORB feature matching over the whole catalog is the primary identifier; pHash and OCR corroborate.
Measured by `tools/identify-bench.mjs` on 257 hand-labelled cards (40 distinct) in real table photos:

| | top-1 | top-3 | median time |
|---|---|---|---|
| Before (clicking card centres) | 80.5% | 84.8% | ~6.9s (52-card sample) |
| After (clicking anywhere on the card) | 98.8% | 99.2% | 1.1s |

What made the difference:
1. **Position check** (`countAligned`): matches only count if they sit in the same place on the card.
   Raw counts favoured cards with generic texture, which match a little of everything.
2. **Softened index art**: scans are reduced to about camera resolution before extracting features.
3. **Location cards**: their scans are stored portrait; the index used to squash them to landscape,
   so none could match.
4. **Second attempts**: if the first crop isn't a clear match, run the localizers again at several
   zooms, then try a plain crop. If the remote feed has sharpened since the click, look again.
5. **Wasm SIMD matcher** (`tools/wasm/orb-match.wat`): same matches as OpenCV, far faster.

Caveats: the photos come from one camera and table, thresholds were tuned on this same set, and most
frames also trained the ML localizer (31/31 correct on the frames held out from that training).
