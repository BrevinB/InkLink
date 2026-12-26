// Fuse the available signals into one IdentifyResult. ORB feature matching is the primary visual
// identifier (it survives the photo-vs-scan domain gap that wrecks pHash on real card photos —
// see RECOGNITION.md); the collector number pins set+variant when the tiny line is OCR-readable;
// name OCR confirms / disambiguates same-art reprints; pHash is a fallback when ORB hasn't loaded.
import type { IdentifyResult } from '@inklink/shared';
import { imageUrl } from '@inklink/card-data';
import type { OrbResult } from './opencv.js';
import type { CatalogIndex } from './catalogIndex.js';
import { matchByName, matchByNumber } from './match.js';
import { queryPHash } from './phashMatch.js';

export interface IdentifyInputs {
  /** OCR text lines from the title bar + collector line (may be empty). */
  ocrLines: string[];
  /** 32x32 grayscale of the flattened card crop (may be undefined if localization failed). */
  gray?: Uint8Array | Uint8ClampedArray | number[];
  /** ORB re-rank of a pHash shortlist, sorted by good-match count (may be absent/empty). */
  orb?: OrbResult[] | null;
  /** Drag-to-select: the user isolated the card, so surface the top ORB match + alternates to
   *  confirm even when separation is loose, rather than abstaining to manual search. */
  forgiving?: boolean;
}

type Source = 'number' | 'orb' | 'phash' | 'name';

// ORB thresholds, calibrated with tools/identify-bench.mjs on 257 real table cards. Counts are
// geometrically verified matches (see cv-worker.js countAligned): a wrong card tops out around 8,
// the right one is usually 12-40. Below MIN, or without clear separation, ORB abstains.
const ORB_MIN_GOOD = 11;
const ORB_SEP_RATIO = 1.35;

/** Best match count among cards with a DIFFERENT name from the winner. Reprints share their art and
 *  so nearly tie with it; that's no reason to doubt which card this is. */
function rivalGood(index: CatalogIndex, orb: OrbResult[]): number {
  const name = orb[0] && index.byId.get(orb[0].cardId)?.name.toLowerCase();
  const rival = orb.find((o) => index.byId.get(o.cardId)?.name.toLowerCase() !== name);
  return rival?.good ?? 0;
}

/** True when ORB alone settles which card this is. */
export function orbIsClear(index: CatalogIndex, orb: OrbResult[] | null | undefined): boolean {
  const top = orb?.[0];
  return !!orb && !!top && top.good >= ORB_MIN_GOOD && top.good >= ORB_SEP_RATIO * rivalGood(index, orb);
}

/** Map an ORB result to a 0..1 confidence from match magnitude + separation over the best rival. */
function orbConfidence(good: number, rival: number): number {
  const sep = good / Math.max(1, rival);
  const mag = Math.max(0, Math.min(0.24, (good - ORB_MIN_GOOD) * 0.02)); // 11->0, 23->0.24
  const sepBonus = sep >= 2.5 ? 0.18 : sep >= 1.8 ? 0.12 : 0.03;
  return Math.min(0.97, 0.6 + mag + sepBonus);
}

interface Tally {
  score: number;
  sources: Set<Source>;
}

function build(
  index: CatalogIndex,
  cardId: string,
  confidence: number,
  source: Source,
  alternates: IdentifyResult['alternates'],
): IdentifyResult | null {
  const card = index.byId.get(cardId);
  if (!card) return null;
  return {
    cardId: card.id,
    name: card.name,
    confidence: Math.min(1, confidence),
    imageUrl: imageUrl(card.id) ?? card.remoteImageUrl ?? '',
    alternates,
    source,
  };
}

