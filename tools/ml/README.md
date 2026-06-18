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
4. **Integrate** — once `validate_real.py` shows tight masks on real frames, wire the ONNX into the
   cv worker (onnxruntime-web is already a dependency; `apps/web/public/ort/` held the wasm backend):
   click → ROI → model mask → fit quad → perspective-correct → existing ORB pipeline.

Large artifacts (model, .pth, venv, realdata) are gitignored; the scripts + labeler are the
committed work product.
