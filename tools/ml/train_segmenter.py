"""Train a tiny U-Net that segments a Lorcana card from a cluttered background, so the runtime can
fit a clean quad to the predicted mask (perspective-correct) where edge detection drowns in busy
playmat art. Trained purely on synthetic composites: real card images warped (perspective + rotation
+ lighting) onto cluttered backgrounds, with the exact card mask as ground truth. Exports ONNX for
onnxruntime-web.

Run:  .mlvenv/bin/python tools/ml/train_segmenter.py
"""
import glob
import math
import os
import random

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image, ImageDraw, ImageFilter
from torch.utils.data import Dataset, DataLoader

LEGACY = os.environ.get(
    "LEGACY_ROOT", "/Users/brevin/Developer/Inkwell Keeper/Inkwell Keeper"
) + "/Resources/CardImages"
SIZE = 224          # model input/output resolution
CARD_POOL = 700     # number of card images preloaded into RAM
OUT = os.path.join(os.path.dirname(__file__), "card_segmenter.onnx")
DEVICE = "mps" if torch.backends.mps.is_available() else "cpu"
SEED = 1234
random.seed(SEED)
np.random.seed(SEED)
torch.manual_seed(SEED)


def load_card_pool():
    paths = glob.glob(os.path.join(LEGACY, "*", "*.avif"))
    random.shuffle(paths)
    pool = []
    for p in paths[:CARD_POOL]:
        try:
            im = Image.open(p).convert("RGB")
            # downscale (we only need it small) keeping native aspect
            im.thumbnail((260, 360))
            pool.append(np.asarray(im))
        except Exception:
            continue
    print(f"loaded {len(pool)} card images")
    return pool


POOL = load_card_pool()


def rand_background(rng):
    """A busy *non-card* background — gradients + soft colored blobs + strokes + noise — standing in
    for a playmat illustration. Crucially NOT made of cards, so the target card stays the only
    card-shaped object (the previous card-collage backgrounds made the target ambiguous)."""
    # smooth two-tone vertical/diagonal gradient base
    a = np.array([rng.randint(20, 230) for _ in range(3)], np.float32)
    b = np.array([rng.randint(20, 230) for _ in range(3)], np.float32)
    gx, gy = rng.uniform(-1, 1), rng.uniform(-1, 1)
    yy, xx = np.mgrid[0:SIZE, 0:SIZE].astype(np.float32) / SIZE
    t = np.clip(0.5 + gx * (xx - 0.5) + gy * (yy - 0.5), 0, 1)[:, :, None]
    arr = (a * (1 - t) + b * t)
    bg = Image.fromarray(arr.astype(np.uint8))
    draw = ImageDraw.Draw(bg, "RGBA")
    for _ in range(rng.randint(5, 14)):  # soft colored blobs (playmat-art-like)
        cx, cy = rng.randint(-40, SIZE + 40), rng.randint(-40, SIZE + 40)
        r = rng.randint(30, 150)
        col = tuple(rng.randint(0, 255) for _ in range(3)) + (rng.randint(60, 200),)
        draw.ellipse([cx - r, cy - r, cx + r, cy + int(r * rng.uniform(0.4, 1.4))], fill=col)
    for _ in range(rng.randint(2, 7)):  # bold strokes
        pts = [(rng.randint(0, SIZE), rng.randint(0, SIZE)) for _ in range(rng.randint(2, 4))]
        draw.line(pts, fill=tuple(rng.randint(0, 255) for _ in range(3)) + (rng.randint(120, 255),),
                  width=rng.randint(3, 18))
    bg = bg.filter(ImageFilter.GaussianBlur(rng.uniform(1.0, 4.0)))  # art is rarely razor-sharp
    arr = np.asarray(bg).astype(np.float32)
    arr += np.random.normal(0, rng.uniform(2, 10), arr.shape).astype(np.float32)
    return Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8))


def warp_card_onto(scene, card_arr, corners, rng):
    """Perspective-warp a card image onto the given quad of `scene` (RGBA). Returns ok bool."""
    cimg = Image.fromarray(card_arr).convert("RGBA")
    src = [(0, 0), (cimg.width, 0), (cimg.width, cimg.height), (0, cimg.height)]
    try:
        coeffs = perspective_coeffs(src, corners)
    except Exception:
        return False
    warped = cimg.transform((SIZE, SIZE), Image.PERSPECTIVE, coeffs, Image.BILINEAR)
    scene.alpha_composite(warped)
    return True


