# ML card localizer (work in progress)

A learned card detector to localize Lorcana cards on **busy backgrounds at an angle**, where
edge-based detection fails (the playmat art tangles with card edges, so no clean quad is found).
The plan: segment the card → fit a quad to the clean mask → perspective-correct → ORB match.

## Pipeline (built, runs end-to-end)

- `train_segmenter.py` — generates synthetic training data (real catalog cards warped with
  perspective/rotation/lighting onto non-card busy backgrounds, with exact mask labels), trains a
  tiny U-Net, exports a single-file ONNX (`card_segmenter.onnx`, ~4MB).
- `validate_real.py` — runs the model on a real captured frame and dumps the predicted masks/quads.

```bash
python3.12 -m venv .mlvenv && .mlvenv/bin/pip install torch numpy pillow onnx onnxscript onnxruntime opencv-python-headless
.mlvenv/bin/python tools/ml/train_segmenter.py        # ~25 min on an M1 Max (MPS)
.mlvenv/bin/python tools/ml/validate_real.py          # needs tools/ml/_real.png
```

## Status: NOT good enough yet

Two training rounds reach IoU ≈ 0.55 on synthetic and produce **loose, blobby masks on real
photos** — the model roughly knows "card is here" but can't trace the boundary, so the fitted quad
is too loose to perspective-correct. Mask-gated edge refinement didn't recover it (the card's own
interior art/text edges still tangle the contour).

## Next step: fine-tune on REAL labeled data (the plan)

The synthetic→real gap is the bottleneck, and real labeled frames are the highest-leverage fix.
The tooling for this is built:

1. **Capture frames** — in the app's browser console: `localStorage.setItem('inklink.dumpframe','1')`,
   then click cards to download full frames. Capture **30-100 frames** with variety: different
   cards, layouts, angles, lighting, both your busy playmat and plainer surfaces. (Turn off after:
   `localStorage.removeItem('inklink.dumpframe')`.)
2. **Label corners** — open `tools/ml/label.html` in a browser (no server needed). Load the frames,
   click the 4 corners of each card (go around it consistently), **Export labels.json**.
3. **Fine-tune** — put `labels.json` + the frame PNGs in `tools/ml/realdata/`, then:
   ```bash
   .mlvenv/bin/python tools/ml/train_segmenter.py   # base model (saves .pth to warm-start from)
   .mlvenv/bin/python tools/ml/finetune.py          # mixes real + synthetic
   .mlvenv/bin/python tools/ml/validate_real.py     # check the masks tightened
   ```
4. **Ship the model** — copy it into the app and commit:
   ```bash
   cp tools/ml/card_segmenter.onnx apps/web/public/card-segmenter.onnx
   ```
   That's it — the worker already loads `/card-segmenter.onnx` (cv-worker.js `loadMl`), runs it as
   the fallback localizer when edge detection finds nothing, fits a quad to the mask, and feeds the
   existing ORB pipeline. onnxruntime-web (runtime + wasm) loads from CDN.

## Status: INTEGRATED and working

Fine-tuned on 75 real frames / 257 labeled cards → **held-out IoU 0.73** (vs 0.55 synthetic-only).
Wired into the app. On the real busy-playmat frame, cards now identify (e.g. Rapunzel @ 0.85) where
every click was null before. Hit rate on that hardest setup is partial (~1/3) and the clean/overhead
path is unchanged (edge-first).

## To improve the hit rate further

- **More labeled data** — repeat capture→label→fine-tune with more frames (especially the cards/
  angles that currently miss). The single biggest lever.
- **Higher-res / bigger model** — bump `SIZE` (224→288/320) and `base` (24→32) in train_segmenter.py
  for tighter masks (better small-card localization), then re-fine-tune. Slower inference but more
  precise quads.
- After retraining, just re-run step 4 (copy the new onnx over the old) and commit.

Large artifacts (model `.pth`, venv, realdata) are gitignored; the scripts + labeler + the shipped
`apps/web/public/card-segmenter.onnx` are committed.
