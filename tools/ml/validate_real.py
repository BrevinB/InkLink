"""Go/no-go: run the trained segmenter on the user's REAL busy-playmat frame and see whether it
produces a clean card mask (the thing edge detection couldn't). Crops a click-ROI around each card,
runs the ONNX model, overlays the predicted mask + the fitted minAreaRect quad, saves for review."""
import os
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageDraw

HERE = os.path.dirname(__file__)
MODEL = os.path.join(HERE, "card_segmenter.onnx")
FRAME = os.path.join(HERE, "_real.png")
SIZE = 224
# click points on the real frame (1920x1080)
CLICKS = {"aladdin": (770, 720), "middle": (990, 730), "rapunzel": (1240, 740),
          "topright": (1410, 450), "user_click": (783, 644)}
ROI_W, ROI_H = 0.36, 0.5


def fit_quad(mask):
    """minAreaRect over the largest mask blob -> 4 corners (in mask px). Uses cv2 if available."""
    try:
        import cv2
    except Exception:
        return None
    m = (mask > 0.5).astype(np.uint8) * 255
    cnts, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cnts:
        return None
    c = max(cnts, key=cv2.contourArea)
    if cv2.contourArea(c) < 0.05 * mask.size:
        return None
    box = cv2.boxPoints(cv2.minAreaRect(c))
    return box


def main():
    sess = ort.InferenceSession(MODEL, providers=["CPUExecutionProvider"])
    frame = Image.open(FRAME).convert("RGB")
    W, H = frame.size
    rw, rh = int(W * ROI_W), int(H * ROI_H)
    for name, (cx, cy) in CLICKS.items():
        x0 = max(0, min(W - rw, cx - rw // 2))
        y0 = max(0, min(H - rh, cy - rh // 2))
        roi = frame.crop((x0, y0, x0 + rw, y0 + rh)).resize((SIZE, SIZE))
        x = (np.asarray(roi).astype(np.float32) / 255.0).transpose(2, 0, 1)[None]
        logits = sess.run(None, {"input": x})[0][0, 0]
        mask = 1 / (1 + np.exp(-logits))
        cov = float((mask > 0.5).mean())
        quad = fit_quad(mask)
        over = roi.convert("RGBA")
        ov = Image.new("RGBA", over.size, (0, 0, 0, 0))
        od = ImageDraw.Draw(ov)
        mimg = (np.clip(mask, 0, 1) * 160).astype(np.uint8)
        red = Image.fromarray(np.dstack([mimg, np.zeros_like(mimg), np.zeros_like(mimg), mimg]), "RGBA")
        over.alpha_composite(red)
        if quad is not None:
            od.polygon([tuple(p) for p in quad], outline=(0, 255, 0, 255), width=3)
            over.alpha_composite(ov)
        over.convert("RGB").save(os.path.join(HERE, f"_val_{name}.png"))
        print(f"{name:10s} mask-coverage {cov:.2f}  quad {'yes' if quad is not None else 'NO'}")
    print("saved _val_*.png")


if __name__ == "__main__":
    main()
