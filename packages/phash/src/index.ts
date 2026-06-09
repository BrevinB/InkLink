// DCT-based 64-bit perceptual hash + Hamming nearest-neighbor index.
// Shared by the Node index-builder (tools/build-hash-index.ts, pixels from sharp) and the
// browser identify pipeline (pixels from a canvas of the OpenCV-flattened card crop).
// Both sides MUST normalize the same way: grayscale, resized to HASH_INPUT × HASH_INPUT.

export const HASH_INPUT = 32; // DCT input size
export const HASH_SIDE = 8; // low-frequency block side -> 64 bits

// Precomputed 1-D DCT-II basis: cos[(2x+1) * u * pi / (2N)].
function buildDctBasis(n: number): number[][] {
  const basis: number[][] = [];
  for (let u = 0; u < n; u++) {
    const row = new Array<number>(n);
    for (let x = 0; x < n; x++) row[x] = Math.cos(((2 * x + 1) * u * Math.PI) / (2 * n));
    basis.push(row);
  }
  return basis;
}
const DCT = buildDctBasis(HASH_INPUT);

/**
 * Compute a 64-bit perceptual hash (16-char hex) from a grayscale image.
 * @param gray length must be HASH_INPUT*HASH_INPUT, values 0..255, row-major.
 */
export function computePHash(gray: Uint8Array | Uint8ClampedArray | number[]): string {
  const n = HASH_INPUT;
  if (gray.length !== n * n) {
    throw new Error(`computePHash expects ${n * n} grayscale samples, got ${gray.length}`);
  }
  // 2-D DCT-II, but we only need the top-left HASH_SIDE×HASH_SIDE coefficients.
  // Pass 1: rows -> tmp[y][u] for u < HASH_SIDE.
  const tmp = new Float64Array(n * HASH_SIDE);
  for (let y = 0; y < n; y++) {
    const base = y * n;
    for (let u = 0; u < HASH_SIDE; u++) {
      const b = DCT[u]!;
      let sum = 0;
      for (let x = 0; x < n; x++) sum += gray[base + x]! * b[x]!;
      tmp[y * HASH_SIDE + u] = sum;
    }
  }
  // Pass 2: cols -> coeff[v][u] for v < HASH_SIDE.
  const coeff = new Float64Array(HASH_SIDE * HASH_SIDE);
  for (let u = 0; u < HASH_SIDE; u++) {
    for (let v = 0; v < HASH_SIDE; v++) {
      const b = DCT[v]!;
      let sum = 0;
      for (let y = 0; y < n; y++) sum += tmp[y * HASH_SIDE + u]! * b[y]!;
      coeff[v * HASH_SIDE + u] = sum;
    }
  }
  // Median of the 64 low-freq coefficients, excluding the DC term (0,0).
  const vals: number[] = [];
  for (let i = 1; i < coeff.length; i++) vals.push(coeff[i]!);
  const sorted = [...vals].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  const median = (sorted[mid - 1]! + sorted[mid]!) / 2;

  // Bit i = coeff[i] > median. Pack MSB-first into 16 hex chars.
  let hex = '';
  for (let nib = 0; nib < 16; nib++) {
    let v = 0;
    for (let bit = 0; bit < 4; bit++) {
      const i = nib * 4 + bit;
      v = (v << 1) | (coeff[i]! > median ? 1 : 0);
    }
    hex += v.toString(16);
  }
  return hex;
}

function popcount32(x: number): number {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  x = (x + (x >>> 4)) & 0x0f0f0f0f;
  return (x * 0x01010101) >>> 24;
}

/** Hamming distance (0..64) between two 16-char hex hashes. */
export function hammingHex(a: string, b: string): number {
  const aHi = parseInt(a.slice(0, 8), 16) >>> 0;
  const aLo = parseInt(a.slice(8, 16), 16) >>> 0;
  const bHi = parseInt(b.slice(0, 8), 16) >>> 0;
  const bLo = parseInt(b.slice(8, 16), 16) >>> 0;
  return popcount32(aHi ^ bHi) + popcount32(aLo ^ bLo);
}

export interface HashEntry {
  cardId: string;
  setCode: string;
  cardNumber: number | null;
  variant: string;
  hash: string;
}

export interface HashIndexFile {
  generatedAt: string;
  hashInput: number;
  hashBits: number;
  count: number;
  entries: HashEntry[];
}

export interface NeighborResult {
  cardId: string;
  setCode: string;
  variant: string;
  distance: number;
  /** 1 - distance/64; a rough 0..1 similarity confidence. */
  confidence: number;
}

/** In-memory Hamming nearest-neighbor over the precomputed index. */
export class HashIndex {
  private hi: Uint32Array;
  private lo: Uint32Array;
  constructor(public readonly entries: HashEntry[]) {
    this.hi = new Uint32Array(entries.length);
    this.lo = new Uint32Array(entries.length);
    entries.forEach((e, i) => {
      this.hi[i] = parseInt(e.hash.slice(0, 8), 16) >>> 0;
      this.lo[i] = parseInt(e.hash.slice(8, 16), 16) >>> 0;
    });
  }

  static fromFile(file: HashIndexFile): HashIndex {
    return new HashIndex(file.entries);
  }

  query(hash: string, k = 5): NeighborResult[] {
    const qHi = parseInt(hash.slice(0, 8), 16) >>> 0;
    const qLo = parseInt(hash.slice(8, 16), 16) >>> 0;
    const scored = this.entries.map((e, i) => {
      const distance = popcount32(this.hi[i]! ^ qHi) + popcount32(this.lo[i]! ^ qLo);
      return { e, distance };
    });
    scored.sort((a, b) => a.distance - b.distance);
    return scored.slice(0, k).map(({ e, distance }) => ({
      cardId: e.cardId,
      setCode: e.setCode,
      variant: e.variant,
      distance,
      confidence: 1 - distance / 64,
    }));
  }
}
