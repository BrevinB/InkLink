import catalogJson from './generated/catalog.json';
import setsJson from './generated/sets.json';
import manifestJson from './generated/manifest.json';
import type { Card, CardSet, CardImageEntry } from './types.js';

export type { Card, CardSet, CardImageEntry, CardVariant } from './types.js';

export const cards: Card[] = catalogJson.cards as Card[];
export const sets: CardSet[] = setsJson.sets as CardSet[];
export const imageManifest: Record<string, CardImageEntry> =
  manifestJson.images as Record<string, CardImageEntry>;

const byId = new Map<string, Card>(cards.map((c) => [c.id, c]));
const setById = new Map<string, CardSet>(sets.map((s) => [s.id, s]));

export function cardById(id: string): Card | undefined {
  return byId.get(id);
}

export function setBySlug(slug: string): CardSet | undefined {
  return setById.get(slug);
}

export interface ImageUrlOptions {
  /** 'remote' (default) returns the Lorcast CDN URL. 'local' returns a path under the
   *  bundled card image base (only when the card has a local image). */
  prefer?: 'remote' | 'local';
  /** Base path/URL the local images are served from (e.g. "/cards"). Default "/cards". */
  localBase?: string;
}

/**
 * Resolve a displayable image URL for a card. Defaults to the remote Lorcast CDN (every card
 * has one and it keeps the web deploy lean — see docs/DECISIONS.md D7). Pass prefer:'local'
 * to use a bundled image when available, falling back to remote.
 */
export function imageUrl(cardId: string, opts: ImageUrlOptions = {}): string | null {
  const entry = imageManifest[cardId];
  if (!entry) return null;
  const { prefer = 'remote', localBase = '/cards' } = opts;
  if (prefer === 'local' && entry.hasLocal && entry.localDir && entry.localFile) {
    return `${localBase}/${entry.localDir}/${entry.localFile}`;
  }
  return entry.remote;
}

export const stats = {
  cards: cards.length,
  sets: sets.length,
  withLocalImage: Object.values(imageManifest).filter((e) => e.hasLocal).length,
};
