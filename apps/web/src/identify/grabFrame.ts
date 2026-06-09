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
