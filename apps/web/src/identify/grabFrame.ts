// Capture a still from a (possibly remote) <video> and map a click to the video's intrinsic pixels.
// Works on remote peer streams — no server round-trip. Accounts for object-fit:cover cropping.

export interface GrabbedFrame {
  canvas: HTMLCanvasElement;
  /** Click location in intrinsic video pixels. */
  x: number;
  y: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function grabFrame(video: HTMLVideoElement, clientX: number, clientY: number): GrabbedFrame | null {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;

  const rect = video.getBoundingClientRect();
  const px = clientX - rect.left;
  const py = clientY - rect.top;

  // object-fit: cover -> uniform scale = max, content overflows and is center-cropped.
  const scale = Math.max(rect.width / vw, rect.height / vh);
  const contentW = vw * scale;
  const contentH = vh * scale;
  const offsetX = (rect.width - contentW) / 2;
  const offsetY = (rect.height - contentH) / 2;
  const x = clamp((px - offsetX) / scale, 0, vw);
  const y = clamp((py - offsetY) / scale, 0, vh);

  const canvas = document.createElement('canvas');
  canvas.width = vw;
  canvas.height = vh;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, vw, vh);
  return { canvas, x, y };
}

/** Map a client-space point to the video's intrinsic pixels (object-fit: cover aware). */
function clientToVideo(video: HTMLVideoElement, clientX: number, clientY: number): { x: number; y: number } | null {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;
  const rect = video.getBoundingClientRect();
  const scale = Math.max(rect.width / vw, rect.height / vh);
  const offsetX = (rect.width - vw * scale) / 2;
  const offsetY = (rect.height - vh * scale) / 2;
  return {
    x: clamp((clientX - rect.left - offsetX) / scale, 0, vw),
    y: clamp((clientY - rect.top - offsetY) / scale, 0, vh),
  };
}

/**
 * Crop a region *centered on a click* — proportional to the frame so it scales with resolution.
 * Turns a click into a small auto-box that isolates the clicked card from its neighbours, so
 * localization (run within the crop) doesn't have to disentangle a cluttered full frame.
 */
export function grabAroundClick(
  video: HTMLVideoElement,
  clientX: number,
  clientY: number,
  fracW: number,
  fracH: number,
): GrabbedFrame | null {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return null;
  const p = clientToVideo(video, clientX, clientY);
  if (!p) return null;
  const w = vw * fracW;
  const h = vh * fracH;
  const sx = clamp(p.x - w / 2, 0, vw - w);
  const sy = clamp(p.y - h / 2, 0, vh - h);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w);
  canvas.height = Math.round(h);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, sx, sy, w, h, 0, 0, canvas.width, canvas.height);
  // click maps to the crop centre (we cropped around it, modulo edge clamping)
  return { canvas, x: (p.x - sx) * (canvas.width / w), y: (p.y - sy) * (canvas.height / h) };
}

/** Like grabAroundClick, but from an already grabbed frame, so every zoom sees the same instant. */
export function cropAround(frame: GrabbedFrame, fracW: number, fracH: number): GrabbedFrame | null {
  const { width, height } = frame.canvas;
  const w = Math.round(width * fracW);
  const h = Math.round(height * fracH);
  const sx = Math.round(clamp(frame.x - w / 2, 0, width - w));
  const sy = Math.round(clamp(frame.y - h / 2, 0, height - h));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(frame.canvas, sx, sy, w, h, 0, 0, w, h);
  return { canvas, x: frame.x - sx, y: frame.y - sy };
}

/**
 * Crop a client-space rectangle (a drag selection over the video) to its own canvas in video
 * pixels — the drag-to-select identify path. Returns the crop centered for downstream localization.
 */
export function grabRegion(
  video: HTMLVideoElement,
  c0x: number,
  c0y: number,
  c1x: number,
  c1y: number,
): GrabbedFrame | null {
  const a = clientToVideo(video, c0x, c0y);
  const b = clientToVideo(video, c1x, c1y);
  if (!a || !b) return null;
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const w = Math.abs(a.x - b.x);
  const h = Math.abs(a.y - b.y);
  if (w < 12 || h < 12) return null;

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w);
  canvas.height = Math.round(h);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  // drawImage straight from the video, cropping the source rect.
  ctx.drawImage(video, x0, y0, w, h, 0, 0, canvas.width, canvas.height);
  return { canvas, x: canvas.width / 2, y: canvas.height / 2 };
}
