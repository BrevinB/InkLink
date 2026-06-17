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

Closing the synthetic→real gap needs, in rough priority:
1. **Real labeled data** — capture ~30-100 frames on real setups, label the card corners, fine-tune.
   This is the single highest-leverage step (domain gap is the bottleneck).
2. More realistic synthetic data (real playmat textures, sleeves, glare, motion blur, the actual
   perspective distribution) and more domain randomization.
3. More model capacity + longer training, ideally on a real GPU.

The pipeline and tooling are here so this can be picked up and iterated. Not wired into the app —
the current model wouldn't improve real-world results.
