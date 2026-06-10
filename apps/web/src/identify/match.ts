// Catalog matchers ported from the legacy scanner: collector-number lookup and tiered fuzzy
// name matching. Pure over a CatalogIndex. See RECOGNITION.md for the tier rationale.
import type { Card, CardSet } from '@inklink/card-data';
import type { CatalogIndex, SearchEntry } from './catalogIndex.js';
import { extractCardNames, normalizeSearchText, parseCardNumber } from './text.js';

export interface CardMatch {
  card: Card;
  confidence: number;
  alternates: Card[];
}

/** Candidates whose normalized name contains every query word (legacy isExactMatch, forgiving). */
function searchCards(index: CatalogIndex, query: string): SearchEntry[] {
  const words = normalizeSearchText(query).split(' ').filter(Boolean);
  if (words.length === 0) return [];
  return index.entries.filter((e) => words.every((w) => e.norm.includes(w)));
}

interface Tiered {
  entry: SearchEntry;
  confidence: number;
}

/** Tiered short-circuit match for a single query string against pre-filtered candidates. */
function bestForQuery(
  index: CatalogIndex,
  query: string,
  allText: string,
): Tiered | null {
  const candidates = searchCards(index, query);
  if (candidates.length === 0) return null;
  const qn = normalizeSearchText(query);
  const dash = qn.indexOf(' - ');
  const hasDash = dash >= 0;
  const qmain = hasDash ? qn.slice(0, dash) : qn;
  const qsub = hasDash ? qn.slice(dash + 3) : '';

  // 0: exact full-name
  for (const e of candidates) if (e.norm === qn) return { entry: e, confidence: 0.99 };
  if (qsub) {
    // 1: main AND sub exact
    for (const e of candidates)
      if (e.mainNorm === qmain && e.subNorm === qsub) return { entry: e, confidence: 0.97 };
    // 2: main AND sub contained
    for (const e of candidates)
      if (e.mainNorm.includes(qmain) && e.subNorm.includes(qsub))
        return { entry: e, confidence: 0.9 };
    // 3: sub equals/contained
    for (const e of candidates)
      if (e.subNorm === qsub || e.subNorm.includes(qsub)) return { entry: e, confidence: 0.85 };
  }
  // 4: main-name exact (disambiguate by a subtitle word >3 chars present in detected text)
  const mainExact = candidates.filter((e) => e.mainNorm === qmain);
  if (mainExact.length === 1) return { entry: mainExact[0]!, confidence: 0.9 };
  if (mainExact.length > 1) {
    const byText = mainExact.find((e) =>
      e.subNorm.split(' ').some((w) => w.length > 3 && allText.includes(w)),
    );
    if (byText) return { entry: byText, confidence: 0.78 };
    const newest = [...mainExact].sort(
      (a, b) =>
        (index.setById.get(b.card.setId)?.releaseOrder ?? 0) -
        (index.setById.get(a.card.setId)?.releaseOrder ?? 0),
    )[0]!;
    return { entry: newest, confidence: 0.6 };
  }
  // 5: prefix
  for (const e of candidates) if (e.norm.startsWith(qn)) return { entry: e, confidence: 0.7 };
  // 6: contains
  for (const e of candidates) if (e.norm.includes(qn)) return { entry: e, confidence: 0.6 };
  return { entry: candidates[0]!, confidence: 0.4 };
}

/** Best fuzzy name match across all OCR-derived candidate queries (priority order). */
export function matchByName(index: CatalogIndex, lines: string[]): CardMatch | null {
  const queries = extractCardNames(lines);
  if (queries.length === 0) return null;
  const allText = normalizeSearchText(lines.join(' '));
  let best: Tiered | null = null;
  for (const q of queries) {
    const hit = bestForQuery(index, q, allText);
    // Single Title-case words come from the "others" bucket — usually a character name plucked
    // out of RULES text (e.g. "Alice" on a card that mentions her), not the card's title. Cap
    // them so they can't outscore a decent visual match.
    const weak = !/\s/.test(q) && q !== q.toUpperCase();
    if (hit && weak) hit.confidence = Math.min(hit.confidence, 0.45);
    if (hit && (!best || hit.confidence > best.confidence)) best = hit;
    if (best && best.confidence >= 0.97) break; // good enough, stop early
  }
  if (!best) return null;
  const alternates = searchCards(index, best.entry.card.name)
    .map((e) => e.card)
    .filter((c) => c.id !== best!.entry.card.id)
    .slice(0, 3);
  return { card: best.entry.card, confidence: best.confidence, alternates };
}

function variantRank(card: Card, wantSpecial: boolean): number {
  const isNormal = (card.variant ?? 'Normal') === 'Normal';
  return wantSpecial ? (isNormal ? 1 : 0) : isNormal ? 0 : 1;
}

/** Resolve a set from the printed set token (numeric set number or alpha code) or printed total. */
function resolveSet(index: CatalogIndex, setToken: string | undefined, setTotal: number): CardSet | null {
  if (setToken) {
    if (/^\d+$/.test(setToken)) {
      const s = index.setBySetNumber.get(Number(setToken));
      if (s) return s;
    } else {
      const s = index.sets.find((x) => x.code.toUpperCase() === setToken.toUpperCase());
      if (s) return s;
    }
  }
  // fall back to printed base total (±2 OCR tolerance), only if unambiguous
  const within = index.sets.filter((s) => s.printedTotal != null && Math.abs(s.printedTotal - setTotal) <= 2);
  return within.length === 1 ? within[0]! : null;
}

/** Collector-number lookup: the most reliable identifier when the line is readable. */
export function matchByNumber(index: CatalogIndex, lines: string[]): CardMatch | null {
  const parsed = parseCardNumber(lines);
  if (!parsed) return null;
  const set = resolveSet(index, parsed.setToken, parsed.setTotal);
  if (!set) return null;
  const wantSpecial = parsed.cardNumber > parsed.setTotal;
  const inSet = index.cards.filter(
    (c) => c.setId === set.id && c.cardNumber === parsed.cardNumber,
  );
  if (inSet.length === 0) return null;
  const card = [...inSet].sort((a, b) => variantRank(a, wantSpecial) - variantRank(b, wantSpecial))[0]!;
  // High confidence when an explicit set token pinned the set; lower when only via printed total.
  const confidence = parsed.setToken ? 0.96 : 0.82;
  const alternates = inSet.filter((c) => c.id !== card.id).slice(0, 3);
  return { card, confidence, alternates };
}
