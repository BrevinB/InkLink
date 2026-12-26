import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

// The SIMD matcher must agree with a plain implementation of "2-NN Hamming + ratio test".
const ROW = 32;
const popcount = (v: number) => v.toString(2).replaceAll('0', '').length;

function reference(q: Uint8Array, t: Uint8Array): number[][] {
  const pairs: number[][] = [];
  for (let i = 0; i < q.length / ROW; i++) {
    let [best, second, at] = [Infinity, Infinity, 0];
    for (let j = 0; j < t.length / ROW; j++) {
      let d = 0;
      for (let b = 0; b < ROW; b++) d += popcount(q[i * ROW + b]! ^ t[j * ROW + b]!);
      if (d < best) [second, best, at] = [best, d, j];
      else if (d < second) second = d;
    }
    if (best < 0.75 * second) pairs.push([i, at]);
  }
  return pairs;
}

describe('orb-match.wasm', () => {
  it('finds the same matches as the reference', async () => {
    const bytes = readFileSync(new URL('../../public/orb-match.wasm', import.meta.url));
    const { instance } = await WebAssembly.instantiate(bytes);
    const { memory, match } = instance.exports as {
      memory: WebAssembly.Memory;
      match: (q: number, qn: number, t: number, tn: number, out: number) => number;
    };
    // Deterministic pseudo-random rows; some queries are lightly corrupted copies of train rows.
    let seed = 1;
    const rand = () => (seed = (seed * 48271) % 2147483647);
    const t = Uint8Array.from({ length: 60 * ROW }, () => rand() & 255);
    const q = Uint8Array.from({ length: 40 * ROW }, () => rand() & 255);
    for (let i = 0; i < 20; i++) {
      q.set(t.subarray(i * 2 * ROW, (i * 2 + 1) * ROW), i * ROW);
      for (let k = 0; k < i; k++) q[i * ROW + (rand() % ROW)]! ^= 1 << (rand() % 8);
    }
    q.fill(255, 39 * ROW); // extreme distances: all-ones against all-zeros
    t.fill(0, 59 * ROW);

    const mem = new Uint8Array(memory.buffer);
    const tAt = q.length;
    const outAt = tAt + t.length;
    mem.set(q, 0);
    mem.set(t, tAt);
    const n = match(0, 40, tAt, 60, outAt);
    const out = new Uint16Array(memory.buffer, outAt, n * 2);
    const got = Array.from({ length: n }, (_, i) => [out[i * 2]!, out[i * 2 + 1]!]);
    expect(got.length).toBeGreaterThan(15);
    expect(got).toEqual(reference(q, t));
  });
});
