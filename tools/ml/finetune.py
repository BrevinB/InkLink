"""Fine-tune the card segmenter on REAL labeled frames (the highest-leverage step — closes the
synthetic->real gap). Mixes real samples (oversampled + augmented) with synthetic ones so it both
fits the real domain and stays general.

Workflow:
  1. Capture frames: in the app console `localStorage.setItem('inklink.dumpframe','1')`, then click
     cards to download frames (vary cards / layout / angle / lighting). Aim for 30-100 frames.
  2. Label corners: open tools/ml/label.html, load the frames, click each card's 4 corners, Export.
  3. Put labels.json + the frame PNGs in tools/ml/realdata/  and run this script.

  .mlvenv/bin/python tools/ml/finetune.py
"""
import json
import math
import os
import random

import numpy as np
import torch
from PIL import Image, ImageDraw, ImageFilter
from torch.utils.data import Dataset, DataLoader, ConcatDataset

import importlib.util
_spec = importlib.util.spec_from_file_location("seg", os.path.join(os.path.dirname(__file__), "train_segmenter.py"))
seg = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(seg)

SIZE = seg.SIZE
DEVICE = seg.DEVICE
REAL_DIR = os.path.join(os.path.dirname(__file__), "realdata")
OUT = seg.OUT
ROI_W, ROI_H = 0.36, 0.5  # must match the app's CLICK_ROI_W/H (pipeline.ts)


class RealCards(Dataset):
    """One labeled card -> many augmented (ROI, mask) crops matching the app's click-ROI."""
    def __init__(self, mult=40):
        labels_path = os.path.join(REAL_DIR, "labels.json")
        self.items = []
        if not os.path.exists(labels_path):
            print("no realdata/labels.json — run with real labels to fine-tune"); return
        labels = json.load(open(labels_path))
        for name, cards in labels.items():
            p = os.path.join(REAL_DIR, name)
            if not os.path.exists(p):
                print("  missing frame:", name); continue
            img = Image.open(p).convert("RGB")
            for corners in cards:
                self.items.append((img, [tuple(c) for c in corners]))
        self.mult = mult
        print(f"real cards: {len(self.items)} (x{mult} augmented = {len(self)})")

    def __len__(self):
        return len(self.items) * self.mult

    def __getitem__(self, i):
        rng = random.Random(i * 2654435761 % (2**31))
        img, corners = self.items[i % len(self.items)]
        W, H = img.size
        cx = sum(p[0] for p in corners) / 4
        cy = sum(p[1] for p in corners) / 4
        rw, rh = W * ROI_W, H * ROI_H
        # jitter the ROI centre (simulate an off-centre click)
        jx = cx + rng.uniform(-0.12, 0.12) * rw
        jy = cy + rng.uniform(-0.12, 0.12) * rh
        x0 = min(max(jx - rw / 2, 0), W - rw)
        y0 = min(max(jy - rh / 2, 0), H - rh)
        roi = img.crop((x0, y0, x0 + rw, y0 + rh)).resize((SIZE, SIZE))
        sx, sy = SIZE / rw, SIZE / rh
        pts = [((px - x0) * sx, (py - y0) * sy) for (px, py) in corners]
        mask = Image.new("L", (SIZE, SIZE), 0)
        ImageDraw.Draw(mask).polygon(pts, fill=255)
        # light photometric aug (data is already real)
        arr = np.asarray(roi).astype(np.float32)
        arr *= rng.uniform(0.75, 1.2)
        arr += rng.uniform(-15, 15)
        arr = np.clip(arr, 0, 255).astype(np.uint8)
        out = Image.fromarray(arr)
        if rng.random() < 0.4:
            out = out.filter(ImageFilter.GaussianBlur(rng.uniform(0.3, 1.3)))
        x = np.asarray(out).astype(np.float32).transpose(2, 0, 1) / 255.0
        y = (np.asarray(mask).astype(np.float32) / 255.0)[None]
        return torch.from_numpy(x), torch.from_numpy(y)


def main():
    EPOCHS = int(os.environ.get("EPOCHS", 30))
    SYN_PER = int(os.environ.get("SYN_PER", 800))   # synthetic samples / epoch (regularizer)
    real = RealCards(mult=int(os.environ.get("REAL_MULT", 50)))
    if len(real) == 0:
        print("nothing to fine-tune on. add real labeled data first."); return

    model = seg.UNet().to(DEVICE)
    # warm-start from the synthetic model if present
    pth = OUT.replace(".onnx", ".pth")
    if os.path.exists(pth):
        model.load_state_dict(torch.load(pth, map_location=DEVICE)); print("warm-started from", pth)
    opt = torch.optim.Adam(model.parameters(), lr=8e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, EPOCHS)

    for ep in range(EPOCHS):
        ds = ConcatDataset([real, seg.SynthCards(SYN_PER)])
        dl = DataLoader(ds, batch_size=16, shuffle=True, num_workers=0)
        model.train(); tot = 0.0
        for x, y in dl:
            x, y = x.to(DEVICE), y.to(DEVICE)
            opt.zero_grad(); loss = seg.dice_bce(model(x), y); loss.backward(); opt.step()
            tot += loss.item()
        sched.step()
        print(f"ft epoch {ep+1}/{EPOCHS}  loss {tot/len(dl):.4f}")

    torch.save(model.state_dict(), pth)
    model.eval().cpu()
    torch.onnx.export(model, torch.zeros(1, 3, SIZE, SIZE), OUT,
                      input_names=["input"], output_names=["mask"], opset_version=12, dynamo=False)
    import onnx
    onnx.save(onnx.load(OUT, load_external_data=True), OUT, save_as_external_data=False)
    if os.path.exists(OUT + ".data"):
        os.remove(OUT + ".data")
    print("exported fine-tuned", OUT)


if __name__ == "__main__":
    main()
