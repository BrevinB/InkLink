// Downsample any canvas/ImageData to a HASH_INPUT x HASH_INPUT grayscale buffer for pHash.
// MUST match the offline index normalization (sharp grayscale + resize fill) — see build-hash-index.
import { HASH_INPUT } from '@inklink/phash';

let scratch: HTMLCanvasElement | null = null;

export function toGray32(source: HTMLCanvasElement | ImageData): Uint8Array {
  if (!scratch) {
    scratch = document.createElement('canvas');
    scratch.width = HASH_INPUT;
    scratch.height = HASH_INPUT;
  }
  const ctx = scratch.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('no 2d context');
  ctx.clearRect(0, 0, HASH_INPUT, HASH_INPUT);
  if (source instanceof ImageData) {
    // draw via a temp canvas to allow scaling
    const tmp = document.createElement('canvas');
    tmp.width = source.width;
    tmp.height = source.height;
    tmp.getContext('2d')!.putImageData(source, 0, 0);
    ctx.drawImage(tmp, 0, 0, HASH_INPUT, HASH_INPUT);
  } else {
    ctx.drawImage(source, 0, 0, HASH_INPUT, HASH_INPUT);
  }
  const { data } = ctx.getImageData(0, 0, HASH_INPUT, HASH_INPUT);
  const gray = new Uint8Array(HASH_INPUT * HASH_INPUT);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = (0.299 * data[p]! + 0.587 * data[p + 1]! + 0.114 * data[p + 2]!) | 0;
  }
  return gray;
}
