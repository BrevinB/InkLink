import { describe, it, expect } from 'vitest';
import { computePHash, hammingHex, HashIndex, HASH_INPUT, type HashEntry } from './index.js';

const N = HASH_INPUT * HASH_INPUT;

function gradient(shift = 0): Uint8Array {
  const g = new Uint8Array(N);
  for (let y = 0; y < HASH_INPUT; y++)
    for (let x = 0; x < HASH_INPUT; x++)
      g[y * HASH_INPUT + x] = (x * 8 + y * 4 + shift) & 0xff;
  return g;
}

function noised(src: Uint8Array, amp: number, seed = 1): Uint8Array {
  // deterministic pseudo-noise
  const out = new Uint8Array(src.length);
  let s = seed;
  for (let i = 0; i < src.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const n = ((s % (2 * amp + 1)) - amp) | 0;
    out[i] = Math.max(0, Math.min(255, src[i]! + n));
  }
  return out;
}

describe('computePHash', () => {
  it('returns a 16-char hex hash', () => {
    expect(computePHash(gradient())).toMatch(/^[0-9a-f]{16}$/);
  });

  it('is stable: identical input -> distance 0', () => {
    expect(hammingHex(computePHash(gradient()), computePHash(gradient()))).toBe(0);
  });

  it('throws on wrong input length', () => {
    expect(() => computePHash(new Uint8Array(10))).toThrow();
  });

  it('small noise -> small Hamming distance; very different -> larger', () => {
    const base = computePHash(gradient());
    const near = computePHash(noised(gradient(), 6));
    const far = computePHash(gradient(200)); // heavy shift changes low-freq structure
    const dNear = hammingHex(base, near);
    const dFar = hammingHex(base, far);
    expect(dNear).toBeLessThan(12);
    expect(dFar).toBeGreaterThan(dNear);
  });
});

describe('HashIndex', () => {
  const entries: HashEntry[] = [
    { cardId: 'a', setCode: 'TFC', cardNumber: 1, variant: 'Normal', hash: computePHash(gradient(0)) },
    { cardId: 'b', setCode: 'TFC', cardNumber: 2, variant: 'Normal', hash: computePHash(gradient(40)) },
    { cardId: 'c', setCode: 'ROF', cardNumber: 3, variant: 'Normal', hash: computePHash(gradient(120)) },
  ];
  const idx = new HashIndex(entries);

  it('finds the exact card as nearest neighbor', () => {
    const res = idx.query(computePHash(noised(gradient(0), 4)), 3);
    expect(res[0]!.cardId).toBe('a');
    expect(res[0]!.distance).toBeLessThanOrEqual(res[1]!.distance);
    expect(res[0]!.confidence).toBeGreaterThan(0.8);
  });

  it('returns at most k results sorted by distance', () => {
    const res = idx.query(computePHash(gradient(0)), 2);
    expect(res).toHaveLength(2);
    expect(res[0]!.distance).toBeLessThanOrEqual(res[1]!.distance);
  });
});
