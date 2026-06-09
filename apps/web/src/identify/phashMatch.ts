// pHash matcher: builds the Hamming NN index from the precomputed data and queries it with the
// grayscale of a flattened card crop. The 32x32 grayscale is produced by the browser pipeline
// (canvas) or, in tests, by sharp — this module stays pure (takes the gray samples in).
import { computePHash, HashIndex, type HashIndexFile, type NeighborResult } from '@inklink/phash';
import indexData from '@inklink/phash/index-data';

let cached: HashIndex | null = null;

export function getHashIndex(): HashIndex {
  if (!cached) cached = HashIndex.fromFile(indexData as HashIndexFile);
  return cached;
}

/** Query the index with a 32x32 (HASH_INPUT) grayscale buffer of the flattened card. */
export function queryPHash(gray: Uint8Array | Uint8ClampedArray | number[], k = 8): NeighborResult[] {
  return getHashIndex().query(computePHash(gray), k);
}
