import type { Card, CardSet } from '@inklink/card-data';
import { normalizeSearchText } from './text.js';

export interface SearchEntry {
  card: Card;
  norm: string; // normalized full name
  mainNorm: string; // normalized part before " - "
  subNorm: string; // normalized part after " - "
}

export interface CatalogIndex {
  cards: Card[];
  byId: Map<string, Card>;
  sets: CardSet[];
  setById: Map<string, CardSet>;
  setBySetNumber: Map<number, CardSet>;
  entries: SearchEntry[];
}

export function buildCatalogIndex(cards: Card[], sets: CardSet[]): CatalogIndex {
  const entries: SearchEntry[] = cards.map((card) => {
    const norm = normalizeSearchText(card.name);
    const splitIdx = card.name.indexOf(' - ');
    const main = splitIdx >= 0 ? card.name.slice(0, splitIdx) : card.name;
    const sub = splitIdx >= 0 ? card.name.slice(splitIdx + 3) : '';
    return { card, norm, mainNorm: normalizeSearchText(main), subNorm: normalizeSearchText(sub) };
  });

  const setBySetNumber = new Map<number, CardSet>();
  for (const s of sets) if (s.setNumber != null) setBySetNumber.set(s.setNumber, s);

  return {
    cards,
    byId: new Map(cards.map((c) => [c.id, c])),
    sets,
    setById: new Map(sets.map((s) => [s.id, s])),
    setBySetNumber,
    entries,
  };
}
