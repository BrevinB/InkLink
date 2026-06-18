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


def load_labels():
    labels = json.load(open(os.path.join(REAL_DIR, "labels.json")))
    names = sorted(n for n in labels if os.path.exists(os.path.join(REAL_DIR, n)))
    val = set(names[::10])           # hold out every 10th frame for a generalization check
    train = [n for n in names if n not in val]
    return labels, train, sorted(val)


class RealCards(Dataset):
    """One labeled card -> many augmented (ROI, mask) crops matching the app's click-ROI."""
    def __init__(self, frame_names, mult=40):
        labels = json.load(open(os.path.join(REAL_DIR, "labels.json")))
        self.items = []
        for name in frame_names:
            img = Image.open(os.path.join(REAL_DIR, name)).convert("RGB")
            for corners in labels[name]:
                self.items.append((img, [tuple(c) for c in corners]))
        self.mult = mult
        print(f"real cards: {len(self.items)} (x{mult} = {len(self)})")

    def __len__(self):
        return len(self.items) * self.mult

    def __getitem__(self, i):
        rng = random.Random(i * 2654435761 % (2**31))
        img, corners = self.items[i % len(self.items)]
        W, H = img.size
        cx = sum(p[0] for p in corners) / 4
        cy = sum(p[1] for p in corners) / 4
        # ROI: app size with scale jitter (camera distance varies) + off-centre click jitter
        zoom = rng.uniform(0.8, 1.35)
        rw, rh = W * ROI_W * zoom, H * ROI_H * zoom
        jx = cx + rng.uniform(-0.13, 0.13) * rw
        jy = cy + rng.uniform(-0.13, 0.13) * rh
        x0 = min(max(jx - rw / 2, 0), W - rw)
        y0 = min(max(jy - rh / 2, 0), H - rh)
        roi = img.crop((x0, y0, x0 + rw, y0 + rh)).resize((SIZE, SIZE))
        sx, sy = SIZE / rw, SIZE / rh
        pts = [[(px - x0) * sx, (py - y0) * sy] for (px, py) in corners]
        flip = rng.random() < 0.5
        if flip:
            roi = roi.transpose(Image.FLIP_LEFT_RIGHT)
            pts = [[SIZE - px, py] for px, py in pts]
        mask = Image.new("L", (SIZE, SIZE), 0)
        ImageDraw.Draw(mask).polygon([tuple(p) for p in pts], fill=255)
        # photometric aug (data is already real, keep moderate)
        arr = np.asarray(roi).astype(np.float32)
        arr *= rng.uniform(0.7, 1.25)
        arr += rng.uniform(-18, 18)
        arr *= np.array([rng.uniform(0.9, 1.1) for _ in range(3)], np.float32)
        arr = np.clip(arr, 0, 255).astype(np.uint8)
        out = Image.fromarray(arr)
        if rng.random() < 0.45:
            out = out.filter(ImageFilter.GaussianBlur(rng.uniform(0.3, 1.5)))
        x = np.asarray(out).astype(np.float32).transpose(2, 0, 1) / 255.0
        y = (np.asarray(mask).astype(np.float32) / 255.0)[None]
        return torch.from_numpy(x), torch.from_numpy(y)


@torch.no_grad()
def val_iou(model, labels, val_names):
    """IoU on held-out frames (click-ROI around each labeled card, no augmentation)."""
    model.eval()
    ious = []
    for name in val_names:
        img = Image.open(os.path.join(REAL_DIR, name)).convert("RGB")
        W, H = img.size
        rw, rh = W * ROI_W, H * ROI_H
        for corners in labels[name]:
            cx = sum(p[0] for p in corners) / 4; cy = sum(p[1] for p in corners) / 4
            x0 = min(max(cx - rw / 2, 0), W - rw); y0 = min(max(cy - rh / 2, 0), H - rh)
            roi = img.crop((x0, y0, x0 + rw, y0 + rh)).resize((SIZE, SIZE))
            pts = [((px - x0) * SIZE / rw, (py - y0) * SIZE / rh) for px, py in corners]
            gt = Image.new("L", (SIZE, SIZE), 0); ImageDraw.Draw(gt).polygon(pts, fill=255)
            gt = (np.asarray(gt) > 127)
            x = torch.from_numpy(np.asarray(roi).astype(np.float32).transpose(2, 0, 1)[None] / 255.0)
            p = (torch.sigmoid(model(x.to(DEVICE)))[0, 0].cpu().numpy() > 0.5)
            inter = (p & gt).sum(); union = (p | gt).sum()
            ious.append(inter / (union + 1e-6))
    return float(np.mean(ious)) if ious else 0.0


def main():
    EPOCHS = int(os.environ.get("EPOCHS", 32))
    SYN_PER = int(os.environ.get("SYN_PER", 900))   # synthetic samples / epoch (regularizer)
    labels, train_names, val_names = load_labels()
    print(f"train frames {len(train_names)}  val frames {len(val_names)}")
    real = RealCards(train_names, mult=int(os.environ.get("REAL_MULT", 30)))
    if len(real) == 0:
        print("nothing to fine-tune on. add real labeled data first."); return

    model = seg.UNet().to(DEVICE)
    pth = OUT.replace(".onnx", ".pth")
    if os.path.exists(pth):
        model.load_state_dict(torch.load(pth, map_location=DEVICE)); print("warm-started from", pth)
    opt = torch.optim.Adam(model.parameters(), lr=8e-4, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, EPOCHS)

    import copy
    best = 0.0
    best_state = copy.deepcopy(model.state_dict())
    for ep in range(EPOCHS):
        ds = ConcatDataset([real, seg.SynthCards(SYN_PER)])
        dl = DataLoader(ds, batch_size=16, shuffle=True, num_workers=0)
        model.train(); tot = 0.0
        for x, y in dl:
            x, y = x.to(DEVICE), y.to(DEVICE)
            opt.zero_grad(); loss = seg.dice_bce(model(x), y); loss.backward(); opt.step()
            tot += loss.item()
        sched.step()
        viou = val_iou(model, labels, val_names)
        if viou > best:
            best = viou
            best_state = copy.deepcopy(model.state_dict())  # early-stop: keep the best generalizer
        print(f"ft epoch {ep+1}/{EPOCHS}  loss {tot/len(dl):.4f}  held-out IoU {viou:.3f}  (best {best:.3f})")

    print(f"best held-out IoU {best:.3f} — exporting best checkpoint")
    model.load_state_dict(best_state)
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