def quad_for(cx, cy, w, h, ang, tilt, rng):
    base = [(-w / 2, -h / 2), (w / 2, -h / 2), (w / 2, h / 2), (-w / 2, h / 2)]
    ca, sa = math.cos(ang), math.sin(ang)
    out = []
    for (bx, by) in base:
        jx = bx * (1 + rng.uniform(-tilt, tilt))
        jy = by * (1 + rng.uniform(-tilt, tilt))
        out.append((cx + (jx * ca - jy * sa), cy + (jx * sa + jy * ca)))
    return out


def perspective_coeffs(src, dst):
    # PIL perspective transform coefficients mapping dst->src
    matrix = []
    for (x, y), (X, Y) in zip(dst, src):
        matrix.append([X, Y, 1, 0, 0, 0, -x * X, -x * Y])
        matrix.append([0, 0, 0, X, Y, 1, -y * X, -y * Y])
    A = np.array(matrix, dtype=np.float64)
    B = np.array([c for pt in src for c in pt], dtype=np.float64)
    res = np.linalg.solve(A, B)
    return res.tolist()


def make_sample(rng):
    scene = rand_background(rng).convert("RGBA")

    # 0-3 PARTIAL neighbour cards whose centres sit OUTSIDE the frame (only an edge shows). They are
    # NOT in the mask, teaching the model to segment the central card and ignore edge neighbours.
    for _ in range(rng.randint(0, 3)):
        d = POOL[rng.randrange(len(POOL))]
        dh, dw = d.shape[0], d.shape[1]
        sc = rng.uniform(0.4, 0.8) * SIZE / max(dw, dh)
        # push the centre off an edge
        edge = rng.randrange(4)
        off = rng.uniform(0.45, 0.75) * SIZE
        cx = {0: -off, 1: SIZE + off, 2: rng.uniform(0, SIZE), 3: rng.uniform(0, SIZE)}[edge]
        cy = {0: rng.uniform(0, SIZE), 1: rng.uniform(0, SIZE), 2: -off, 3: SIZE + off}[edge]
        warp_card_onto(scene, d, quad_for(cx, cy, dw * sc, dh * sc,
                                          rng.uniform(0, 2 * math.pi), rng.uniform(0, 0.25), rng), rng)

    # target card: central (small jitter), occupies 35-78% of the frame, rotation + perspective tilt
    card = POOL[rng.randrange(len(POOL))]
    ch, cw = card.shape[0], card.shape[1]
    scale = rng.uniform(0.28, 0.72) * SIZE / max(cw, ch)
    w, h = cw * scale, ch * scale
    cx = SIZE / 2 + rng.uniform(-0.14, 0.14) * SIZE
    cy = SIZE / 2 + rng.uniform(-0.14, 0.14) * SIZE
    corners = quad_for(cx, cy, w, h, rng.uniform(0, 2 * math.pi), rng.uniform(0, 0.30), rng)
    if not warp_card_onto(scene, card, corners, rng):
        return make_sample(rng)
    scene = scene.convert("RGB")

    # mask = the target card's quad
    mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(mask).polygon(corners, fill=255)

    # photometric augmentation
    arr = np.asarray(scene).astype(np.float32)
    arr *= rng.uniform(0.55, 1.25)                              # brightness
    arr += rng.uniform(-25, 25)                                  # offset
    # mild per-channel color cast
    arr *= np.array([rng.uniform(0.85, 1.15) for _ in range(3)], dtype=np.float32)
    if rng.random() < 0.5:
        arr += np.random.normal(0, rng.uniform(2, 12), arr.shape).astype(np.float32)  # noise
    arr = np.clip(arr, 0, 255).astype(np.uint8)
    img = Image.fromarray(arr)
    if rng.random() < 0.5:
        img = img.filter(ImageFilter.GaussianBlur(rng.uniform(0.3, 1.6)))             # defocus/motion

    x = np.asarray(img).astype(np.float32) / 255.0
    y = (np.asarray(mask).astype(np.float32) / 255.0)[None, :, :]
    return x.transpose(2, 0, 1), y


class SynthCards(Dataset):
    def __init__(self, n):
        self.n = n

    def __len__(self):
        return self.n

    def __getitem__(self, i):
        rng = random.Random(SEED * 100003 + i)
        x, y = make_sample(rng)
        return torch.from_numpy(x), torch.from_numpy(y)