export function fuse(index: CatalogIndex, inputs: IdentifyInputs): IdentifyResult | null {
  const number = matchByNumber(index, inputs.ocrLines);
  const name = matchByName(index, inputs.ocrLines);

  // ORB is the primary visual matcher when its data has loaded and it found a clear winner. In
  // forgiving (drag-select) mode the bar drops: the user already isolated the card, so we surface
  // the top match + alternates to confirm rather than abstaining.
  const orb = (inputs.orb ?? []).filter((o) => o.good > 0);
  let otop = orb[0];
  const rival = rivalGood(index, orb);
  const minGood = inputs.forgiving ? 8 : ORB_MIN_GOOD;
  const sepRatio = inputs.forgiving ? 1.12 : ORB_SEP_RATIO;
  if (otop && otop.good >= minGood && otop.good >= sepRatio * rival) {
    // Art can't tell reprints apart but the collector number can, so let it pick the printing.
    const printing = orb.find((o) => o.cardId === number?.card.id);
    if (printing && printing.good >= otop.good * 0.5 && number?.card.name === index.byId.get(otop.cardId)?.name) {
      otop = printing;
    }
    const winner = otop;
    // A cleanly parsed collector number naming a DIFFERENT card outranks a weak ORB win: cards
    // missing from the ORB index have no descriptors at all, so for them ORB's best match is
    // guaranteed to be some other card. Only a strong (strict-threshold) ORB result may stand
    // against the number — and then the number's card leads the alternates at reduced confidence.
    const numberDisagrees = !!number && number.card.id !== otop.cardId;
    const orbStrong = orbIsClear(index, orb);
    if (!numberDisagrees || orbStrong) {
      let confidence = orbConfidence(otop.good, rival);
      // Corroboration from the readable collector number or OCR'd name lifts confidence to near-certain.
      if (number?.card.id === otop.cardId) confidence = Math.max(confidence, 0.98);
      else if (name?.card.id === otop.cardId) confidence = Math.min(0.99, confidence + 0.15);
      const alternates = orb
        .filter((o) => o.cardId !== winner.cardId)
        .slice(0, 3)
        .map((o) => ({ cardId: o.cardId, confidence: Math.min(0.9, o.good / Math.max(winner.good, 1)) }));
      if (numberDisagrees) {
        confidence = Math.min(confidence, 0.7);
        alternates.unshift({ cardId: number.card.id, confidence: number.confidence });
      }
      return build(index, otop.cardId, confidence, 'orb', alternates.slice(0, 3));
    }
    // Weak ORB vs a disagreeing collector number: fall through — the tally lets the number win
    // while ORB's candidates survive as alternates.
  }

  // Fallback: collector-number / name / pHash tally (ORB unavailable or inconclusive).
  const tally = new Map<string, Tally>();
  const add = (cardId: string, weight: number, source: Source) => {
    if (weight <= 0) return;
    const t = tally.get(cardId) ?? { score: 0, sources: new Set<Source>() };
    t.score += weight;
    t.sources.add(source);
    tally.set(cardId, t);
  };

  if (number) add(number.card.id, 1.0 * number.confidence, 'number');
  if (name) add(name.card.id, 0.65 * name.confidence, 'name');

  // ORB candidates that failed the clear-winner guard still carry real signal — near-ties (e.g.
  // same-art reprints across sets) surface here as a modest match with "did you mean" alternates
  // instead of being discarded outright. Weight scales with match count; noise (good ≲ 6) stays
  // under the 0.2 floor unless another signal corroborates it.
  orb.slice(0, 4).forEach((o, i) => add(o.cardId, 0.5 * Math.min(1, o.good / 16) * (i === 0 ? 1 : 0.8), 'orb'));

  if (inputs.gray) {
    const neighbors = queryPHash(inputs.gray, 6);
    // The index's 1-d/64 similarity is far too generous for video frames: localized flattens of
    // the right card land at d≤12, d≥20 is pure noise. Rescale on d/20 so junk frames contribute
    // ~nothing (and the identify honestly fails) instead of producing a confident wrong card.
    const conf = (d: number) => Math.max(0, 1 - d / 20);
    // With ORB scores in hand pHash is only corroboration: on real photos its best guess is usually
    // wrong when ORB is unsure, so it mustn't outrank ORB's own candidates.
    const weight = orb.length > 0 ? 0.35 : 0.85;
    neighbors.forEach((n, i) => add(n.cardId, weight * conf(n.distance) * (i === 0 ? 1 : 0.55), 'phash'));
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

  // Pick the dominant source for telemetry/UX (number > orb > phash > name).
  const source: Source = top.sources.has('number')
    ? 'number'
    : top.sources.has('orb')
      ? 'orb'
      : top.sources.has('phash')
        ? 'phash'
        : 'name';

  const alternates = ranked
    .slice(1, 4)
    .filter((r) => index.byId.has(r.cardId))
    .map((r) => ({ cardId: r.cardId, confidence: Math.min(1, r.score) }));

  return build(index, top.cardId, top.score, source, alternates);
}
