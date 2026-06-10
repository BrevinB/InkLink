// Fuse the three signals (collector number, fuzzy name, pHash visual NN) into one IdentifyResult.
// Weighting reflects RECOGNITION.md: the collector number pins set+variant when readable; pHash is
// a strong visual peer (InkLink's video feed often can't OCR the tiny number line); name confirms
// / disambiguates same-art reprints. Agreement across sources boosts confidence.
import type { IdentifyResult } from '@inklink/shared';
import { imageUrl } from '@inklink/card-data';
import type { CatalogIndex } from './catalogIndex.js';
import { matchByName, matchByNumber } from './match.js';
import { queryPHash } from './phashMatch.js';

export interface IdentifyInputs {
  /** OCR text lines from the title bar + collector line (may be empty). */
  ocrLines: string[];
  /** 32x32 grayscale of the flattened card crop (may be undefined if localization failed). */
  gray?: Uint8Array | Uint8ClampedArray | number[];
}

type Source = 'number' | 'phash' | 'name';

interface Tally {
  score: number;
  sources: Set<Source>;
}

export function fuse(index: CatalogIndex, inputs: IdentifyInputs): IdentifyResult | null {
  const tally = new Map<string, Tally>();
  const add = (cardId: string, weight: number, source: Source) => {
    if (weight <= 0) return;
    const t = tally.get(cardId) ?? { score: 0, sources: new Set<Source>() };
    t.score += weight;
    t.sources.add(source);
    tally.set(cardId, t);
  };

  const number = matchByNumber(index, inputs.ocrLines);
  if (number) add(number.card.id, 1.0 * number.confidence, 'number');

  const name = matchByName(index, inputs.ocrLines);
  if (name) add(name.card.id, 0.65 * name.confidence, 'name');

  if (inputs.gray) {
    const neighbors = queryPHash(inputs.gray, 6);
    // The index's 1-d/64 similarity is far too generous for video frames: localized flattens of
    // the right card land at d≤12, d≥20 is pure noise. Rescale on d/20 so junk frames contribute
    // ~nothing (and the identify honestly fails) instead of producing a confident wrong card.
    const conf = (d: number) => Math.max(0, 1 - d / 20);
    neighbors.forEach((n, i) => add(n.cardId, 0.85 * conf(n.distance) * (i === 0 ? 1 : 0.55), 'phash'));
  }

  if (tally.size === 0) return null;

  // Agreement bonus: a card corroborated by more than one independent signal is far likelier.
  for (const t of tally.values()) if (t.sources.size > 1) t.score += 0.35 * (t.sources.size - 1);

  const ranked = [...tally.entries()]
    .map(([cardId, t]) => ({ cardId, score: t.score, sources: t.sources }))
    .sort((a, b) => b.score - a.score);

  const top = ranked[0]!;
  // Below this nothing corroborates the guess — fail honestly so the UI offers manual search.
  if (top.score < 0.2) return null;
  const card = index.byId.get(top.cardId);
  if (!card) return null;

  // Pick the dominant source for telemetry/UX (number > phash > name).
  const source: Source = top.sources.has('number')
    ? 'number'
    : top.sources.has('phash')
      ? 'phash'
      : 'name';

  const alternates = ranked
    .slice(1, 4)
    .filter((r) => index.byId.has(r.cardId))
    .map((r) => ({ cardId: r.cardId, confidence: Math.min(1, r.score) }));

  return {
    cardId: card.id,
    name: card.name,
    confidence: Math.min(1, top.score),
    imageUrl: imageUrl(card.id) ?? card.remoteImageUrl ?? '',
    alternates,
    source,
  };
}