def conv(ci, co):
    return nn.Sequential(
        nn.Conv2d(ci, co, 3, padding=1), nn.BatchNorm2d(co), nn.ReLU(inplace=True),
        nn.Conv2d(co, co, 3, padding=1), nn.BatchNorm2d(co), nn.ReLU(inplace=True),
    )


class UNet(nn.Module):
    def __init__(self, base=24):
        super().__init__()
        self.d1 = conv(3, base)
        self.d2 = conv(base, base * 2)
        self.d3 = conv(base * 2, base * 4)
        self.d4 = conv(base * 4, base * 8)
        self.pool = nn.MaxPool2d(2)
        self.up3 = nn.ConvTranspose2d(base * 8, base * 4, 2, stride=2)
        self.u3 = conv(base * 8, base * 4)
        self.up2 = nn.ConvTranspose2d(base * 4, base * 2, 2, stride=2)
        self.u2 = conv(base * 4, base * 2)
        self.up1 = nn.ConvTranspose2d(base * 2, base, 2, stride=2)
        self.u1 = conv(base * 2, base)
        self.out = nn.Conv2d(base, 1, 1)

    def forward(self, x):
        c1 = self.d1(x)
        c2 = self.d2(self.pool(c1))
        c3 = self.d3(self.pool(c2))
        c4 = self.d4(self.pool(c3))
        u3 = self.u3(torch.cat([self.up3(c4), c3], 1))
        u2 = self.u2(torch.cat([self.up2(u3), c2], 1))
        u1 = self.u1(torch.cat([self.up1(u2), c1], 1))
        return self.out(u1)  # logits


def dice_bce(logits, target):
    bce = F.binary_cross_entropy_with_logits(logits, target)
    p = torch.sigmoid(logits)
    inter = (p * target).sum((2, 3))
    dice = 1 - (2 * inter + 1) / (p.sum((2, 3)) + target.sum((2, 3)) + 1)
    return bce + dice.mean()


def main():
    print("device:", DEVICE)
    EPOCHS = int(os.environ.get("EPOCHS", 24))
    PER = int(os.environ.get("PER_EPOCH", 1600))
    model = UNet().to(DEVICE)
    n_params = sum(p.numel() for p in model.parameters())
    print(f"model params: {n_params/1e6:.2f}M")
    opt = torch.optim.Adam(model.parameters(), lr=1.5e-3)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, EPOCHS)

    for ep in range(EPOCHS):
        # num_workers=0: macOS DataLoader workers spawn (not fork) and would reload the card pool
        # per worker. In-process synthesis is fast enough (pool is already in RAM).
        ds = SynthCards(PER)
        dl = DataLoader(ds, batch_size=16, shuffle=True, num_workers=0)
        model.train()
        tot = 0.0
        for x, y in dl:
            x, y = x.to(DEVICE), y.to(DEVICE)
            opt.zero_grad()
            loss = dice_bce(model(x), y)
            loss.backward()
            opt.step()
            tot += loss.item()
        sched.step()
        # quick IoU check on a fresh batch
        model.eval()
        with torch.no_grad():
            xv, yv = next(iter(DataLoader(SynthCards(64), batch_size=64)))
            pv = (torch.sigmoid(model(xv.to(DEVICE))) > 0.5).float().cpu()
            inter = (pv * yv).sum(); union = ((pv + yv) > 0).float().sum()
            iou = (inter / (union + 1e-6)).item()
        print(f"epoch {ep+1}/{EPOCHS}  loss {tot/len(dl):.4f}  IoU {iou:.3f}")

    torch.save(model.state_dict(), OUT.replace(".onnx", ".pth"))  # for finetune.py warm-start
    model.eval().cpu()
    dummy = torch.zeros(1, 3, SIZE, SIZE)
    torch.onnx.export(
        model, dummy, OUT, input_names=["input"], output_names=["mask"], opset_version=12,
        dynamo=False,  # legacy TorchScript exporter embeds weights in one file (browser-friendly)
    )
    # ensure a single self-contained file (no .onnx.data sidecar)
    import onnx
    m = onnx.load(OUT, load_external_data=True)
    onnx.save(m, OUT, save_as_external_data=False)
    side = OUT + ".data"
    if os.path.exists(side):
        os.remove(side)
    print("exported", OUT, f"({os.path.getsize(OUT)/1e6:.2f}MB)")


if __name__ == "__main__":
    main()
